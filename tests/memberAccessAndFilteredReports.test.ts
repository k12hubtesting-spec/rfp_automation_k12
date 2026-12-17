import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

let mockUser = { userId: 90, email: "vansh@example.com", role: "member" as "admin" | "member" };
let mockEffectiveRole: "admin" | "member" = "member";
let mockMode: "changes" | "detail_other" | "detail_own" | "detail_manual_review_other" | "detail_manual_review_own" | "detail_filtered" | "filtered_reports" | "filtered_detail" = "changes";
let lastSqlDebug = "";

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: mockUser,
    effectiveRole: mockEffectiveRole,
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

vi.mock("@/lib/sheets/resolveAssignee", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sheets/resolveAssignee")>(
    "@/lib/sheets/resolveAssignee"
  );
  return {
    ...actual,
    lookupAssigneeNameForChange: async () =>
      mockMode === "detail_other" || mockMode === "detail_manual_review_other"
        ? "daksh"
        : mockMode === "detail_filtered"
          ? ""
          : "vansh",
    lookupUserAssigneeName: async () => ({
      assigneeName: mockUser.role === "member" ? "vansh" : null,
      hasAssigneesConfigured: true,
    }),
  };
});

vi.mock("@/db", () => {
  const makeSelectChain = (tableObj?: Record<string, unknown>) => {
    const chain: Record<string, unknown> = {
      from: (tbl: Record<string, unknown>) => makeSelectChain(tbl),
      leftJoin: () => chain,
      innerJoin: () => chain,
      where: (cond: unknown) => {
        try {
          lastSqlDebug += JSON.stringify(cond);
        } catch {}
        return chain;
      },
      groupBy: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      offset: async () => [],
      then: (resolve: (val: unknown) => void) => {
        if (tableObj && tableObj.__name === "assignmentAssignees") {
          resolve([
            { id: 1, name: "daksh", tabName: "daksh", userId: 89 },
            { id: 2, name: "vansh", tabName: "vansh", userId: 90 },
          ]);
          return;
        }
        if (
          mockMode === "detail_other" ||
          mockMode === "detail_own" ||
          mockMode === "detail_manual_review_other" ||
          mockMode === "detail_manual_review_own" ||
          mockMode === "detail_filtered"
        ) {
          if (tableObj && tableObj.__name === "rfpChanges") {
            const isManualReviewMode =
              mockMode === "detail_manual_review_other" || mockMode === "detail_manual_review_own";
            resolve([
              {
                change: {
                  id: 500,
                  schoolId: 1,
                  rfpRowId: 10,
                  changeType: mockMode === "detail_filtered" ? "not_relevant" : isManualReviewMode ? "other" : "new_rfp",
                  needsReview: isManualReviewMode,
                  rfpTitle: "Roofing Project",
                  rfpId: "RFP-500",
                  dueDate: "02/15/2027",
                  oldValue: "",
                  newValue: "",
                  summary: mockMode === "detail_filtered" ? "Filtered item" : "New RFP",
                  confidence: 0.95,
                  detectedAt: new Date("2026-12-14T10:00:00Z"),
                  rawDiff: {},
                },
                school: { id: 1, name: "Oak School", pageUrl: "https://oak.edu", pagecrawlLink: "", labels: [] },
                rfp: { id: 10, detailUrl: "", documents: [], linksFound: false, status: "open", agency: "Oak School", postedDate: "", sourceNotice: "" },
              },
            ]);
            return;
          }
          resolve([]);
          return;
        }
        if (mockMode === "filtered_detail") {
          if (tableObj && tableObj.__name === "checkLedger") {
            resolve([
              {
                cl: {
                  id: 1534,
                  schoolId: 42,
                  webhookEventId: 1584,
                  sourcePath: "live_webhook",
                  pageId: "12217321",
                  checkId: "329889284",
                  outcome: "analysed",
                  outcomeDetail: "not_relevant",
                  adminPreserved: false,
                },
                schoolName: "New Berlin School District",
                schoolUrl: "https://www.nbexcellence.org/search",
                pagecrawlLink: "https://pagecrawl.io/monitor/12217321",
                parsedBody: {
                  id: "329889284",
                  changed_at: "2026-12-14T11:30:48Z",
                  markdown_difference: "About 1 results (0. ~17~ *29* seconds)",
                  contents: "Search Results\nAbout 1 results (0.29 seconds)",
                  page: { id: "12217321", name: "New Berlin School District", url: "https://www.nbexcellence.org/search" },
                },
                receivedAt: new Date("2026-12-14T11:30:48Z"),
              },
            ]);
            return;
          }
          if (tableObj && tableObj.__name === "processingLog") {
            resolve([{ details: "Classifier marked all items not_relevant" }]);
            return;
          }
          resolve([]);
          return;
        }
        if (mockMode === "filtered_reports") {
          if (tableObj && tableObj.__name === "checkLedger") {
            resolve([
              {
                id: 1534,
                schoolId: 42,
                schoolName: "New Berlin School District",
                schoolUrl: "https://www.nbexcellence.org/search",
                pagecrawlLink: "",
                sourcePath: "live_webhook",
                pageId: "12217321",
                checkId: "329889284",
                receivedAt: new Date("2026-12-14T11:30:48Z"),
                updatedAt: new Date("2026-12-14T11:30:53Z"),
                outcome: "analysed",
                outcomeDetail: "not_relevant",
                linkedChangeIds: [],
                adminPreserved: false,
                webhookEventId: 1584,
                parsedBody: { markdown_difference: "About 1 results (0. ~17~ *29* seconds)" },
              },
            ]);
            return;
          }
          if (tableObj && tableObj.__name === "processingLog") {
            resolve([{ webhookEventId: 1584, details: "Classifier marked all items not_relevant" }]);
            return;
          }
          if (tableObj && tableObj.__name === "rfpChanges") {
            resolve([
              {
                id: 1639,
                schoolId: 77,
                schoolName: "Lisa Academy North Charter",
                schoolUrl: "https://www.lisaacademy.org",
                pagecrawlLink: "",
                sourceKey: "pagecrawl",
                changeType: "new_rfp",
                rfpId: "VIN-123",
                rfpTitle: "Sale of Underused Trailer",
                dueDate: "10/09/2025",
                dueDateParsed: "2025-10-09",
                oldValue: "",
                newValue: "",
                summary: "Added listing",
                adminCorrected: false,
                rawDiff: { added_lines: ["Bids accepted until 10/09/2025"] },
                createdAt: new Date("2026-12-14T09:51:13Z"),
                detectedAt: new Date("2025-09-25T11:15:35Z"),
              },
            ]);
            return;
          }
          if (tableObj && tableObj.__name === "webhookAttempts") {
            resolve([
              {
                id: 99,
                attemptedAt: new Date("2026-12-14T10:20:51Z"),
                route: "/api/webhooks/pagecrawl",
                result: "bad_signature",
                httpStatus: 401,
                reason: "Signature mismatch",
              },
            ]);
            return;
          }
          resolve([]);
          return;
        }
        // changes route default counts
        resolve([{ count: 0 }]);
      },
    };
    return chain;
  };

  return {
    getDb: () => ({ select: () => makeSelectChain() }),
    schema: {
      assignmentAssignees: { __name: "assignmentAssignees", id: "id", name: "name", userId: "user_id", isActive: "is_active", sortOrder: "sort_order" },
      rfpChanges: { __name: "rfpChanges", id: "id", schoolId: "school_id", connectionId: "connection_id", rfpRowId: "rfp_row_id", changeType: "change_type", needsReview: "needs_review", dueDateParsed: "due_date_parsed", detectedAt: "detected_at", createdAt: "created_at", rfpId: "rfp_id", rfpTitle: "rfp_title", dueDate: "due_date", oldValue: "old_value", newValue: "new_value", summary: "summary", adminCorrected: "admin_corrected", rawDiff: "raw_diff", sourceKey: "source_key", agencyName: "agency_name", reviewStatus: "review_status", isImportant: "is_important", isEducation: "is_education" },
      schools: { __name: "schools", id: "id", name: "name", pageUrl: "page_url", pagecrawlLink: "pagecrawl_link", isTest: "is_test", connectionId: "connection_id" },
      rfps: { __name: "rfps", id: "id", detailUrl: "detail_url", documents: "documents" },
      pagecrawlConnections: { id: "id", ownerUserId: "owner_user_id" },
      users: { id: "id", email: "email" },
      checkLedger: { __name: "checkLedger", id: "id", schoolId: "school_id", webhookEventId: "webhook_event_id", sourcePath: "source_path", pageId: "page_id", checkId: "check_id", receivedAt: "received_at", updatedAt: "updated_at", outcome: "outcome", outcomeDetail: "outcome_detail", linkedChangeIds: "linked_change_ids", adminPreserved: "admin_preserved" },
      webhookEvents: { id: "id", parsedBody: "parsed_body", receivedAt: "received_at", processStatus: "process_status", headers: "headers", connectionId: "connection_id" },
      processingLog: { __name: "processingLog", webhookEventId: "webhook_event_id", details: "details" },
      webhookAttempts: { __name: "webhookAttempts", id: "id", attemptedAt: "attempted_at", route: "route", result: "result", httpStatus: "http_status", reason: "reason", connectionId: "connection_id" },
    },
  };
});

