import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { signPageCrawlPayload, verifyPageCrawlSignature } from "@/lib/pagecrawl/verifySignature";

const insertedKeys = new Set<string>();
let nextEventId = 1;
const mockSend = vi.fn().mockResolvedValue("job-1");

vi.mock("@/db", () => ({
  getDb: () => ({
    insert: () => ({
      values: (vals: { dedupeKey: string }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (insertedKeys.has(vals.dedupeKey)) return [];
            insertedKeys.add(vals.dedupeKey);
            return [{ id: nextEventId++ }];
          },
        }),
      }),
    }),
  }),
  schema: {
    webhookEvents: { dedupeKey: "dedupe_key", id: "id" },
  },
}));

vi.mock("@/lib/queue/boss", () => ({
  QUEUE_NAMES: { PROCESS_WEBHOOK: "process-webhook" },
  getBoss: async () => ({ send: mockSend }),
}));

import { POST } from "@/app/api/webhooks/pagecrawl/route";

describe("Webhook Endpoint & Signature Verification", () => {
  beforeEach(() => {
    process.env.PAGECRAWL_WEBHOOK_SECRET = "test-webhook-secret";
    insertedKeys.clear();
    nextEventId = 1;
    mockSend.mockClear();
  });

  it("rejects requests with invalid or missing signature (401)", async () => {
    const body = JSON.stringify({ id: "chk_bad", page: { id: "p1" } });
    const req = new NextRequest("http://localhost:3000/api/webhooks/pagecrawl", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PageCrawl-Signature": "sha256=" + "0".repeat(64),
        "X-PageCrawl-Timestamp": String(Math.floor(Date.now() / 1000)),
      },
      body,
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("rejects expired timestamps on live webhook but allows them in replay mode", () => {
    const body = JSON.stringify({ id: "chk_old" });
    const oldTs = Math.floor(Date.now() / 1000) - 3600; // 1 hour ago
    const { signature, timestamp } = signPageCrawlPayload(body, "test-webhook-secret", oldTs);

    const liveResult = verifyPageCrawlSignature({
      rawBody: body,
      signatureHeader: signature,
      timestampHeader: timestamp,
      secret: "test-webhook-secret",
      skipTimestampCheck: false,
    });
    expect(liveResult.valid).toBe(false);

    const replayResult = verifyPageCrawlSignature({
      rawBody: body,
      signatureHeader: signature,
      timestampHeader: timestamp,
      secret: "test-webhook-secret",
      skipTimestampCheck: true,
    });
    expect(replayResult.valid).toBe(true);
  });

  it("deduplicates repeated webhook deliveries", async () => {
    const body = JSON.stringify({ id: "chk_dup", page: { id: "p1" } });
    const { signature, timestamp } = signPageCrawlPayload(body, "test-webhook-secret");

    const makeReq = () =>
      new NextRequest("http://localhost:3000/api/webhooks/pagecrawl", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PageCrawl-Signature": signature,
          "X-PageCrawl-Timestamp": timestamp,
        },
        body,
      });

    const res1 = await POST(makeReq());
    const json1 = await res1.json();
    expect(res1.status).toBe(200);
    expect(json1.duplicate).toBeUndefined();

    const res2 = await POST(makeReq());
    const json2 = await res2.json();
    expect(res2.status).toBe(200);
    expect(json2.duplicate).toBe(true);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("handles a burst of 100 concurrent webhook requests", async () => {
    const requests = Array.from({ length: 100 }, (_, i) => {
      const body = JSON.stringify({ id: `chk_burst_${i}`, page: { id: `p_${i}` } });
      const { signature, timestamp } = signPageCrawlPayload(body, "test-webhook-secret");
      return POST(
        new NextRequest("http://localhost:3000/api/webhooks/pagecrawl", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-PageCrawl-Signature": signature,
            "X-PageCrawl-Timestamp": timestamp,
          },
          body,
        })
      );
    });

    const responses = await Promise.all(requests);
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(mockSend).toHaveBeenCalledTimes(100);
  });
});
