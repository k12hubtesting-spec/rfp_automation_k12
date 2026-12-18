import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

interface MemDismissedRow {
  id: number;
  refKind: "rfp_change" | "check_ledger" | "processing_log";
  refId: number;
  dismissedByUserId: number | null;
  dismissedByEmail: string;
  sourceSection: string;
  connectionId: number | null;
  schoolId: number | null;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  sourceKey: string;
  rfpTitle: string;
  rfpId: string;
  dueDate: string;
  summary: string;
  diffLines: string;
  previousChangeType: string;
  previousNeedsReview: boolean;
  previousReviewStatus: string;
  previousIsImportant: boolean;
  status: "pending" | "restored" | "soft_deleted";
  dismissedAt: Date;
  expiresAt: Date;
  resolvedAt: Date | null;
  resolvedByUserId: number | null;
  deletedAt: Date | null;
}

const mem = {
  user: { userId: 88, email: "priyansh@example.com", role: "member" as "admin" | "member" },
  effectiveRole: "member" as "admin" | "member",
  changes: new Map<number, Record<string, unknown>>(),
  schools: new Map<number, { id: number; name: string; pageUrl: string; pagecrawlLink: string }>(),
  dismissed: [] as MemDismissedRow[],
  nextDismissId: 1,
};

const mockRecordLabelledExample = vi.fn(async (_args: unknown) => {});
const mockTriggerAssignment = vi.fn(async (ids: number[]) => ({
  assignedCount: ids.length,
  assignments: [{ rfpChangeId: ids[0], assigneeName: "priyansh", tabName: "priyansh", status: "pending_write" }],
  skippedReasons: [],
  sheetWritten: 1,
}));
const mockWithdrawAssignment = vi.fn(async () => 1);

function sqlToText(queryObj: unknown): string {
  const chunks: string[] = [];
  function walk(node: unknown) {
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    if (Array.isArray(o.value)) chunks.push(o.value.join(""));
    if (Array.isArray(o.queryChunks)) {
      for (const c of o.queryChunks) walk(c);
    }
  }
  walk(queryObj);
  return chunks.join("");
}

function collectFilters(
  node: unknown,
  out: Array<{ op: string; col?: string; val?: unknown }> = []
) {
  if (!node || typeof node !== "object") return out;
  const o = node as Record<string, unknown>;
  if (o.__op === "eq" || o.__op === "gt" || o.__op === "isNull") {
    out.push({
      op: String(o.__op),
      col: (o.col as { name?: string } | undefined)?.name,
      val: o.val,
    });
  } else if (o.__op === "and" && Array.isArray(o.conds)) {
    for (const c of o.conds) collectFilters(c, out);
  }
  return out;
}

vi.mock("drizzle-orm", async () => {
  const actual = await vi.importActual<typeof import("drizzle-orm")>("drizzle-orm");
  return {
    ...actual,
    eq: (col: unknown, val: unknown) => ({ __op: "eq", col, val }),
    gt: (col: unknown, val: unknown) => ({ __op: "gt", col, val }),
    isNull: (col: unknown) => ({ __op: "isNull", col }),
    and: (...conds: unknown[]) => ({ __op: "and", conds }),
  };
});

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: mem.user,
    effectiveRole: mem.effectiveRole,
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
  connectionScopeCondition: () => undefined,
}));

vi.mock("@/lib/dataset/labelledDataset", () => ({
  recordLabelledExample: (args: unknown) => mockRecordLabelledExample(args),
}));

vi.mock("@/lib/sheets/assignTrigger", () => ({
  triggerAssignmentForChangesDetailed: (ids: number[]) => mockTriggerAssignment(ids),
}));

vi.mock("@/lib/sheets/assign", () => ({
  withdrawAssignmentForChange: () => mockWithdrawAssignment(),
}));

