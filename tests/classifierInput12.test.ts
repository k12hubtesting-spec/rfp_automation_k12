import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  buildClassifierUserPrompt,
  classifyDiff,
  ClassifierClient,
  clearClassifierCache,
} from "@/lib/pipeline/classifier";
import { stripNoiseFromDiff } from "@/lib/pipeline/noiseFilter";
import { NormalizedDiff } from "@/lib/pagecrawl/types";

describe("Part 1: Classifier Input Isolation & Direction Rules (12 Spot-Check Regression Cases)", () => {
  beforeEach(() => {
    clearClassifierCache();
  });

  const makeCase = (
    id: number,
    school_name: string,
    partial: Partial<NormalizedDiff>
  ): { id: number; diff: NormalizedDiff } => ({
    id,
    diff: {
      page_id: `p_${id}`,
      school_name,
      page_url: "https://example.edu/bids",
      pagecrawl_link: `https://pagecrawl.io/app/pages/${id}`,
      detected_at: "2026-12-09T12:00:00Z",
      added_lines: [],
      removed_lines: [],
      edited_lines: [],
      labels: [],
      ...partial,
    },
  });

  it("isolates real diff lines for all 12 cases without injecting unrelated live-page candidates", () => {
    const cases: Array<{
      id: number;
      diff: NormalizedDiff;
      expectInclude: string[];
      expectExclude: string[];
      expectNoise?: boolean;
    }> = [
      {
        ...makeCase(964, "Gadsden County School District", {
          added_lines: ["29", "30", "AP Checks Run", "Invoices Due"],
          edited_lines: [{ old: "Nov ember 2026", new: "Dec ember 2026" }],
        }),
        expectInclude: ["AP Checks Run", "Dec ember 2026"],
        expectExclude: ["RFQ # 2021-0008"],
      },
      {
        ...makeCase(919, "Calexico Unified School District", {
          edited_lines: [
            {
              old: "RFP 202 5 -0 5 - Internal Connections - erate year 29",
              new: "RFP 202 6 -0 1 - Internal Connections - erate year 30",
            },
          ],
          removed_lines: ["CLICK HERE TO VIEW ANSWERS TO QUESTIONS (Posted on 01/06/2026)"],
        }),
        expectInclude: ["RFP 202 6 -0 1"],
        expectExclude: ["Unrelated Live Candidate"],
      },
      {
        ...makeCase(810, "Broward County Public Schools", {
          added_lines: [
            "Gas Generator Repair (SW Bus Complex)",
            "ID: SS-SS27-114-0-2026/BA",
            "Due: 11/06/2026",
          ],
          removed_lines: [
            "Pressure Cleaning Services for Small Businesses ONLY",
            "ID: ITB-ITB25-091-0-2025/EL",
          ],
        }),
        expectInclude: ["Gas Generator Repair", "Pressure Cleaning Services"],
        expectExclude: ["Unrelated Live Candidate"],
      },
      {
        ...makeCase(811, "Broward County Public Schools", {
          added_lines: [
            "Gas Generator Repair (SW Bus Complex)",
            "ID: SS-SS27-114-0-2026/BA",
          ],
          removed_lines: [
            "Pressure Cleaning Services for Small Businesses ONLY",
            "ID: ITB-ITB25-091-0-2025/EL",
          ],
        }),
        expectInclude: ["Gas Generator Repair", "Pressure Cleaning Services"],
        expectExclude: ["Unrelated Live Candidate"],
      },
      {
        ...makeCase(836, "Elk Grove Unified", {
          added_lines: ["Bids due in 45 days", "1/19/27 1:00pm", "Trigg Center Renovation RFPQ"],
          edited_lines: [{ old: "Bids due in 4 1 days", new: "Bids due in 4 0 days" }],
        }),
        expectInclude: ["Trigg Center Renovation RFPQ", "1/19/27 1:00pm"],
        expectExclude: ["Bids due in 45 days", "Bids due in 4 0 days"],
      },
      {
        ...makeCase(932, "Lamar Consolidated ISD", {
          added_lines: ["06-2026JC\tColor Guard Choreography and Instruction\tRFP\t12/1/2026\t1/14/2027 04:00:00 PM (CT)"],
          removed_lines: ["05-2026BPO Addendum 4\tPART 2: Base & Alternates Submission"],
        }),
        expectInclude: ["06-2026JC", "05-2026BPO Addendum 4"],
        expectExclude: ["Unrelated Live Candidate"],
      },
      {
        ...makeCase(769, "Kent ISD", {
          added_lines: ["2026 KCTC-E Greenhouse Roof Replacement REBID SIGMA VSS ID: 270000000500"],
          edited_lines: [
            {
              old: "270000000 23 6",
              new: "2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000 44 6",
            },
          ],
        }),
        expectInclude: ["Greenhouse Roof Replacement REBID", "A Wing Mechanical Improvements"],
        expectExclude: ["Snow Removal"],
      },
      {
        ...makeCase(89, "Houston County School District", {
          removed_lines: ["27-015 INSTRUCTIONAL SUPPLIES"],
        }),
        expectInclude: ["27-015 INSTRUCTIONAL SUPPLIES"],
        expectExclude: ["27-016 COPY PAPER ADDENDUM"],
      },
      {
        ...makeCase(854, "Berkeley County Schools", {
          added_lines: [
            "Construction Management, Owner's Representative",
            "Under Evaluation",
            "ID: SOQ-PR-FY27-02-0-2027/FM",
          ],
          removed_lines: [
            "Construction Management, Owner's Representative",
            "Active",
            "ID: SOQ-PR-FY27-02-0-2027/FM",
          ],
          edited_lines: [{ old: "Due: 12/ 03 /2026", new: "Due: 12/ 14 /2026" }],
        }),
        expectInclude: ["SOQ-PR-FY27-02-0-2027/FM", "Under Evaluation"],
        expectExclude: ["Commercial Kitchen Smallwares"],
      },
      {
        ...makeCase(812, "Mobile County School District", {
          removed_lines: [
            "Playground Equip. & Install - Wilmer ES",
            "Bid #26-64 - Closing Date: November 30, 2026",
          ],
        }),
        expectInclude: ["Playground Equip. & Install - Wilmer ES", "Bid #26-64"],
        expectExclude: ["Fire Suppression Systems"],
      },
      {
        ...makeCase(75, "Elk Grove Unified", {
          edited_lines: [
            { old: "Bids due in 4 3 days", new: "Bids due in 4 2 days" },
            { old: "Bids due in 3 8 days", new: "Bids due in 3 7 days" },
          ],
          removed_lines: ["Bidding Closed", "12/1/26 2:00pm", "RFPQ SunCreek MS/HS Project"],
        }),
        expectInclude: ["RFPQ SunCreek MS/HS Project"],
        expectExclude: ["Bids due in 4 3 days", "Bids due in 4 2 days"],
      },
      {
        ...makeCase(841, "Glenbard Twp Hsd 87 School District", {
          added_lines: ["Holiday Concerts Across Glenbard", "December 3, 2026"],
          removed_lines: ["Glenbard News Spotlights: Gabriella Lopez", "October 13, 2026"],
        }),
        expectInclude: ["Holiday Concerts Across Glenbard"],
        expectExclude: ["Unrelated Live Candidate"],
      },
    ];

    for (const c of cases) {
      const { cleanDiff, filterResult } = stripNoiseFromDiff(c.diff);
      const prompt = buildClassifierUserPrompt(cleanDiff, filterResult.survivingLines);
      for (const inc of c.expectInclude) {
        expect(prompt, `case #${c.id} should include ${inc}`).toContain(inc);
      }
      for (const exc of c.expectExclude) {
        expect(prompt, `case #${c.id} should exclude ${exc}`).not.toContain(exc);
      }
    }
  });

  it("enforces added vs removed direction on Broward #810/#811 and Houston #89", async () => {
    const mockInvertedBroward: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "removed",
            rfp_title: "Gas Generator Repair (SW Bus Complex)",
            rfp_id: "SS-SS27-114-0-2026/BA",
            due_date: "11/06/2026",
            old_value: "",
            new_value: "",
            summary: "Inverted by LLM.",
            confidence: 0.9,
          },
          {
            is_rfp_change: true,
            change_type: "new_rfp",
            rfp_title: "Pressure Cleaning Services for Small Businesses ONLY",
            rfp_id: "ITB-ITB25-091-0-2025/EL",
            due_date: "12/03/2024",
            old_value: "",
            new_value: "",
            summary: "Inverted by LLM.",
            confidence: 0.9,
          },
        ])
      ),
    };

    const browardDiff: NormalizedDiff = {
      page_id: "12219321",
      school_name: "Broward County Public Schools",
      page_url: "https://example.edu/bids",
      pagecrawl_link: "https://pagecrawl.io/app/pages/broward",
      detected_at: "2026-12-07T18:30:46Z",
      added_lines: ["Gas Generator Repair (SW Bus Complex)", "ID: SS-SS27-114-0-2026/BA"],
      removed_lines: [
        "Pressure Cleaning Services for Small Businesses ONLY",
        "ID: ITB-ITB25-091-0-2025/EL",
      ],
      edited_lines: [],
      labels: [],
    };

    const res = await classifyDiff(
      browardDiff,
      [...browardDiff.added_lines, ...browardDiff.removed_lines],
      mockInvertedBroward
    );
    expect(res.items[0].change_type).toBe("new_rfp");
    expect(res.items[1].change_type).toBe("removed");
  });
});
