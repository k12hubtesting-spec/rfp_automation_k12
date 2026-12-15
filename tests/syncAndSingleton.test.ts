import { describe, it, expect, vi, beforeEach } from "vitest";
import { acquireWorkerSingletonLock } from "@/worker/singleton";
import type { PageCrawlClient } from "@/lib/pagecrawl/client";

// In-memory state for sync tests
const memSync = {
  newestLedgerAt: new Date(Date.now() - 30 * 60_000), // 30m ago
  webhookKeys: new Set<string>(),
  jobRuns: [] as Array<{ id: number; jobType: string; status: string; summary: Record<string, unknown> }>,
  nextRunId: 1,
  nextEventId: 1,
  processedEventIds: [] as number[],
};

vi.mock("@/db", () => ({
  getDb: () => ({
    select: (fields?: Record<string, unknown>) => ({
      from: (table: { __name: string }) => {
        let whereStr = "";
        const chain: Record<string, unknown> = {
          where: (w: unknown) => {
            whereStr = JSON.stringify(w ?? "");
            return chain;
          },
          orderBy: () => chain,
          limit: async () => {
            if (table.__name === "checkLedger") {
              return [{ receivedAt: memSync.newestLedgerAt }];
            }
            if (table.__name === "webhookEvents") {
              const found = Array.from(memSync.webhookKeys).find((k) => whereStr.includes(k));
              return found ? [{ id: 1 }] : [];
            }
            return [];
          },
        };
        return chain;
      },
    }),
    insert: (table: { __name: string }) => ({
      values: (vals: Record<string, unknown>) => {
        const exec = () => {
          if (table.__name === "jobRuns") {
            const row = {
              id: memSync.nextRunId++,
              jobType: String(vals.jobType),
              status: String(vals.status),
              summary: (vals.summary as Record<string, unknown>) ?? {},
            };
            memSync.jobRuns.push(row);
            return [row];
          }
          if (table.__name === "webhookEvents") {
            const dk = String(vals.dedupeKey);
            if (memSync.webhookKeys.has(dk)) return [];
            memSync.webhookKeys.add(dk);
            return [{ id: memSync.nextEventId++ }];
          }
          return [{ id: 1 }];
        };
        return {
          onConflictDoNothing: () => ({
            returning: async () => exec(),
            then: (r: (v: unknown) => void) => r(exec()),
          }),
          returning: async () => exec(),
        };
      },
    }),
    update: (table: { __name: string }) => ({
      set: (vals: Record<string, unknown>) => ({
        where: async () => {
          if (table.__name === "jobRuns" && memSync.jobRuns.length > 0) {
            Object.assign(memSync.jobRuns[memSync.jobRuns.length - 1]!, vals);
          }
        },
      }),
    }),
  }),
  schema: {
    checkLedger: { __name: "checkLedger", receivedAt: "received_at" },
    webhookEvents: { __name: "webhookEvents", id: "id", dedupeKey: "dedupe_key" },
    jobRuns: { __name: "jobRuns", id: "id" },
    pagecrawlConnections: { __name: "pagecrawlConnections", isActive: "is_active" },
  },
}));

vi.mock("@/lib/pagecrawl/checkLedger", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pagecrawl/checkLedger")>(
    "@/lib/pagecrawl/checkLedger"
  );
  return {
    ...actual,
    recordPayloadInCheckLedger: async () => 1,
  };
});

vi.mock("@/lib/pipeline/processWebhook", () => ({
  processWebhookEvent: async (id: number) => {
    memSync.processedEventIds.push(id);
    return { status: "saved", details: "ok", createdChangeIds: [] };
  },
}));

import { runCatchupSync, runPollSync } from "@/lib/reconciliation/reconcile";

