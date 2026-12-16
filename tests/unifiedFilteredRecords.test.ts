import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

let mockTestMode: "list" | "ledger_dup_detail" = "list";

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: 10, email: "member@example.com", role: "member" as const },
    effectiveRole: "member" as const,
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

vi.mock("@/db", () => {
  const makeSelectChain = (tableObj?: Record<string, unknown>) => {
    const chain: Record<string, unknown> = {
      from: (tbl: Record<string, unknown>) => makeSelectChain(tbl),
      leftJoin: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      groupBy: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      offset: async () => [],
      catch: () => chain,
      then: (resolve: (v: unknown) => void) => {
        if (mockTestMode === "ledger_dup_detail") {
          if (tableObj?.__name === "checkLedger") {
            resolve([
              {
                cl: {
                  id: 777,
                  schoolId: 22,
                  webhookEventId: 888,
                  sourcePath: "live_webhook",
                  pageId: "999",
                  checkId: "c-999",
                  outcome: "analysed",
                  outcomeDetail: "duplicate_rfp_change_exists",
                  linkedChangeIds: [501],
                  adminPreserved: false,
                },
                schoolName: "Mt Vernon School District",
                schoolUrl: "https://example.edu/bids",
                pagecrawlLink: "https://pagecrawl.io/p/22",
                parsedBody: {
                  id: "c-999",
                  changed_at: "2026-12-15T12:06:00Z",
                  markdown_difference: "++Notice to Proposers - RFP # MVCSD 26/27-04++",
                  page: { id: "999", name: "Mt Vernon School District", url: "https://example.edu/bids" },
                },
                receivedAt: new Date("2026-12-15T12:06:00Z"),
              },
            ]);
            return;
          }
          if (tableObj?.__name === "processingLog") {
            resolve([{ details: "Deduplicated against 1 existing RFP change(s)" }]);
            return;
          }
          if (tableObj?.__name === "rfpChanges") {
            resolve([
              {
                rfpTitle: "Notice to Proposers - RFP # MVCSD 26/27-04: Snack and Beverage Vending Machine Services",
                rfpId: "MVCSD 26/27-04",
              },
            ]);
            return;
          }
          resolve([]);
          return;
        }
        if (tableObj?.__name === "possibleDuplicates") {
          resolve([
            {
              id: 55,
              rfpIdA: 101,
              rfpIdB: 102,
              agencyId: 1,
              similarity: 0.94,
              reason: "Same school & matching RFP title",
              status: "pending",
              createdAt: new Date("2026-12-16T08:00:00Z"),
            },
          ]);
          return;
        }
        if (tableObj?.__name === "rfps") {
          resolve([
            {
              id: 101,
              schoolId: 12,
              connectionId: 1,
              sourceKey: "pagecrawl",
              agency: "Tuscaloosa City Schools",
              title: "Ledger Stadium Scoreboard RFP #2027-2",
              rfpNumber: "2027-2",
              dueDate: "01/06/2027",
              sourcePageUrl: "https://example.edu/bids",
              detailUrl: "",
              description: "Original RFP entry",
            },
            {
              id: 102,
              schoolId: 12,
              connectionId: 1,
              sourceKey: "pagecrawl",
              agency: "Tuscaloosa City Schools",
              title: "Stadium LED Scoreboard Bid #2027-2",
              rfpNumber: "2027-2",
              dueDate: "01/06/2027",
              sourcePageUrl: "https://example.edu/bids",
              detailUrl: "",
              description: "Duplicate entry caught by dedupe",
            },
          ]);
          return;
        }
        if (tableObj?.__name === "schools") {
          resolve([
            {
              id: 12,
              name: "Tuscaloosa City Schools",
              pageUrl: "https://example.edu/bids",
              pagecrawlLink: "https://pagecrawl.io/p/12",
            },
          ]);
          return;
        }
        if (tableObj?.__name === "rfpChanges") {
          resolve([
            {
              id: 801,
              rfpRowId: 102,
              reviewStatus: "new",
              detectedAt: new Date("2026-12-16T08:00:00Z"),
            },
          ]);
          return;
        }
        resolve([]);
      },
    };
    return chain;
  };

  return {
    getDb: () => ({ select: () => makeSelectChain() }),
    schema: {
      rfpChanges: {
        __name: "rfpChanges",
        id: "id",
        schoolId: "school_id",
        connectionId: "connection_id",
        rfpRowId: "rfp_row_id",
        changeType: "change_type",
        needsReview: "needs_review",
        dueDateParsed: "due_date_parsed",
        detectedAt: "detected_at",
        createdAt: "created_at",
        rfpId: "rfp_id",
        rfpTitle: "rfp_title",
        dueDate: "due_date",
        oldValue: "old_value",
        newValue: "new_value",
        summary: "summary",
        adminCorrected: "admin_corrected",
        rawDiff: "raw_diff",
        sourceKey: "source_key",
        agencyName: "agency_name",
        reviewStatus: "review_status",
      },
      schools: {
        __name: "schools",
        id: "id",
        name: "name",
        pageUrl: "page_url",
        pagecrawlLink: "pagecrawl_link",
        isTest: "is_test",
        connectionId: "connection_id",
      },
      rfps: {
        __name: "rfps",
        id: "id",
        schoolId: "school_id",
        connectionId: "connection_id",
      },
      possibleDuplicates: {
        __name: "possibleDuplicates",
        id: "id",
        status: "status",
        createdAt: "created_at",
      },
      checkLedger: {
        __name: "checkLedger",
        id: "id",
        schoolId: "school_id",
        webhookEventId: "webhook_event_id",
        sourcePath: "source_path",
        pageId: "page_id",
        checkId: "check_id",
        receivedAt: "received_at",
        updatedAt: "updated_at",
        outcome: "outcome",
        outcomeDetail: "outcome_detail",
        linkedChangeIds: "linked_change_ids",
        adminPreserved: "admin_preserved",
      },
      webhookEvents: { id: "id", parsedBody: "parsed_body", receivedAt: "received_at" },
      processingLog: { __name: "processingLog", webhookEventId: "webhook_event_id", details: "details" },
      webhookAttempts: {
        __name: "webhookAttempts",
        id: "id",
        attemptedAt: "attempted_at",
        route: "route",
        result: "result",
        httpStatus: "http_status",
        reason: "reason",
        connectionId: "connection_id",
      },
    },
  };
});