vi.mock("@/db", () => {
  const makeTable = (name: string, cols: Record<string, string>) => {
    const t: Record<string, unknown> = { __name: name };
    for (const [k, v] of Object.entries(cols)) t[k] = { name: v };
    return t;
  };
  const schemaObj = {
    dismissedRecords: makeTable("dismissedRecords", {
      id: "id",
      refKind: "ref_kind",
      refId: "ref_id",
      dismissedByUserId: "dismissed_by_user_id",
      dismissedByEmail: "dismissed_by_email",
      sourceSection: "source_section",
      status: "status",
      expiresAt: "expires_at",
      deletedAt: "deleted_at",
      dismissedAt: "dismissed_at",
      schoolName: "school_name",
      rfpTitle: "rfp_title",
      rfpId: "rfp_id",
      summary: "summary",
      diffLines: "diff_lines",
    }),
    rfpChanges: makeTable("rfpChanges", {
      id: "id",
      schoolId: "school_id",
      connectionId: "connection_id",
      changeType: "change_type",
      needsReview: "needs_review",
      reviewStatus: "review_status",
      isImportant: "is_important",
      rawDiff: "raw_diff",
      updatedAt: "updated_at",
    }),
    schools: makeTable("schools", {
      id: "id",
      name: "name",
      pageUrl: "page_url",
      pagecrawlLink: "pagecrawl_link",
    }),
    rfps: makeTable("rfps", { id: "id" }),
    checkLedger: makeTable("checkLedger", { id: "id" }),
    processingLog: makeTable("processingLog", { id: "id" }),
    webhookEvents: makeTable("webhookEvents", { id: "id" }),
  };

  return {
    getDb: () => ({
      execute: async (rawQuery: unknown) => {
        const text = sqlToText(rawQuery);
        if (text.includes("table_name = 'dismissed_records'")) {
          return [{ ok: 1 }];
        }
        return [];
      },
      insert: (table: { __name: string }) => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoUpdate: ({ set }: { set: Record<string, unknown> }) => {
            const existing = mem.dismissed.find(
              (r) => r.refKind === vals.refKind && r.refId === vals.refId
            );
            if (existing) {
              Object.assign(existing, set);
              return [existing];
            }
            const row: MemDismissedRow = {
              id: mem.nextDismissId++,
              refKind: vals.refKind as MemDismissedRow["refKind"],
              refId: Number(vals.refId),
              dismissedByUserId: (vals.dismissedByUserId as number | null) ?? null,
              dismissedByEmail: String(vals.dismissedByEmail ?? ""),
              sourceSection: String(vals.sourceSection ?? "new_rfps"),
              connectionId: (vals.connectionId as number | null) ?? null,
              schoolId: (vals.schoolId as number | null) ?? null,
              schoolName: String(vals.schoolName ?? ""),
              schoolUrl: String(vals.schoolUrl ?? ""),
              pagecrawlLink: String(vals.pagecrawlLink ?? ""),
              sourceKey: String(vals.sourceKey ?? "pagecrawl"),
              rfpTitle: String(vals.rfpTitle ?? ""),
              rfpId: String(vals.rfpId ?? ""),
              dueDate: String(vals.dueDate ?? ""),
              summary: String(vals.summary ?? ""),
              diffLines: String(vals.diffLines ?? ""),
              previousChangeType: String(vals.previousChangeType ?? "other"),
              previousNeedsReview: Boolean(vals.previousNeedsReview),
              previousReviewStatus: String(vals.previousReviewStatus ?? "new"),
              previousIsImportant: Boolean(vals.previousIsImportant),
              status: "pending",
              dismissedAt: (vals.dismissedAt as Date) ?? new Date(),
              expiresAt: (vals.expiresAt as Date) ?? new Date(Date.now() + 7 * 86_400_000),
              resolvedAt: null,
              resolvedByUserId: null,
              deletedAt: null,
            };
            mem.dismissed.push(row);
            return [row];
          },
        }),
      }),
      update: (table: { __name: string }) => ({
        set: (vals: Record<string, unknown>) => ({
          where: (whereNode: unknown) => {
            const execUpdate = () => {
              const filters = collectFilters(whereNode);
              if (table.__name === "dismissedRecords") {
                const updatedRows: MemDismissedRow[] = [];
                const now = new Date();
                for (const r of mem.dismissed) {
                  // Handle expiry update (sql node where expiresAt <= now)
                  const idFilter = filters.find((f) => f.col === "id");
                  const refKindFilter = filters.find((f) => f.col === "ref_kind");
                  const refIdFilter = filters.find((f) => f.col === "ref_id");
                  const matches =
                    filters.length === 0
                      ? r.status === "pending" && !r.deletedAt && r.expiresAt <= now
                      : (!idFilter || r.id === idFilter.val) &&
                        (!refKindFilter || r.refKind === refKindFilter.val) &&
                        (!refIdFilter || r.refId === refIdFilter.val);
                  if (matches) {
                    Object.assign(r, vals);
                    updatedRows.push(r);
                  }
                }
                return updatedRows;
              }
              if (table.__name === "rfpChanges") {
                const idVal = filters.find((f) => f.col === "id")?.val as number | undefined;
                if (idVal != null && mem.changes.has(idVal)) {
                  const cur = mem.changes.get(idVal)!;
                  const cleanVals = { ...vals };
                  if (
                    typeof cleanVals.rawDiff === "object" &&
                    cleanVals.rawDiff !== null &&
                    "queryChunks" in (cleanVals.rawDiff as object)
                  ) {
                    const nextRaw = { ...((cur.rawDiff as Record<string, unknown>) ?? {}) };
                    delete nextRaw._undoSnapshot;
                    cleanVals.rawDiff = nextRaw;
                  }
                  const merged = { ...cur, ...cleanVals };
                  mem.changes.set(idVal, merged);
                  return [merged];
                }
              }
              return [];
            };
            return {
              returning: async () => execUpdate(),
              then: (res: (v: unknown) => void) => res(execUpdate()),
            };
          },
        }),
      }),
      select: (proj?: Record<string, unknown>) => ({
        from: (table: { __name: string }) => {
          let whereNode: unknown = null;
          let groupByCalled = false;
          let limitVal = 100;
          let offsetVal = 0;
          const run = () => {
            const filters = collectFilters(whereNode);
            if (table.__name === "dismissedRecords") {
              const now = new Date();
              const filtered = mem.dismissed.filter((r) => {
                for (const f of filters) {
                  if (f.col === "id" && r.id !== f.val) return false;
                  if (f.col === "status" && r.status !== f.val) return false;
                  if (f.col === "deleted_at" && f.op === "isNull" && r.deletedAt !== null) return false;
                  if (f.col === "expires_at" && f.op === "gt" && !(r.expiresAt > now)) return false;
                  if (f.col === "dismissed_by_user_id" && r.dismissedByUserId !== f.val) return false;
                  if (f.col === "source_section" && r.sourceSection !== f.val) return false;
                }
                return true;
              });
              if (proj && "count" in proj && !groupByCalled) {
                return [{ count: filtered.length }];
              }
              if (proj && "sourceSection" in proj && groupByCalled) {
                const counts = new Map<string, number>();
                for (const r of filtered) counts.set(r.sourceSection, (counts.get(r.sourceSection) ?? 0) + 1);
                return Array.from(counts.entries()).map(([sourceSection, count]) => ({ sourceSection, count }));
              }
              if (proj && "userId" in proj && groupByCalled) {
                const byU = new Map<number, { userId: number; email: string; count: number }>();
                for (const r of filtered) {
                  if (r.dismissedByUserId == null) continue;
                  const cur = byU.get(r.dismissedByUserId) ?? {
                    userId: r.dismissedByUserId,
                    email: r.dismissedByEmail,
                    count: 0,
                  };
                  cur.count++;
                  byU.set(r.dismissedByUserId, cur);
                }
                return Array.from(byU.values());
              }
              return filtered.slice(offsetVal, offsetVal + limitVal);
            }
            if (table.__name === "rfpChanges") {
              const idVal = filters.find((f) => f.col === "id")?.val as number | undefined;
              if (idVal != null && mem.changes.has(idVal)) {
                const rc = mem.changes.get(idVal)!;
                const sc = mem.schools.get(Number(rc.schoolId)) ?? null;
                return [{ rc, schoolName: sc?.name ?? null, schoolUrl: sc?.pageUrl ?? null, pagecrawlLink: sc?.pagecrawlLink ?? null }];
              }
              return [];
            }
            return [];
          };
          const chain = {
            leftJoin: () => chain,
            where: (w: unknown) => {
              whereNode = w;
              return chain;
            },
            groupBy: () => {
              groupByCalled = true;
              return chain;
            },
            orderBy: () => chain,
            limit: (n: number) => {
              limitVal = n;
              return chain;
            },
            offset: (n: number) => {
              offsetVal = n;
              return chain;
            },
            then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
              Promise.resolve(run()).then(res, rej),
          };
          return chain;
        },
      }),
    }),
    schema: schemaObj,
  };
});

