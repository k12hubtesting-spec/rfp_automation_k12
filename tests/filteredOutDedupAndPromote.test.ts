import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

let isGetChangesTest = false;
const executedSqlChunks: string[] = [];
const ledgerUpdates: Array<Record<string, unknown>> = [];

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: () => {},
  };
});

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: 2, email: "vansh@example.com", role: "admin" as const },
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
  connectionScopeCondition: () => undefined,
  isSchoolAccessibleToMember: async () => true,
  memberAssociatedConnectionsSql: () => ({}),
  memberAssociatedSchoolUrlSql: () => ({}),
}));

vi.mock("@/lib/dataset/labelledDataset", () => ({
  recordLabelledExample: async () => {},
}));

vi.mock("@/lib/dismissed/service", () => ({
  detectDismissedRecordsTable: async () => true,
  buildDiffPreviewLines: () => "+ Bid Opening",
  recordDismissedItem: async () => {},
  resolveDismissedItemByRef: async () => {},
}));

vi.mock("@/lib/sheets/assignTrigger", () => ({
  triggerAssignmentForChangesDetailed: async (ids: number[]) => ({
    assignedCount: ids.length,
    assignments: ids.map((id) => ({
      rfpChangeId: id,
      assigneeName: "vansh",
      tabName: "vansh",
      status: "written",
    })),
    skippedReasons: [],
    sheetWritten: ids.length,
  }),
}));

vi.mock("@/lib/sheets/resolveAssignee", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sheets/resolveAssignee")>(
    "@/lib/sheets/resolveAssignee"
  );
  return {
    ...actual,
    loadActiveAssigneesCached: async () => [],
  };
});

vi.mock("@/lib/queue/serverlessWorker", () => ({
  drainPendingWebhooks: async () => 0,
  shouldProcessWebhookInline: () => false,
  syncStaleActiveSourcesIfDue: async () => {},
}));

vi.mock("@/lib/sheets/assign", () => ({
  ensureManualReviewBacklogAssigned: async () => 0,
  flushPendingAssignmentsToSheet: async () => ({ skipped: false, written: 0, failed: 0, positions: [], errors: [] }),
}));

function flattenSqlStrings(node: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (!node || typeof node !== "object" || seen.has(node)) return out;
  seen.add(node);
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj.value)) {
    for (const v of obj.value) flattenSqlStrings(v, out, seen);
  }
  if (Array.isArray(obj.queryChunks)) {
    for (const ch of obj.queryChunks) flattenSqlStrings(ch, out, seen);
  }
  if (typeof obj.__name === "string") {
    out.push(obj.__name);
  }
  return out;
}

