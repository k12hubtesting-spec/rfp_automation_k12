import { describe, it, expect, vi, beforeEach } from "vitest";
import { runSheetSync, SheetsApiAdapter } from "@/lib/sheets/sync";

const mockChange = {
  id: 1,
  changeKey: "ck_1",
  detectedAt: new Date("2026-12-09T09:00:00Z"),
  changeType: "new_rfp",
  rfpTitle: "Mechanical Improvements",
  rfpId: "270000000446",
  dueDate: "2027-01-15",
  oldValue: "",
  newValue: "New line",
  summary: "New RFP posted",
  confidence: 0.95,
  needsReview: false,
  reviewStatus: "new",
  notes: "",
  rawDiff: { added_lines: ["New line"] },
};

const mockSchool = {
  id: 10,
  name: "Kent ISD",
  pageUrl: "https://kentisd.org/rfps",
  pagecrawlLink: "https://pagecrawl.io/monitor/p1",
};

let queryCallCount = 0;

vi.mock("@/db", () => ({
  getDb: () => ({
    insert: () => ({
      values: () => ({
        returning: async () => [{ id: 99 }],
      }),
    }),
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          leftJoin: () => ({
            where: () => ({
              limit: async () => [],
            }),
          }),
        }),
        innerJoin: () => ({
          leftJoin: () => ({
            leftJoin: () => ({
              where: () => ({
                limit: async () => {
                  queryCallCount++;
                  // First select is rfpChanges, second is pageErrors
                  if (queryCallCount % 2 === 1) {
                    return [{ change: mockChange, school: mockSchool, ownerEmail: "admin@example.com" }];
                  }
                  return [];
                },
              }),
            }),
          }),
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => [],
      }),
    }),
  }),
  schema: {
    jobRuns: { id: "id" },
    rfpChanges: {
      id: "id",
      schoolId: "school_id",
      changeType: "change_type",
      needsReview: "needs_review",
      sheetSyncedAt: "sheet_synced_at",
      updatedAt: "updated_at",
    },
    schools: { id: "id", isTest: "is_test", contentState: "content_state" },
    pagecrawlConnections: { id: "id", ownerUserId: "owner_user_id" },
    users: { id: "id", email: "email" },
    pageErrors: {
      id: "id",
      schoolId: "school_id",
      resolvedAt: "resolved_at",
      sheetSyncedAt: "sheet_synced_at",
      lastSeen: "last_seen",
    },
  },
}));

describe("Google Sheet Sync", () => {
  beforeEach(() => {
    queryCallCount = 0;
  });

  it("skips gracefully when credentials are missing", async () => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    delete process.env.GOOGLE_SHEET_ID;
    const res = await runSheetSync();
    expect(res.skipped).toBe(true);
  });

  it("appends new rows and updates existing rows without duplicates", async () => {
    const appendRows = vi.fn().mockResolvedValue(undefined);
    const updateRows = vi.fn().mockResolvedValue(undefined);

    const adapter: SheetsApiAdapter = {
      ensureTabs: vi.fn().mockResolvedValue(undefined),
      getColumnValues: vi.fn().mockImplementation(async (range: string) => {
        if (range.endsWith("!A1:Z1")) return [["Change Key"]];
        // Simulate ck_1 already present on row 2
        if (range.includes("RFP Changes")) return [["Change Key"], ["ck_1"]];
        return [];
      }),
      appendRows,
      updateRows,
    };

    const res = await runSheetSync(adapter);
    expect(res.changesSynced).toBe(1);
    expect(updateRows).toHaveBeenCalledTimes(1);
    expect(updateRows.mock.calls[0][0][0].range).toBe("'RFP Changes'!A2");
    expect(appendRows).not.toHaveBeenCalled();
  });
});