import { GET } from "@/app/api/filtered-reports/route";
import { describeMatchedChangeLocation } from "@/lib/pipeline/filterReason";
import { DEFAULT_VISIBLE_CHANGE_TYPES } from "@/config/classifier";

describe("Unified Filtered-Out Records API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTestMode = "list";
  });

  it("tags deduplicated checkLedger entries as duplicate with clear existing RFP reason", async () => {
    mockTestMode = "ledger_dup_detail";
    const req = new NextRequest("http://localhost:3000/api/filtered-reports?refKind=check_ledger&id=777");
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.detail.changeType).toBe("duplicate");
    expect(json.detail.tags).toEqual(["duplicate"]);
    expect(json.detail.filterReason).toContain(
      'Duplicate of "Notice to Proposers - RFP # MVCSD 26/27-04: Snack and Beverage Vending Machine Services" (MVCSD 26/27-04)'
    );
    expect(json.detail.summary).toContain("Duplicate of");
    expect(json.detail.summary).not.toContain("Saved 1 RFP");
    expect(json.detail.filterReason).not.toContain("Deduplicated against 1");
  });

  it("includes duplicate entries directly in the unified filtered list with what they duplicate with", async () => {
    const req = new NextRequest("http://localhost:3000/api/filtered-reports?window=all&category=duplicate");
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.summary.duplicateCount).toBe(1);
    expect(json.items).toHaveLength(1);
    expect(json.items[0]).toMatchObject({
      refKind: "possible_duplicate",
      category: "duplicate",
      rfpTitle: "Stadium LED Scoreboard Bid #2027-2",
      inspectChangeId: 801,
      duplicateOf: {
        pairId: 55,
        rfpTitle: "Ledger Stadium Scoreboard RFP #2027-2",
        rfpNumber: "2027-2",
        similarity: 0.94,
      },
    });
    expect(json.items[0].reason).toContain('Duplicate of "Ledger Stadium Scoreboard RFP #2027-2"');
  });

  it("classifies past-due needsReview records under Filtered-Out Records (Past Due) instead of Manual Review", () => {
    expect(
      describeMatchedChangeLocation(
        { changeType: "new_rfp", needsReview: true, dueDateParsed: "2024-09-12" },
        "2026-12-16",
        DEFAULT_VISIBLE_CHANGE_TYPES
      )
    ).toBe("Filtered-Out Records (Past Due)");

    expect(
      describeMatchedChangeLocation(
        { changeType: "new_rfp", needsReview: true, dueDateParsed: "2027-02-01" },
        "2026-12-16",
        DEFAULT_VISIBLE_CHANGE_TYPES
      )
    ).toBe("Manual Review");

    expect(
      describeMatchedChangeLocation(
        { changeType: "new_rfp", needsReview: false, dueDateParsed: "2027-02-01" },
        "2026-12-16",
        DEFAULT_VISIBLE_CHANGE_TYPES
      )
    ).toBe("New RFPs");
  });
});