vi.mock("@/db", () => {
  const makeSelectChain = (tableObj?: Record<string, unknown>) => {
    const chain: Record<string, unknown> = {
      from: (tbl: Record<string, unknown>) => makeSelectChain(tbl),
      leftJoin: () => chain,
      innerJoin: () => chain,
      where: (cond: unknown) => {
        if (tableObj?.__name === "rfpChanges") {
          executedSqlChunks.push(flattenSqlStrings(cond).join(" "));
        }
        return chain;
      },
      groupBy: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      offset: async () => [],
      catch: () => chain,
      then: (resolve: (v: unknown) => void) => {
        if (!isGetChangesTest && tableObj?.__name === "rfpChanges") {
          resolve([
            {
              rc: {
                id: 2842,
                schoolId: 18535,
                rfpRowId: 901,
                changeType: "not_relevant",
                rfpTitle: "Electronics Bidding",
                rfpId: "EL-2026",
                dueDate: "11/30/2026",
                dueDateParsed: "2026-11-30",
                summary: "Filtered earlier",
                rawDiff: { added_lines: ["Electronics Bidding"] },
              },
              schoolName: "Hartford Public Schools",
              schoolUrl: "https://hartford.example.edu/bids",
              pagecrawlLink: "https://pagecrawl.io/p/18535",
            },
          ]);
          return;
        }
        resolve([]);
      },
    };
    return chain;
  };

  const makeUpdateChain = (tableObj?: Record<string, unknown>) => ({
    set: (vals: Record<string, unknown>) => ({
      where: () => {
        if (tableObj?.__name === "checkLedger") {
          ledgerUpdates.push(vals);
        }
        return {
          returning: async () => [],
          catch: () => Promise.resolve([]),
          then: (resolve: (v: unknown) => void) => resolve([]),
        };
      },
    }),
  });

  return {
    getDb: () => ({
      execute: async (query: unknown) => {
        const text = flattenSqlStrings(query).join(" ");
        executedSqlChunks.push(text);
        if (text.includes("COUNT(*) FILTER")) {
          return {
            rows: [
              {
                total_checked: 10,
                accepted_webhooks: 8,
                rejected_webhooks: 0,
                saved_checks: 4,
                filtered_out_count: 2,
                past_due_hidden_count: 0,
                non_new_rfp_count: 0,
                duplicate_count: 1,
                undoable_dismiss_count: 0,
              },
            ],
          };
        }
        return { rows: [] };
      },
      select: () => makeSelectChain(),
      update: (tbl: Record<string, unknown>) => makeUpdateChain(tbl),
    }),
    schema: {
      rfpChanges: {
        __name: "rfpChanges",
        id: "id",
        schoolId: "school_id",
        connectionId: "connection_id",
        rfpRowId: "rfp_row_id",
        changeType: "change_type",
        needsReview: "needs_review",
        reviewStatus: "review_status",
        adminCorrected: "admin_corrected",
        dueDateParsed: "due_date_parsed",
        detectedAt: "detected_at",
        createdAt: "created_at",
        rfpId: "rfp_id",
        rfpTitle: "rfp_title",
        dueDate: "due_date",
        summary: "summary",
        agencyName: "agency_name",
        isImportant: "is_important",
        isEducation: "is_education",
        sourceKey: "source_key",
        rawDiff: "raw_diff",
        confidence: "confidence",
      },
      users: { __name: "users", id: "id", email: "email" },
      checkLedger: {
        __name: "checkLedger",
        id: "id",
        linkedChangeIds: "linked_change_ids",
        outcomeDetail: "outcome_detail",
      },
      rfps: { __name: "rfps", id: "id", status: "status", documents: "documents" },
      schools: { __name: "schools", id: "id", name: "name", pageUrl: "page_url", pagecrawlLink: "pagecrawl_link", connectionId: "connection_id", isTest: "is_test" },
      webhookEvents: { __name: "webhookEvents", id: "id" },
      webhookAttempts: { __name: "webhookAttempts", id: "id", attemptedAt: "attempted_at", connectionId: "connection_id", result: "result" },
      processingLog: { __name: "processingLog", id: "id", webhookEventId: "webhook_event_id", processedAt: "processed_at" },
      possibleDuplicates: { __name: "possibleDuplicates", id: "id", createdAt: "created_at", status: "status" },
      hiddenSampleReviews: { __name: "hiddenSampleReviews", refId: "ref_id", refKind: "ref_kind" },
    },
  };
});

import { GET as getFilteredReports, POST as postFilteredReports } from "@/app/api/filtered-reports/route";
import { GET as getChanges } from "@/app/api/changes/route";

describe("Filtered-Out Records dedup & mark_new_rfp exit guarantees", () => {
  beforeEach(() => {
    isGetChangesTest = false;
    executedSqlChunks.length = 0;
    ledgerUpdates.length = 0;
  });

  it("excludes admin_corrected new_rfp past-due items from SQL CTEs without altering existing filters", async () => {
    const req = new NextRequest("http://localhost:3000/api/filtered-reports?category=all&page=1&limit=25");
    const res = await getFilteredReports(req);
    expect(res.status).toBe(200);

    const joined = executedSqlChunks.join("\n");
    expect(joined).toContain("rc_base");
    expect(joined).toContain("ledger_visible");
    expect(joined).toContain("rc.admin_corrected = true");
    expect(joined).toContain("'rfp_changes_saved', 'needs_review', 'restored_to_needs_review', 'user_marked_not_relevant'");
  });

  it("updates linked checkLedger row with adminPreserved=true on mark_new_rfp regardless of prior outcomeDetail", async () => {
    const req = new NextRequest("http://localhost:3000/api/filtered-reports", {
      method: "POST",
      body: JSON.stringify({ action: "mark_new_rfp", refKind: "rfp_change", id: 2842 }),
    });
    const res = await postFilteredReports(req);
    expect(res.status).toBe(200);
    expect(ledgerUpdates.length).toBeGreaterThanOrEqual(1);
    expect(ledgerUpdates[0]?.outcome).toBe("analysed");
    expect(ledgerUpdates[0]?.outcomeDetail).toBe("rfp_changes_saved");
    expect(ledgerUpdates[0]?.adminPreserved).toBe(true);
  });

  it("includes adminCorrected=true bypass inside /api/changes default hidePastDue filter", async () => {
    isGetChangesTest = true;
    const req = new NextRequest("http://localhost:3000/api/changes");
    const res = await getChanges(req);
    expect(res.status).toBe(200);

    const serializedConds = executedSqlChunks.join("\n");
    expect(serializedConds).toContain("admin_corrected");
  });
});
