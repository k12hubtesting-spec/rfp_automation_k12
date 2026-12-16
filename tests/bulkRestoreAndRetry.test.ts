import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockResetPool = vi.fn();
const mockTriggerAssign = vi.fn(async () => ({ assignedCount: 1, assignments: [] }));
const mockFlushPending = vi.fn(async () => ({ written: 1, failed: 0 }));

let updateCalls: Array<{ table: string; set: Record<string, unknown> }> = [];
let mockSelectedChanges: Array<Record<string, unknown>> = [];
let mockExistingAssignments: Array<Record<string, unknown>> = [];

vi.mock("@/db", () => {
  const makeSelectChain = (tbl?: Record<string, unknown>) => {
    const chain: Record<string, unknown> = {
      from: (t: Record<string, unknown>) => makeSelectChain(t),
      leftJoin: () => chain,
      where: () => chain,
      groupBy: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      offset: async () => [],
      catch: () => chain,
      then: (resolve: (v: unknown) => void) => {
        if (tbl?.__name === "rfpChanges") {
          resolve(mockSelectedChanges);
          return;
        }
        if (tbl?.__name === "rfpAssignments") {
          resolve(mockExistingAssignments);
          return;
        }
        resolve([]);
      },
    };
    return chain;
  };

  return {
    resetPool: (...args: unknown[]) => mockResetPool(...args),
    getDb: () => ({
      select: () => makeSelectChain(),
      update: (tbl: { __name?: string }) => ({
        set: (values: Record<string, unknown>) => ({
          where: () => {
            updateCalls.push({ table: tbl.__name ?? "unknown", set: values });
            const res = [{ id: 101 }];
            return {
              returning: async () => res,
              then: (resolve: (v: unknown) => void) => resolve(res),
            };
          },
        }),
      }),
    }),
    schema: {
      rfpChanges: {
        __name: "rfpChanges",
        id: "id",
        connectionId: "connection_id",
        changeType: "change_type",
        rawDiff: "raw_diff",
        summary: "summary",
        updatedAt: "updated_at",
        schoolId: "school_id",
        detectedAt: "detected_at",
      },
      rfpAssignments: {
        __name: "rfpAssignments",
        id: "id",
        rfpChangeId: "rfp_change_id",
        status: "status",
        sheetRowNumber: "sheet_row_number",
      },
      webhookEvents: { __name: "webhookEvents", id: "id", receivedAt: "received_at" },
      processingLog: { __name: "processingLog", processedAt: "processed_at" },
      jobRuns: { __name: "jobRuns", startedAt: "started_at" },
      checkLedger: { __name: "checkLedger", receivedAt: "received_at" },
      webhookAttempts: { __name: "webhookAttempts", id: "id", attemptedAt: "attempted_at", result: "result" },
      webhookWatchdogState: { __name: "webhookWatchdogState", connectionId: "connection_id" },
      webhookWatchdogLogs: { __name: "webhookWatchdogLogs", createdAt: "created_at" },
      schools: { __name: "schools", id: "id", name: "name" },
      pagecrawlConnections: { __name: "pagecrawlConnections", id: "id" },
    },
  };
});

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: 81, email: "admin@example.com", role: "admin" as const },
    effectiveRole: "admin" as const,
    policy: {
      teamWideAccess: true,
      blockedPages: [],
      blockedApis: [],
      blockedFields: [],
      blockedActions: [],
    },
  }),
  requireAdminApi: async () => ({
    ok: true,
    user: { userId: 81, email: "admin@example.com", role: "admin" as const },
    effectiveRole: "admin" as const,
    policy: {
      teamWideAccess: true,
      blockedPages: [],
      blockedApis: [],
      blockedFields: [],
      blockedActions: [],
    },
  }),
  getAllowedConnectionIds: async () => null,
  connectionOrSharedScopeCondition: () => undefined,
}));

vi.mock("@/lib/sheets/assignTrigger", () => ({
  triggerAssignmentForChangesDetailed: (...args: unknown[]) => mockTriggerAssign(...(args as [])),
}));