import { GET as getChanges } from "@/app/api/changes/route";
import { GET as getChangeDetail } from "@/app/api/changes/[id]/route";
import { GET as getFilteredReports } from "@/app/api/filtered-reports/route";
import { buildClassifierUserPrompt, selectDynamicFewShotExamples } from "@/lib/pipeline/classifier";
import { deriveFilterReason } from "@/lib/pipeline/filterReason";

describe("Member Assignee Isolation & Filtered Reports", () => {
  beforeEach(() => {
    mockUser = { userId: 90, email: "vansh@example.com", role: "member" };
    mockEffectiveRole = "member";
    mockMode = "changes";
    lastSqlDebug = "";
  });

  it("hides assignees list from members and overrides query param assignee to member's own name", async () => {
    const req = new NextRequest("http://localhost:3000/api/changes?assignee=daksh");
    const res = await getChanges(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.assignees).toEqual([]);
    expect(json.currentUserAssigneeName).toBe("vansh");
    expect(lastSqlDebug).toContain("vansh");
    expect(lastSqlDebug).not.toContain("daksh");

    lastSqlDebug = "";
    const manualReq = new NextRequest("http://localhost:3000/api/changes?needsReview=true&assignee=daksh");
    const manualRes = await getChanges(manualReq);
    expect(manualRes.status).toBe(200);
    expect(lastSqlDebug).toContain("vansh");
    expect(lastSqlDebug).not.toContain("daksh");
  });

  it("returns assignees dropdown list for admins", async () => {
    mockUser = { userId: 81, email: "admin@example.com", role: "admin" };
    mockEffectiveRole = "admin";
    const req = new NextRequest("http://localhost:3000/api/changes");
    const res = await getChanges(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.assignees.length).toBe(2);
  });

  it("blocks members from viewing another user's assigned RFP or Manual Review detail and allows their own", async () => {
    mockMode = "detail_other";
    const req1 = new NextRequest("http://localhost:3000/api/changes/500");
    const res1 = await getChangeDetail(req1, { params: Promise.resolve({ id: "500" }) });
    expect(res1.status).toBe(404);

    mockMode = "detail_own";
    const req2 = new NextRequest("http://localhost:3000/api/changes/500");
    const res2 = await getChangeDetail(req2, { params: Promise.resolve({ id: "500" }) });
    expect(res2.status).toBe(200);

    mockMode = "detail_manual_review_other";
    const reqMr1 = new NextRequest("http://localhost:3000/api/changes/500");
    const resMr1 = await getChangeDetail(reqMr1, { params: Promise.resolve({ id: "500" }) });
    expect(resMr1.status).toBe(404);

    mockMode = "detail_manual_review_own";
    const reqMr2 = new NextRequest("http://localhost:3000/api/changes/500");
    const resMr2 = await getChangeDetail(reqMr2, { params: Promise.resolve({ id: "500" }) });
    expect(resMr2.status).toBe(200);

    mockMode = "detail_filtered";
    const req3 = new NextRequest("http://localhost:3000/api/changes/500");
    const res3 = await getChangeDetail(req3, { params: Promise.resolve({ id: "500" }) });
    expect(res3.status).toBe(200);
    const json3 = await res3.json();
    expect(json3.filterReason).toContain("not relevant");
  });

  it("returns ChangeDetail payload with diff and unchanged page context for check_ledger items", async () => {
    mockMode = "filtered_detail";
    const req = new NextRequest("http://localhost:3000/api/filtered-reports?refKind=check_ledger&id=1534");
    const res = await getFilteredReports(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.detail.schoolName).toBe("New Berlin School District");
    expect(json.detail.rfpDetails.full_text).toContain("About 1 results");
    expect(json.detail.rawDiff.edited_lines.length).toBeGreaterThan(0);
    expect(json.detail.filterReason).toBeTruthy();
  });

  it("derives human-readable filter reasons across filtered/hidden categories", () => {
    expect(deriveFilterReason({ explicitReason: "Hidden by Past Due filter" })).toBe(
      "Hidden by Past Due filter"
    );
    expect(deriveFilterReason({ changeType: "filtered_noise" })).toContain("template noise");
    expect(deriveFilterReason({ userTrainedNotRelevant: true, changeType: "not_relevant" })).toContain(
      "reviewer training"
    );
  });

  it("returns filtered checks, past-due hidden items, and rejected webhooks in /api/filtered-reports with PageCrawl sourceKey", async () => {
    mockMode = "filtered_reports";
    const req = new NextRequest("http://localhost:3000/api/filtered-reports?window=2h");
    const res = await getFilteredReports(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.summary.filteredOutCount).toBe(1);
    expect(json.summary.pastDueHiddenCount).toBe(1);
    expect(json.summary.rejectedWebhooks).toBe(1);
    expect(json.items).toHaveLength(3);
    expect(json.items.map((i: { category: string }) => i.category).sort()).toEqual([
      "not_relevant",
      "past_due",
      "rejected_webhook",
    ]);
    expect(json.items.every((i: { sourceKey: string }) => i.sourceKey === "pagecrawl")).toBe(true);
    const ledgerItem = json.items.find((i: { refKind: string }) => i.refKind === "check_ledger");
    expect(ledgerItem.diffSummary.editedLines).toHaveLength(1);
    const pastDueItem = json.items.find((i: { category: string }) => i.category === "past_due");
    expect(pastDueItem.diffSummary.addedLines).toEqual(["Bids accepted until 10/09/2025"]);
  });

  it("injects user-marked live feedback examples into the AI classifier prompt (including same-school examples)", () => {
    const liveExamples = [
      {
        schoolName: "Lemoore Union Elementary",
        diff: {
          page_id: "12217819",
          school_name: "Lemoore Union Elementary",
          page_url: "",
          pagecrawl_link: "",
          detected_at: "2026-12-14T10:00:00Z",
          added_lines: ["LUESD-IA-RFP-2026 pdf 271 KB file size column updated"],
          removed_lines: [],
          edited_lines: [],
          labels: [],
        },
        isRfpChange: false,
        changeType: "not_relevant",
      },
      {
        schoolName: "Oakridge USD",
        diff: {
          page_id: "55",
          school_name: "Oakridge USD",
          page_url: "",
          pagecrawl_link: "",
          detected_at: "2026-12-14T10:00:00Z",
          added_lines: ["Bid Package 03B Concrete Flatwork Core & Shell due 02/15/2027"],
          removed_lines: [],
          edited_lines: [],
          labels: [],
        },
        isRfpChange: true,
        changeType: "new_rfp",
      },
    ];

    const snippet = selectDynamicFewShotExamples(
      ["LUESD-IA-RFP-2026 pdf 455 KB file size column updated"],
      6,
      1400,
      "Lemoore Union Elementary",
      liveExamples
    );
    expect(snippet).toContain("[USER DECISION - same school]");
    expect(snippet).toContain("expected=not_relevant");

    const prompt = buildClassifierUserPrompt(
      {
        page_id: "55",
        school_name: "Oakridge USD",
        page_url: "https://oakridge.edu/bids",
        pagecrawl_link: "",
        detected_at: "2026-12-14T11:00:00Z",
        added_lines: ["Bid Package 04A Masonry Core & Shell due 02/28/2027"],
        removed_lines: [],
        edited_lines: [],
        labels: [],
      },
      ["Bid Package 04A Masonry Core & Shell due 02/28/2027"],
      liveExamples
    );
    expect(prompt).toContain("[USER DECISION - same school] expected=new_rfp");
  });
});
