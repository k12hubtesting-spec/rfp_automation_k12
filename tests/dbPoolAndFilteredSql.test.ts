import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "events";
import { NextRequest } from "next/server";

// Fake pg.Pool instances to verify singleton reuse, non-destructive retirement, and retries
const createdPools: FakePool[] = [];

class FakePool extends EventEmitter {
  totalCount = 0;
  idleCount = 0;
  waitingCount = 0;
  ended = false;
  ending = false;
  endCallCount = 0;

  async connect() {
    this.totalCount++;
    return {
      release: () => {
        this.idleCount++;
        this.emit("release");
      },
      query: async () => ({ rows: [] }),
    };
  }

  async end() {
    this.ending = true;
    this.ended = true;
    this.endCallCount++;
  }
}

vi.mock("pg", () => ({
  Pool: function MockPool() {
    const inst = new FakePool();
    createdPools.push(inst);
    return inst;
  },
}));

vi.mock("drizzle-orm/node-postgres", () => ({
  drizzle: (pool: FakePool) => ({
    __pool: pool,
    execute: vi.fn(),
    select: vi.fn(),
  }),
}));

import { getPool, getDb, resetPool, getPoolDiagnostics } from "@/db";
import { withDbRetry, isTransientDbError } from "@/db/retry";

describe("PostgreSQL Pool Reuse, Safe Retirement & Retry", () => {
  beforeEach(() => {
    resetPool();
    createdPools.length = 0;
    process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/testdb";
    process.env.VERCEL = "1";
  });

  it("reuses a single pool and Drizzle instance across concurrent and repeated calls", () => {
    const p1 = getPool();
    const p2 = getPool();
    const d1 = getDb();
    const d2 = getDb();

    expect(p1).toBe(p2);
    expect(d1).toBe(d2);
    expect(createdPools).toHaveLength(1);
    expect(getPoolDiagnostics().hasPool).toBe(true);
  });

  it("defers ending a retired pool until all active checkouts release", async () => {
    const activePool = getPool() as unknown as FakePool;
    activePool.totalCount = 2;
    activePool.idleCount = 1; // 1 active client still running

    resetPool(activePool as unknown as import("pg").Pool);
    // Still active: MUST NOT call end() yet while background/request query holds a client
    expect(activePool.endCallCount).toBe(0);

    // New request immediately receives a fresh healthy pool
    const nextPool = getPool() as unknown as FakePool;
    expect(nextPool).not.toBe(activePool);
    expect(nextPool.ended).toBe(false);

    // Active checkout finishes and releases
    activePool.idleCount = 2;
    activePool.emit("release");
    expect(activePool.endCallCount).toBe(1);
  });

  it("ignores stale resetPool(expectedPool) calls when a newer healthy pool already exists", () => {
    const p1 = getPool() as unknown as import("pg").Pool;
    resetPool(p1);
    const p2 = getPool() as unknown as FakePool;

    // A slow sibling failing on p1 calls resetPool(p1) AFTER p2 is active
    resetPool(p1);
    expect(getPool()).toBe(p2);
    expect(p2.ended).toBe(false);
    expect(p2.endCallCount).toBe(0);
  });

  it("retries transient connection errors with a fresh db instance and rejects non-transient errors", async () => {
    const seenPools: unknown[] = [];
    let attempt = 0;

    const result = await withDbRetry(
      async (db) => {
        attempt++;
        seenPools.push((db as unknown as { __pool: unknown }).__pool);
        if (attempt === 1) {
          throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "ECONNRESET" });
        }
        return "ok";
      },
      { maxRetries: 1, retryDelayMs: 0 }
    );

    expect(result).toBe("ok");
    expect(attempt).toBe(2);
    expect(seenPools[0]).not.toBe(seenPools[1]);

    // Non-transient constraint error must not retry
    let nonTransientAttempts = 0;
    await expect(
      withDbRetry(
        async () => {
          nonTransientAttempts++;
          throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
        },
        { maxRetries: 2, retryDelayMs: 0 }
      )
    ).rejects.toThrow("duplicate key");
    expect(nonTransientAttempts).toBe(1);
    expect(isTransientDbError({ message: "Cannot use a pool after calling end on the pool" })).toBe(true);
    expect(isTransientDbError({ code: "23505", message: "unique constraint" })).toBe(false);
  });
});