vi.mock("@/lib/sheets/assign", () => ({
  flushPendingAssignmentsToSheet: (...args: unknown[]) => mockFlushPending(...(args as [])),
  withdrawAssignmentForChange: async () => {},
}));

import { isTransientDbError, withDbRetry } from "@/db/retry";
import { POST as postBulkReview } from "@/app/api/changes/bulk-review/route";
import { GET as getAdminJobs } from "@/app/api/admin/jobs/route";

describe("DB Retry & Bulk Undo-Dismiss Restore", () => {
  beforeEach(() => {
    mockResetPool.mockClear();
    mockTriggerAssign.mockClear();
    mockFlushPending.mockClear();
    updateCalls = [];
    mockSelectedChanges = [];
    mockExistingAssignments = [];
  });

  it("retries once and resets the pool on transient timeout/socket errors", async () => {
    expect(isTransientDbError(new Error("Query read timeout"))).toBe(true);
    expect(isTransientDbError(Object.assign(new Error("reset"), { code: "ECONNRESET" }))).toBe(true);
    expect(isTransientDbError(new Error("syntax error at or near SELECT"))).toBe(false);

    let attempts = 0;
    const res = await withDbRetry(async () => {
      attempts++;
      if (attempts === 1) throw new Error("Query read timeout");
      return "ok";
    });
    expect(res).toBe("ok");
    expect(attempts).toBe(2);
    expect(mockResetPool).toHaveBeenCalledTimes(1);

    await expect(
      withDbRetry(async () => {
        throw new Error("invalid input syntax for integer");
      })
    ).rejects.toThrow("invalid input syntax");
    expect(mockResetPool).toHaveBeenCalledTimes(1);
  });

  it("restores bulk-dismissed items from _undoSnapshot and reactivates withdrawn sheet assignments", async () => {
    mockSelectedChanges = [
      {
        id: 101,
        summary: "Security Services RFP",
        rawDiff: {
          added_lines: ["Security Services RFP"],
          _undoSnapshot: {
            changeType: "new_rfp",
            needsReview: false,
            reviewStatus: "new",
            isImportant: true,
          },
        },
      },
      {
        id: 102,
        summary: "Roofing RFP",
        rawDiff: {
          added_lines: ["Roofing RFP"],
          _undoSnapshot: {
            changeType: "new_rfp",
            needsReview: false,
            reviewStatus: "reviewed",
            isImportant: true,
          },
        },
      },
    ];
    mockExistingAssignments = [
      {
        id: 5001,
        rfpChangeId: 101,
        status: "withdrawn",
        sheetRowNumber: 14,
      },
    ];

    const req = new NextRequest("http://localhost:3000/api/changes/bulk-review", {
      method: "POST",
      body: JSON.stringify({ action: "restore_undo_snapshots" }),
    });
    const res = await postBulkReview(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.updatedCount).toBe(2);
    expect(json.ids).toEqual([101, 102]);
    expect(json.restoredAssignments).toBe(1);

    const changeUpdates = updateCalls.filter((u) => u.table === "rfpChanges");
    expect(changeUpdates).toHaveLength(2);
    expect(changeUpdates[0].set.changeType).toBe("new_rfp");
    expect(changeUpdates[0].set.needsReview).toBe(false);
    expect((changeUpdates[0].set.rawDiff as Record<string, unknown>)._undoSnapshot).toBeUndefined();

    const assignUpdates = updateCalls.filter((u) => u.table === "rfpAssignments");
    expect(assignUpdates).toHaveLength(1);
    expect(assignUpdates[0].set.status).toBe("written");

    // 102 had no existing assignment, so triggerAssignmentForChangesDetailed should run for [102]
    expect(mockTriggerAssign).toHaveBeenCalledWith(
      [102],
      expect.objectContaining({ respectStartFrom: false, flushNow: true })
    );
  });

  it("handles GET /api/admin/jobs cleanly without throwing 500", async () => {
    const req = new NextRequest("http://localhost:3000/api/admin/jobs");
    const res = await getAdminJobs(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Array.isArray(json.recentWebhooks)).toBe(true);
    expect(json.syncStatus).toBeTruthy();
  });
});