import { GET as getDismissed, POST as postDismissed } from "@/app/api/dismissed-records/route";
import { POST as postFilteredReports } from "@/app/api/filtered-reports/route";
import {
  recordDismissedItem,
  resetDismissedRecordsCacheForTests,
  softDeleteExpiredDismissedRecords,
} from "@/lib/dismissed/service";

describe("Dismissed Records module", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDismissedRecordsCacheForTests();
    mem.user = { userId: 88, email: "priyansh@example.com", role: "member" };
    mem.effectiveRole = "member";
    mem.changes.clear();
    mem.schools.clear();
    mem.dismissed = [];
    mem.nextDismissId = 1;

    mem.schools.set(10, {
      id: 10,
      name: "Oakridge School District",
      pageUrl: "https://oakridge.edu/bids",
      pagecrawlLink: "https://pagecrawl.io/monitor/10",
    });
    mem.changes.set(501, {
      id: 501,
      connectionId: 1,
      schoolId: 10,
      agencyName: "Oakridge School District",
      sourceKey: "pagecrawl",
      rfpTitle: "Bus Fleet Upgrade",
      rfpId: "RFP-501",
      dueDate: "05/01/2027",
      oldValue: "",
      newValue: "",
      summary: "Filtered by AI",
      changeType: "not_relevant",
      needsReview: false,
      reviewStatus: "new",
      isImportant: false,
      rawDiff: { added_lines: ["Bus Fleet Upgrade RFP-501"] },
    });
    mem.changes.set(502, {
      id: 502,
      connectionId: 2,
      schoolId: 10,
      agencyName: "Daksh District",
      sourceKey: "pagecrawl",
      rfpTitle: "HVAC Maintenance",
      rfpId: "RFP-502",
      dueDate: "06/01/2027",
      oldValue: "",
      newValue: "",
      summary: "Manual review dismiss",
      changeType: "not_relevant",
      needsReview: false,
      reviewStatus: "reviewed",
      isImportant: false,
      rawDiff: { added_lines: ["HVAC"] },
    });
  });

  it("scopes dismissed records per user for members and isolates actions", async () => {
    await recordDismissedItem({
      refKind: "rfp_change",
      refId: 501,
      dismissedByUserId: 88,
      dismissedByEmail: "priyansh@example.com",
      sourceSection: "new_rfps",
      schoolName: "Oakridge School District",
      rfpTitle: "Bus Fleet Upgrade",
      rfpId: "RFP-501",
    });
    await recordDismissedItem({
      refKind: "rfp_change",
      refId: 502,
      dismissedByUserId: 89,
      dismissedByEmail: "daksh@example.com",
      sourceSection: "manual_review",
      schoolName: "Daksh District",
      rfpTitle: "HVAC Maintenance",
      rfpId: "RFP-502",
    });

    // Priyansh sees ONLY #501
    mem.user = { userId: 88, email: "priyansh@example.com", role: "member" };
    mem.effectiveRole = "member";
    const resP = await getDismissed(new NextRequest("http://localhost:3000/api/dismissed-records"));
    const bodyP = await resP.json();
    expect(bodyP.items.map((i: { refId: number }) => i.refId)).toEqual([501]);

    // Daksh sees ONLY #502, and cannot soft-delete Priyansh's item #1
    mem.user = { userId: 89, email: "daksh@example.com", role: "member" };
    const resD = await getDismissed(new NextRequest("http://localhost:3000/api/dismissed-records"));
    const bodyD = await resD.json();
    expect(bodyD.items.map((i: { refId: number }) => i.refId)).toEqual([502]);

    const forbiddenSoftDel = await postDismissed(
      new NextRequest("http://localhost:3000/api/dismissed-records", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: 1, action: "soft_delete" }),
      })
    );
    expect(forbiddenSoftDel.status).toBe(404);

    // Admin sees both across the team
    mem.user = { userId: 81, email: "admin@example.com", role: "admin" };
    mem.effectiveRole = "admin";
    const resA = await getDismissed(new NextRequest("http://localhost:3000/api/dismissed-records"));
    const bodyA = await resA.json();
    expect(bodyA.items.map((i: { refId: number }) => i.refId)).toEqual([501, 502]);
  });

  it("moves item to Dismissed Records from Filtered-Out Records, then supports New RFP promotion & soft delete", async () => {
    // 1. User marks Not New RFP in Filtered-Out Records -> moves into Dismissed Records for 7-day check
    const moveRes = await postFilteredReports(
      new NextRequest("http://localhost:3000/api/filtered-reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "mark_not_new_rfp",
          refKind: "rfp_change",
          id: 501,
        }),
      })
    );
    expect(moveRes.status).toBe(200);
    const moveJson = await moveRes.json();
    expect(moveJson.movedToDismissed).toBe(true);
    expect(mem.dismissed).toHaveLength(1);
    expect(mem.dismissed[0]?.sourceSection).toBe("filtered_records");
    expect(mem.dismissed[0]?.status).toBe("pending");

    // 2. Inside Dismissed Records, user realizes mistake and clicks "New RFP"
    const promoteRes = await postDismissed(
      new NextRequest("http://localhost:3000/api/dismissed-records", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: mem.dismissed[0]!.id, action: "mark_new_rfp" }),
      })
    );
    expect(promoteRes.status).toBe(200);
    expect(mem.changes.get(501)?.changeType).toBe("new_rfp");
    expect(mem.changes.get(501)?.needsReview).toBe(false);
    expect(mockRecordLabelledExample).toHaveBeenCalledWith(
      expect.objectContaining({ changeType: "new_rfp", isRfpChange: true })
    );
    expect(mockTriggerAssignment).toHaveBeenCalledWith([501]);
    expect(mem.dismissed[0]?.status).toBe("restored");

    // 3. Explicit "Not New RFP" click in Dismissed Records soft-deletes it immediately
    await recordDismissedItem({
      refKind: "rfp_change",
      refId: 502,
      dismissedByUserId: 88,
      dismissedByEmail: "priyansh@example.com",
      sourceSection: "new_rfps",
      schoolName: "Daksh District",
    });
    const row2 = mem.dismissed.find((r) => r.refId === 502)!;
    const delRes = await postDismissed(
      new NextRequest("http://localhost:3000/api/dismissed-records", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: row2.id, action: "soft_delete" }),
      })
    );
    expect(delRes.status).toBe(200);
    expect(row2.status).toBe("soft_deleted");
    expect(row2.deletedAt).toBeInstanceOf(Date);
    expect(mockWithdrawAssignment).toHaveBeenCalled();

    const afterListRes = await getDismissed(
      new NextRequest("http://localhost:3000/api/dismissed-records")
    );
    const afterList = await afterListRes.json();
    expect(afterList.items).toHaveLength(0);
  });

  it("auto soft-deletes records older than 7 days while keeping recent ones active", async () => {
    const now = new Date("2026-12-18T10:00:00Z");
    const eightDaysAgo = new Date(now.getTime() - 8 * 86_400_000);
    const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);

    await recordDismissedItem({
      refKind: "rfp_change",
      refId: 501,
      dismissedByUserId: 88,
      dismissedByEmail: "priyansh@example.com",
      sourceSection: "new_rfps",
      schoolName: "Expired School",
      now: eightDaysAgo,
    });
    await recordDismissedItem({
      refKind: "rfp_change",
      refId: 502,
      dismissedByUserId: 88,
      dismissedByEmail: "priyansh@example.com",
      sourceSection: "manual_review",
      schoolName: "Fresh School",
      now: twoDaysAgo,
    });

    const expiredCount = await softDeleteExpiredDismissedRecords(now);
    expect(expiredCount).toBe(1);
    expect(mem.dismissed.find((r) => r.refId === 501)?.status).toBe("soft_deleted");
    expect(mem.dismissed.find((r) => r.refId === 501)?.deletedAt).toBeInstanceOf(Date);
    expect(mem.dismissed.find((r) => r.refId === 502)?.status).toBe("pending");
    expect(mem.dismissed.find((r) => r.refId === 502)?.deletedAt).toBeNull();
  });
});
