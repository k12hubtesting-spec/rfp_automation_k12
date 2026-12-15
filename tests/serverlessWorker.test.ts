import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockState = vi.hoisted(() => ({
  workerControl: { isPaused: false, modelQuotas: {} as Record<string, unknown> },
  claimResult: [{ id: 42 }] as Array<{ id: number }>,
  pendingRows: [{ id: 42 }] as Array<{ id: number }>,
  updatedValues: [] as Array<Record<string, unknown>>,
  processShouldThrow: null as Error | null,
}));

const mockProcessWebhookEvent = vi.hoisted(() =>
  vi.fn(async () => {
    if (mockState.processShouldThrow) throw mockState.processShouldThrow;
    return { status: "saved", details: "ok", createdChangeIds: [101] };
  })
);
const mockFlushAssignments = vi.hoisted(() =>
  vi.fn(async () => ({ skipped: false, written: 1, failed: 0, positions: [], errors: [] }))
);

vi.mock("@/lib/pipeline/processWebhook", () => ({
  processWebhookEvent: mockProcessWebhookEvent,
}));

vi.mock("@/lib/sheets/assign", () => ({
  flushPendingAssignmentsToSheet: mockFlushAssignments,
}));

vi.mock("@/lib/pagecrawl/webhookWatchdog", () => ({
  runWebhookWatchdog: vi.fn(async () => ({ checkedAt: "", connections: [], anyAlerts: false, lagMinutes: 0 })),
}));

vi.mock("@/lib/reconciliation/reconcile", () => ({
  runPollSync: vi.fn(async () => ({})),
}));

vi.mock("@/lib/sheets/sync", () => ({
  runSheetSync: vi.fn(async () => ({})),
}));

vi.mock("@/lib/sources/ingest", () => ({
  runSourceSync: vi.fn(async () => ({})),
}));

vi.mock("@/lib/queue/recovery", () => ({
  recoverStuckProcessingEvents: vi.fn(async () => ({ recoveredIds: [] })),
}));

vi.mock("@/lib/api-auth", () => ({
  requireAdminApi: vi.fn(async () => ({
    ok: false,
    response: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
  })),
}));

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema");
  const makeSelectChain = (table: unknown) => {
    const chain: Record<string, unknown> = {
      from: (t: unknown) => makeSelectChain(t),
      where: () => chain,
      orderBy: () => chain,
      limit: async () => {
        if (table === schema.workerControl) return [mockState.workerControl];
        if (table === schema.webhookEvents) return mockState.pendingRows;
        return [];
      },
      catch: async () => [],
    };
    return chain;
  };
  return {
    schema,
    getDb: () => ({
      select: () => makeSelectChain(null),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          mockState.updatedValues.push(vals);
          return {
            where: () => ({
              returning: async () => mockState.claimResult,
              then: (res: (v: unknown) => void) => res([]),
            }),
          };
        },
      }),
    }),
  };
});

import {
  processPendingWebhookSafe,
  shouldProcessWebhookInline,
} from "@/lib/queue/serverlessWorker";
import { ClassifierRateLimitError } from "@/lib/pipeline/classifier";
import { GET as getCronWorker } from "@/app/api/cron/worker/route";

describe("Serverless Worker & Inline Webhook Processing", () => {
  const prevVercel = process.env.VERCEL;
  const prevInline = process.env.WEBHOOK_INLINE_PROCESS;
  const prevCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    delete process.env.VERCEL;
    delete process.env.WEBHOOK_INLINE_PROCESS;
    process.env.CRON_SECRET = "cron_test_secret";
    mockState.workerControl = { isPaused: false, modelQuotas: {} };
    mockState.claimResult = [{ id: 42 }];
    mockState.pendingRows = [{ id: 42 }];
    mockState.updatedValues = [];
    mockState.processShouldThrow = null;
    mockProcessWebhookEvent.mockClear();
    mockFlushAssignments.mockClear();
  });

  afterEach(() => {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevInline === undefined) delete process.env.WEBHOOK_INLINE_PROCESS;
    else process.env.WEBHOOK_INLINE_PROCESS = prevInline;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
  });

  it("enables inline processing on Vercel without changing localhost defaults", () => {
    expect(shouldProcessWebhookInline()).toBe(false);
    process.env.VERCEL = "1";
    expect(shouldProcessWebhookInline()).toBe(true);
    delete process.env.VERCEL;
    process.env.WEBHOOK_INLINE_PROCESS = "true";
    expect(shouldProcessWebhookInline()).toBe(true);
  });

  it("skips safely when an event is already claimed by another worker", async () => {
    mockState.claimResult = [];
    const res = await processPendingWebhookSafe(42);
    expect(res.status).toBe("already_claimed");
    expect(mockProcessWebhookEvent).not.toHaveBeenCalled();
  });

  it("processes claimed webhook events and flushes pending assignment rows", async () => {
    const res = await processPendingWebhookSafe(42);
    expect(res.status).toBe("processed");
    expect(mockProcessWebhookEvent).toHaveBeenCalledWith(42);
    expect(mockFlushAssignments).toHaveBeenCalledWith({ includeFailed: false });
  });

  it("resets event back to pending on rate limit without leaving it stuck in processing", async () => {
    mockState.processShouldThrow = new ClassifierRateLimitError("429 RPM limit", 60);
    const res = await processPendingWebhookSafe(42);
    expect(res.status).toBe("rate_limited");
    expect(
      mockState.updatedValues.some((v) => v.processStatus === "pending" && v.processingStartedAt === null)
    ).toBe(true);
  });

  it("protects /api/cron/worker with CRON_SECRET and allows authorized cron calls", async () => {
    const unauth = await getCronWorker(
      new NextRequest("https://rfpautomationk12.vercel.app/api/cron/worker")
    );
    expect(unauth.status).toBe(401);

    const auth = await getCronWorker(
      new NextRequest("https://rfpautomationk12.vercel.app/api/cron/worker?sync=false", {
        headers: { authorization: "Bearer cron_test_secret" },
      })
    );
    expect(auth.status).toBe(200);
    const data = await auth.json();
    expect(data.ok).toBe(true);
    expect(data.result.drain.processed).toBe(1);
  });
});
