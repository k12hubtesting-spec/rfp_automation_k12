import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockState = vi.hoisted(() => ({
  workerControl: { isPaused: false, modelQuotas: {} as Record<string, unknown> },
  claimResult: [{ id: 42 }] as Array<{ id: number }>,
  pendingRows: [{ id: 42 }] as Array<{ id: number }>,
  updatedValues: [] as Array<Record<string, unknown>>,
  processShouldThrow: null as Error | null,
  sourcesRows: [{ key: "nc_evp", type: "open_json", lastRunAt: null as Date | null }],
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

const mockRunSourceSync = vi.hoisted(() =>
  vi.fn(async () => ({ itemsFound: 5, newCount: 2, updatedCount: 0, skippedCount: 3, educationCount: 2 }))
);
vi.mock("@/lib/sources/ingest", () => ({
  runSourceSync: mockRunSourceSync,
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
      then: (res: (v: unknown) => void) =>
        res(table === schema.sources ? mockState.sourcesRows : []),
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
  createWorkerChainHeaders,
  drainPendingWebhooks,
  processPendingWebhookSafe,
  shouldProcessWebhookInline,
  syncStaleActiveSourcesIfDue,
  verifyWorkerChainHeaders,
} from "@/lib/queue/serverlessWorker";
import { ClassifierRateLimitError } from "@/lib/pipeline/classifier";
import { GET as getCronWorker, POST as postCronWorker } from "@/app/api/cron/worker/route";
import { recoverStuckProcessingEvents } from "@/lib/queue/recovery";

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
    mockState.sourcesRows = [{ key: "nc_evp", type: "open_json", lastRunAt: null }];
    mockProcessWebhookEvent.mockClear();
    mockFlushAssignments.mockClear();
    mockRunSourceSync.mockClear();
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

    const sourcesRes = await getCronWorker(
      new NextRequest("https://rfpautomationk12.vercel.app/api/cron/worker?task=sources", {
        headers: { authorization: "Bearer cron_test_secret" },
      })
    );
    expect(sourcesRes.status).toBe(200);
    expect(mockRunSourceSync).toHaveBeenCalledWith("nc_evp", { maxRequests: 15 });
    expect(mockFlushAssignments).toHaveBeenCalled();
  });

  it("syncs stale sources via syncStaleActiveSourcesIfDue and skips fresh ones", async () => {
    const staleRes = await syncStaleActiveSourcesIfDue({
      staleAfterMinutes: 10,
      ignoreMemoryCooldown: true,
    });
    expect(staleRes.skipped).toBe(false);
    expect(staleRes.syncedKeys).toEqual(["nc_evp"]);
    expect(staleRes.newTotal).toBe(2);
    expect(mockFlushAssignments).toHaveBeenCalled();

    mockRunSourceSync.mockClear();
    mockState.sourcesRows = [{ key: "nc_evp", type: "open_json", lastRunAt: new Date() }];
    const freshRes = await syncStaleActiveSourcesIfDue({
      staleAfterMinutes: 10,
      ignoreMemoryCooldown: true,
    });
    expect(freshRes.skipped).toBe(true);
    expect(freshRes.reason).toBe("fresh");
    expect(mockRunSourceSync).not.toHaveBeenCalled();
  });

  it("signs and verifies internal self-chain worker headers and honors 2m stuck recovery", async () => {
    const chainHeaders = createWorkerChainHeaders(2, 1_700_000_000_000);
    expect(chainHeaders).not.toBeNull();
    expect(verifyWorkerChainHeaders(new Headers(chainHeaders!), 1_700_000_010_000)).toBe(true);
    expect(verifyWorkerChainHeaders(new Headers(chainHeaders!), 1_700_000_400_000)).toBe(false);

    const liveHeaders = createWorkerChainHeaders(1)!;
    const postRes = await postCronWorker(
      new NextRequest("https://rfpautomationk12.vercel.app/api/cron/worker?task=webhooks&hop=1", {
        method: "POST",
        headers: liveHeaders,
      })
    );
    expect(postRes.status).toBe(200);
    expect(vi.mocked(recoverStuckProcessingEvents)).toHaveBeenCalledWith(2, false);

    mockState.pendingRows = [{ id: 42 }];
    const drainRes = await drainPendingWebhooks({ maxEvents: 10, timeBudgetMs: 10_000, triggerNextHop: false });
    expect(drainRes.processed).toBe(1);
    expect(drainRes.chainedNextHop).toBe(false);
  });
});