describe("Filtered Reports SQL CTE + Pagination Path Verification", () => {
  it("supports executing SQL CTE summary and 25-row page queries via db.execute cleanly", async () => {
    const executeMock = vi
      .fn()
      // Query 1: summary aggregation
      .mockResolvedValueOnce({
        rows: [
          {
            total_checked: 150,
            accepted_webhooks: 90,
            rejected_webhooks: 4,
            saved_checks: 40,
            filtered_out_count: 85,
            past_due_hidden_count: 15,
            non_new_rfp_count: 6,
            duplicate_count: 4,
            undoable_dismiss_count: 2,
          },
        ],
      })
      // Query 2: paginated keys (page 2, total 26 -> 1 key on page 2)
      .mockResolvedValueOnce({
        rows: [
          {
            ref_kind: "rfp_change",
            ref_id: 901,
            sort_ts: new Date("2026-12-16T10:00:00Z"),
            category: "past_due",
            total: 26,
            total_pages: 2,
            safe_page: 2,
          },
        ],
      });

    // Hydration select mock returns ONLY the 1 requested change row
    const fakeHydratedRow = {
      id: 901,
      schoolId: 12,
      schoolName: "Oakridge School District",
      schoolUrl: "https://oakridge.edu/bids",
      pagecrawlLink: "https://pagecrawl.io/p/12",
      sourceKey: "pagecrawl",
      changeType: "new_rfp",
      rfpId: "RFP-901",
      rfpTitle: "District HVAC Upgrade",
      dueDate: "10/01/2025",
      dueDateParsed: "2025-10-01",
      oldValue: "",
      newValue: "",
      summary: "Added HVAC RFP",
      reviewStatus: "new",
      adminCorrected: false,
      createdAt: new Date("2026-12-16T10:00:00Z"),
      detectedAt: new Date("2026-12-16T10:00:00Z"),
      rawAdded: ["HVAC solicitation due 10/01/2025"],
      rawEdited: [],
      rawRemoved: [],
    };

    vi.resetModules();
    vi.doMock("@/lib/api-auth", () => ({
      requireMemberOrAdminApi: async () => ({
        ok: true,
        user: { userId: 1, email: "admin@example.com", role: "admin" as const },
        effectiveRole: "admin" as const,
        policy: { teamWideAccess: true, blockedPages: [], blockedApis: [], blockedFields: [], blockedActions: [] },
      }),
      getAllowedConnectionIds: async () => null,
      connectionOrSharedScopeCondition: () => undefined,
      connectionScopeCondition: () => undefined,
    }));
    vi.doMock("@/db", () => ({
      getDb: () => ({
        execute: executeMock,
        select: () => ({
          from: () => ({
            leftJoin: () => ({
              where: async () => [fakeHydratedRow],
            }),
          }),
        }),
      }),
      getCurrentPool: () => undefined,
      resetPool: () => {},
      schema: {
        rfpChanges: { id: "id", schoolId: "school_id", sourceKey: "source_key", changeType: "change_type", rfpId: "rfp_id", rfpTitle: "rfp_title", agencyName: "agency_name", dueDate: "due_date", dueDateParsed: "due_date_parsed", oldValue: "old_value", newValue: "new_value", summary: "summary", reviewStatus: "review_status", adminCorrected: "admin_corrected", createdAt: "created_at", detectedAt: "detected_at", rawDiff: "raw_diff", rfpRowId: "rfp_row_id", needsReview: "needs_review" },
        schools: { id: "id", name: "name", pageUrl: "page_url", pagecrawlLink: "pagecrawl_link", isTest: "is_test", connectionId: "connection_id" },
        checkLedger: { id: "id", schoolId: "school_id", webhookEventId: "webhook_event_id" },
        webhookAttempts: { id: "id" },
        processingLog: { id: "id", schoolId: "school_id" },
        possibleDuplicates: { id: "id" },
        hiddenSampleReviews: null,
        webhookEvents: { id: "id", parsedBody: "parsed_body" },
        rfps: { id: "id" },
      },
    }));

    const { GET } = await import("@/app/api/filtered-reports/route");
    const req = new NextRequest("http://localhost:3000/api/filtered-reports?window=all&category=all&page=2&limit=25");
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("Server-Timing")).toContain("query;dur=");
    expect(res.headers.get("Server-Timing")).toContain("transform;dur=");
    expect(executeMock).toHaveBeenCalledTimes(2);

    const json = await res.json();
    expect(json.total).toBe(26);
    expect(json.page).toBe(2);
    expect(json.totalPages).toBe(2);
    expect(json.summary).toEqual({
      totalChecked: 150,
      acceptedWebhooks: 90,
      rejectedWebhooks: 4,
      savedChecks: 40,
      filteredOutCount: 85,
      pastDueHiddenCount: 15,
      nonNewRfpCount: 6,
      duplicateCount: 4,
    });
    expect(json.undoableDismissCount).toBe(2);
    expect(json.items).toHaveLength(1);
    expect(json.items[0]).toMatchObject({
      uid: "change:901",
      category: "past_due",
      schoolName: "Oakridge School District",
      rfpId: "RFP-901",
    });

    vi.doUnmock("@/lib/api-auth");
    vi.doUnmock("@/db");
  });
});