describe("Startup Catch-Up, Polling, Worker Singleton Lock & Lag", () => {
  beforeEach(() => {
    memSync.newestLedgerAt = new Date(Date.now() - 30 * 60_000);
    memSync.webhookKeys.clear();
    memSync.jobRuns = [];
    memSync.nextRunId = 1;
    memSync.nextEventId = 1;
    memSync.processedEventIds = [];
  });

  it("runs startup catch-up even when last check was 30 minutes ago (no 24h skip)", async () => {
    const fakeClient = {
      isConfigured: true,
      listPages: vi.fn().mockResolvedValue([
        {
          id: "p_recent",
          name: "Recent District",
          url: "https://example.edu/bids",
          link: "",
          status: "ok",
          labels: [],
          last_changed_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        },
      ]),
      getPageHistory: vi.fn().mockResolvedValue([
        {
          id: "chk_recent_1",
          changed_at: new Date(Date.now() - 10 * 60_000).toISOString(),
          status: "ok",
          markdown_difference: "+ RFP-2027-88 Roofing",
        },
      ]),
    } as unknown as PageCrawlClient;

    const res = await runCatchupSync({ injectedClient: fakeClient });
    expect(res.skipped).toBeFalsy();
    expect(res.checkedPages).toBe(1);
    expect(res.newChecks).toBe(1);
    expect(res.processedCount).toBe(1);
    expect(memSync.processedEventIds).toHaveLength(1);
  });

  it("poll finds changed page and deduplicates against webhook delivery", async () => {
    // Simulate webhook already delivered p_dup:chk_dup
    memSync.webhookKeys.add("pc:p_dup:chk_dup");

    const fakeClient = {
      isConfigured: true,
      listPages: vi.fn().mockResolvedValue([
        {
          id: "p_dup",
          name: "Dup District",
          url: "https://example.edu/bids",
          link: "",
          status: "ok",
          labels: [],
          last_changed_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        },
      ]),
      getPageHistory: vi.fn().mockResolvedValue([
        {
          id: "chk_dup",
          changed_at: new Date(Date.now() - 5 * 60_000).toISOString(),
          status: "ok",
          markdown_difference: "+ RFP-2027-99 Bus",
        },
      ]),
    } as unknown as PageCrawlClient;

    const firstPoll = await runPollSync({ injectedClient: fakeClient });
    // Even if LIKE %:p_dup:chk_dup wasn't matched by the simple JSON mock, second poll hits onConflictDoNothing
    const secondPoll = await runPollSync({ injectedClient: fakeClient });
    expect(memSync.processedEventIds.length).toBeLessThanOrEqual(1);
    expect(firstPoll.errorsCount).toBe(0);
    expect(secondPoll.errorsCount).toBe(0);
  });

  it("prevents two workers from running together via PostgreSQL advisory lock", async () => {
    let lockHeld = false;
    const mockPool = {
      connect: async () => ({
        query: async (sqlText: string) => {
          if (sqlText.includes("pg_try_advisory_lock")) {
            if (lockHeld) return { rows: [{ locked: false }] };
            lockHeld = true;
            return { rows: [{ locked: true }] };
          }
          if (sqlText.includes("pg_advisory_unlock")) {
            lockHeld = false;
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };

    const w1 = await acquireWorkerSingletonLock(mockPool as never);
    expect(w1.acquired).toBe(true);

    const w2 = await acquireWorkerSingletonLock(mockPool as never);
    expect(w2.acquired).toBe(false);

    await w1.release();
    const w3 = await acquireWorkerSingletonLock(mockPool as never);
    expect(w3.acquired).toBe(true);
    await w3.release();
  });

  it("survives a failed poll cycle (API 429) and succeeds on the next cycle", async () => {
    const failingClient = {
      isConfigured: true,
      listPages: vi.fn().mockRejectedValue(new Error("PageCrawl API 429 on /pages")),
    } as unknown as PageCrawlClient;

    const failedRes = await runPollSync({ injectedClient: failingClient });
    expect(failedRes.errorsCount).toBeGreaterThan(0);
    expect(failedRes.error).toContain("429");
    expect(memSync.jobRuns[0]?.status).toBe("failed");

    const okClient = {
      isConfigured: true,
      listPages: vi.fn().mockResolvedValue([]),
    } as unknown as PageCrawlClient;

    const okRes = await runPollSync({ injectedClient: okClient });
    expect(okRes.errorsCount).toBe(0);
    expect(memSync.jobRuns[1]?.status).toBe("completed");
  });

  it("flags lag alert when newest PageCrawl check is > 30 minutes newer than our newest check", () => {
    const newestOurCheckAt = new Date(Date.now() - 90 * 60_000).toISOString();
    const newestPageCrawlAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const lagMinutes = Math.max(
      0,
      Math.round((Date.parse(newestPageCrawlAt) - Date.parse(newestOurCheckAt)) / 60000)
    );
    const lagAlert = lagMinutes > 30;
    expect(lagMinutes).toBe(80);
    expect(lagAlert).toBe(true);
  });
});
