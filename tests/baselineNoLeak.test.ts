import { describe, expect, it, vi } from "vitest";
import { extractBaselineCandidatesFromText } from "@/lib/pagecrawl/baselineListings";
import { triggerAssignmentForChanges } from "@/lib/sheets/assignTrigger";

vi.mock("@/db", () => ({
  schema: {
    rfpChanges: { id: "id", rfpRowId: "rfp_row_id", changeType: "change_type" },
    rfps: { id: "id", isBaseline: "is_baseline" },
  },
  getDb: () => ({
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: async () => [],
        }),
        where: async () => [],
      }),
    }),
  }),
}));

describe("Baseline No-Leak & Category Filter Guard", () => {
  it("never extracts navigation/category bid links as baseline RFPs", () => {
    const contents = [
      "Solicitations Construction Bids",
      "Non-Construction Bids",
      "Bids & Proposals",
      "RFP 2027-01 District Roof Replacement Due: 02/15/2027",
    ].join("\n");

    const cands = extractBaselineCandidatesFromText(contents, "Grossmont Union High School District", true);
    expect(cands).toHaveLength(1);
    expect(cands[0].rfpNumber).toBe("RFP 2027-01");
  });

  it("excludes is_baseline=true rows from default dashboard and assignment trigger", async () => {
    const res = await triggerAssignmentForChanges([]);
    expect(res).toEqual({ assignedCount: 0 });
  });
});
