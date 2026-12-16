import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRecordLabelledExample = vi.fn(async (_args: unknown) => {});
const mockWithdrawAssignment = vi.fn(async (_id: number, _reason: string) => {});

let mockBlockedActions: string[] = [];
let insertedCorrections: Array<Record<string, unknown>> = [];
let updatedSets: Array<Record<string, unknown>> = [];
let mockExistingRow: Record<string, unknown> = {};

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: 77, email: "member@example.com", role: "member" as const },
    effectiveRole: "member" as const,
    policy: {
      teamWideAccess: true,
      blockedPages: [],
      blockedApis: [],
      blockedFields: [],
      blockedActions: mockBlockedActions,
    },
  }),
  getAllowedConnectionIds: async () => null,
  connectionOrSharedScopeCondition: () => undefined,
}));

vi.mock("@/lib/dataset/labelledDataset", () => ({
  recordLabelledExample: (args: unknown) => mockRecordLabelledExample(args),
}));

vi.mock("@/lib/sheets/assign", () => ({
  withdrawAssignmentForChange: (id: number, reason: string) => mockWithdrawAssignment(id, reason),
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
      needsReview: "needs_review",
    },
    typeCorrections: { __name: "typeCorrections" },
  },
}));

import { PATCH } from "@/app/api/changes/[id]/route";

describe("Dismiss confirmed RFP from landing / detail page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBlockedActions = [];
    insertedCorrections = [];
    updatedSets = [];
    mockExistingRow = {
      id: 404,
      schoolId: 12,
      agencyName: "Oakridge School District",
      changeType: "new_rfp",
      dedupeSignature: "sig-404",
      changeKey: "key-404",
      rawDiff: { added: ["Sample line"], removed: [], updated: [] },
      rfpTitle: "Bus Transportation Services",
      rfpId: "RFP-2027-04",
      dueDate: "03/01/2027",
      needsReview: false,
    };
  });

  it("moves visible RFP to not_relevant, saves _undoSnapshot, records AI negative example, and withdraws assignment", async () => {
    const req = new NextRequest("http://localhost/api/changes/404", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        changeType: "not_relevant",
        needsReview: false,
        reviewStatus: "reviewed",
      }),
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "404" }) });
    expect(res.status).toBe(200);

    expect(updatedSets).toHaveLength(1);
    expect(updatedSets[0].changeType).toBe("not_relevant");
    expect(updatedSets[0].needsReview).toBe(false);
    expect(updatedSets[0].adminCorrected).toBe(true);
    expect((updatedSets[0].rawDiff as Record<string, unknown>)._undoSnapshot).toEqual({
      changeType: "new_rfp",
      needsReview: false,
    });

    expect(insertedCorrections).toHaveLength(1);
    expect(insertedCorrections[0]).toMatchObject({
      changeId: 404,
      oldType: "new_rfp",
      correctedType: "not_relevant",
    });

    expect(mockRecordLabelledExample).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "admin_correction",
        schoolName: "Oakridge School District",
        isRfpChange: false,
        changeType: "not_relevant",
        rfpTitle: "Bus Transportation Services",
      })
    );

    expect(mockWithdrawAssignment).toHaveBeenCalledWith(404, "Corrected to not_relevant");
  });

  it("checks dismiss policy instead of confirm policy when moving to not_relevant", async () => {
    mockBlockedActions = ["dismiss"];
    const req = new NextRequest("http://localhost/api/changes/404", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        changeType: "not_relevant",
        needsReview: false,
        reviewStatus: "reviewed",
      }),
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "404" }) });
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("dismiss");
  });
});
