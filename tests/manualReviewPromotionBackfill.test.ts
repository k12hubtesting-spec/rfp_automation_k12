import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRecordLabelledExample = vi.fn(async (_args: unknown) => {});
const mockTriggerAssignmentForChangesDetailed = vi.fn(async () => ({
  assignedCount: 1,
  assignments: [{ rfpChangeId: 2244, assigneeName: "priyansh", tabName: "priyansh", status: "written" }],
  skippedReasons: [],
  sheetWritten: 1,
  sheetFailed: 0,
}));

let updatedSets: Array<Record<string, unknown>> = [];
let insertedCorrections: Array<Record<string, unknown>> = [];
let mockExistingRow: Record<string, unknown> = {};

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: 7, email: "priyansh.sprigstack@outlook.com", role: "member" as const },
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
}));

vi.mock("@/lib/dataset/labelledDataset", () => ({
  recordLabelledExample: (args: unknown) => mockRecordLabelledExample(args),
}));

vi.mock("@/lib/sheets/assignTrigger", () => ({
  triggerAssignmentForChangesDetailed: () => mockTriggerAssignmentForChangesDetailed(),
}));

vi.mock("@/lib/sheets/assign", () => ({
  withdrawAssignmentForChange: vi.fn(async () => {}),
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [mockExistingRow],
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updatedSets.push(values);
        return {
          where: () => ({
            returning: async () => [{ ...mockExistingRow, ...values }],
          }),
        };
      },
    }),
    insert: () => ({
      values: async (val: Record<string, unknown>) => {
        insertedCorrections.push(val);
        return [val];
      },
    }),
  }),
  schema: {
    rfpChanges: {
      id: "id",
      schoolId: "school_id",
      connectionId: "connection_id",
      agencyName: "agency_name",
      changeType: "change_type",
      dedupeSignature: "dedupe_signature",
      changeKey: "change_key",
      rawDiff: "raw_diff",
      rfpTitle: "rfp_title",
      rfpId: "rfp_id",
      dueDate: "due_date",
      summary: "summary",
      needsReview: "needs_review",
    },
    typeCorrections: { __name: "typeCorrections" },
  },
}));

import { PATCH } from "@/app/api/changes/[id]/route";

describe("Manual Review promotion backfill", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updatedSets = [];
    insertedCorrections = [];
    mockExistingRow = {
      id: 2244,
      schoolId: 9623,
      agencyName: "Columbia County School District",
      changeType: "other",
      dedupeSignature: "pc:conn:1:school:9623:type:other:ref:0:day:2026-12-17",
      changeKey: "key-2244",
      rawDiff: {
        added_lines: ["CCSD Floor Covering Services HC-01-19-27A rev 1"],
        removed_lines: ["Contract for services"],
        edited_lines: [],
      },
      rfpTitle: "",
      rfpId: "",
      dueDate: "",
      summary: "Needs manual review (Classifier failed after retry: Unterminated string in JSON)",
      needsReview: true,
    };
  });

  it("backfills rfpTitle from rawDiff when promoting an empty-title Manual Review row", async () => {
    const req = new NextRequest("http://localhost/api/changes/2244", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        changeType: "new_rfp",
        reviewStatus: "reviewed",
        needsReview: false,
      }),
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "2244" }) });
    expect(res.status).toBe(200);

    expect(updatedSets).toHaveLength(1);
    expect(updatedSets[0].changeType).toBe("new_rfp");
    expect(updatedSets[0].adminCorrected).toBe(true);
    expect(updatedSets[0].rfpTitle).toBe("CCSD Floor Covering Services HC-01-19-27A rev 1");

    expect(mockRecordLabelledExample).toHaveBeenCalledWith(
      expect.objectContaining({
        changeType: "new_rfp",
        rfpTitle: "CCSD Floor Covering Services HC-01-19-27A rev 1",
      })
    );
    expect(mockTriggerAssignmentForChangesDetailed).toHaveBeenCalledTimes(1);
  });
});
