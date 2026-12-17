import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildClassifierUserPrompt,
  classifyDiff,
  ClassifierClient,
  ClassifierRateLimitError,
  clearClassifierCache,
  coalesceClassifiedItems,
  enrichStatusOnlyItemFromContext,
  expandMultiListingBlocks,
  GEMINI_CIRCUIT_BREAKER,
  getNextPacificMidnightReset,
  getQuotaBucketKey,
  groundClassifierItem,
  hasRfpSignals,
  selectDynamicFewShotExamples,
  stripUnchangedReorderedBlocks,
  recordGemini503,
  recordGeminiSuccess,
  resetCircuitBreaker,
} from "@/lib/pipeline/classifier";
import { groupDiffLinesIntoBlocks } from "@/lib/pagecrawl/parsePayload";
import { NormalizedDiff } from "@/lib/pagecrawl/types";

const sampleDiff: NormalizedDiff = {
  page_id: "p1",
  school_name: "Kent ISD",
  page_url: "https://kentisd.org/rfps",
  pagecrawl_link: "https://pagecrawl.io/app/pages/kent-isd",
  detected_at: "2026-12-09T09:00:00Z",
  added_lines: ["2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446"],
  removed_lines: [],
  edited_lines: [],
  labels: [],
};

describe("LLM Classifier (Gemini default + Anthropic optional)", () => {
  const originalProvider = process.env.CLASSIFIER_PROVIDER;
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalAnthropicKey = process.env.ANTHROPIC_API_KEY;
  const originalFetch = global.fetch;

  beforeEach(() => {
    clearClassifierCache();
    delete process.env.CLASSIFIER_PROVIDER;
    process.env.GEMINI_API_KEY = "test-gemini-key";
    delete process.env.ANTHROPIC_API_KEY;
  });

  afterEach(() => {
    process.env.CLASSIFIER_PROVIDER = originalProvider;
    process.env.GEMINI_API_KEY = originalGeminiKey;
    process.env.ANTHROPIC_API_KEY = originalAnthropicKey;
    global.fetch = originalFetch;
  });

  it("classifies a new RFP via mocked Gemini REST API", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify([
                      {
                        is_rfp_change: true,
                        change_type: "new_rfp",
                        rfp_title: "2026 KCTC-E A Wing Mechanical Improvements",
                        rfp_id: "270000000446",
                        due_date: "",
                        old_value: "",
                        new_value:
                          "2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446",
                        summary: "Kent ISD posted a new RFP for A Wing Mechanical Improvements.",
                        confidence: 0.95,
                      },
                    ]),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as typeof fetch;

    const res = await classifyDiff(sampleDiff, sampleDiff.added_lines);
    expect(res.fallbackReason).toBeUndefined();
    expect(res.items[0].change_type).toBe("new_rfp");
    expect(res.items[0].rfp_id).toBe("270000000446");

    // Second call with identical diff hits cache and avoids duplicate API call
    const res2 = await classifyDiff(sampleDiff, sampleDiff.added_lines);
    expect(res2.cached).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("throws ClassifierRateLimitError on Gemini HTTP 429 with Retry-After > 20s so pg-boss retries", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 429, message: "Rate limit" } }), {
        status: 429,
        headers: { "Retry-After": "45" },
      })
    ) as typeof fetch;

    await expect(classifyDiff(sampleDiff, sampleDiff.added_lines)).rejects.toThrow(
      ClassifierRateLimitError
    );
  });

  it("classifies due date change, closed/awarded, addendum, and pure noise", async () => {
    const cases = [
      { type: "due_date_changed", relevant: true },
      { type: "closed_or_awarded", relevant: true },
      { type: "addendum", relevant: true },
      { type: "not_relevant", relevant: false },
    ] as const;

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const mockClient: ClassifierClient = {
        createMessage: vi.fn().mockResolvedValue(
          JSON.stringify([
            {
              is_rfp_change: c.relevant,
              change_type: c.type,
              rfp_title: c.relevant ? "Bus Fleet Bid" : "",
              rfp_id: "",
              due_date: "2027-02-01",
              old_value: "2027-01-15",
              new_value: "2027-02-01",
              summary: `Classified as ${c.type}.`,
              confidence: 0.88,
            },
          ])
        ),
      };
      const testDiff =
        c.type === "due_date_changed"
          ? {
              ...sampleDiff,
              added_lines: [],
              edited_lines: [{ old: "Due: 2027-01-15", new: "Due: 2027-02-01" }],
            }
          : c.type === "closed_or_awarded"
            ? {
                ...sampleDiff,
                added_lines: ["Bus Fleet Bid — Contract Awarded to ABC Transit"],
              }
            : c.type === "addendum"
              ? {
                  ...sampleDiff,
                  added_lines: ["Bus Fleet Bid — Addendum #1 Posted"],
                }
              : sampleDiff;
      const res = await classifyDiff(testDiff, [`test line ${i}`], mockClient);
      expect(res.items[0].change_type).toBe(c.type);
      expect(res.items[0].is_rfp_change).toBe(c.relevant);
    }
  });

  it("retries once on invalid JSON and falls back to needs_review on second failure", async () => {
    const createMessage = vi.fn().mockResolvedValue("not valid json");
    const res = await classifyDiff(sampleDiff, sampleDiff.added_lines, { createMessage });

    expect(createMessage).toHaveBeenCalledTimes(2);
    expect(res.fallbackReason).toContain("Classifier failed after retry");
    expect(res.items[0].confidence).toBe(0);
    expect(res.items[0].is_rfp_change).toBe(true);
  });

  it("triggers RFP safety net when model returns not_relevant on a diff with RFP signals", async () => {
    const mockClient: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: false,
            change_type: "not_relevant",
            rfp_title: "",
            rfp_id: "",
            due_date: "",
            old_value: "",
            new_value: "",
            summary: "Routine update",
            confidence: 0.95,
          },
        ])
      ),
    };

    const res = await classifyDiff(sampleDiff, sampleDiff.added_lines, mockClient);
    expect(res.safetyNetTriggered).toBe(true);
    expect(res.items[0].is_rfp_change).toBe(true);
    expect(res.items[0].confidence).toBeLessThan(0.7);
  });

  it("groups Lakewood 4 added lines into one block and forces new_rfp when no old date exists", async () => {
    const added = [
      "RFP/EUS 07-2627 Medical Benefits (Fully Insured Medical Plan)",
      "(opens in new window)",
      "January 8, 2027",
      "10:00 a.m.",
    ];
    expect(groupDiffLinesIntoBlocks(added)).toEqual([
      "RFP/EUS 07-2627 Medical Benefits (Fully Insured Medical Plan) | January 8, 2027 | 10:00 a.m.",
    ]);

    const mockDueDateMislabel: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "due_date_changed",
            rfp_title: "Medical Benefits (Fully Insured Medical Plan)",
            rfp_id: "RFP/EUS 07-2627",
            due_date: "January 8, 2027 10:00 a.m.",
            old_value: "",
            new_value: "January 8, 2027 10:00 a.m.",
            summary: "Lakewood added Medical Benefits RFP.",
            confidence: 0.95,
          },
        ])
      ),
    };

    const res = await classifyDiff(
      {
        ...sampleDiff,
        school_name: "Lakewood Township School District",
        added_lines: added,
      },
      added,
      mockDueDateMislabel
    );
    expect(res.items[0].change_type).toBe("new_rfp");
    expect(res.items[0].rfp_id).toBe("RFP/EUS 07-2627");
  });

  it("supports multi-change diffs (Kent ISD two-change case: new_rfp + title_or_id_changed)", async () => {
    const mockMulti: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "new_rfp",
            rfp_title: "2026 KCTC-E A Wing Mechanical Improvements",
            rfp_id: "270000000446",
            due_date: "",
            old_value: "",
            new_value: "2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446",
            summary: "New mechanical improvements RFP posted.",
            confidence: 0.96,
          },
          {
            is_rfp_change: true,
            change_type: "title_or_id_changed",
            rfp_title: "2026 KCTC-E Greenhouse Roof Replacement REBID",
            rfp_id: "270000000500",
            due_date: "",
            old_value: "270000000410",
            new_value: "270000000500",
            summary: "Updated SIGMA VSS ID for Greenhouse Roof Replacement REBID.",
            confidence: 0.94,
          },
        ])
      ),
    };

    const res = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: ["2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446"],
        edited_lines: [
          {
            old: "2026 KCTC-E Greenhouse Roof Replacement REBID SIGMA VSS ID: 270000000410",
            new: "2026 KCTC-E Greenhouse Roof Replacement REBID SIGMA VSS ID: 270000000500",
          },
        ],
      },
      ["2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446"],
      mockMulti
    );
    expect(res.items).toHaveLength(2);
    expect(res.items[0].change_type).toBe("new_rfp");
    expect(res.items[1].change_type).toBe("title_or_id_changed");
  });

  it("degrades gracefully when GEMINI_API_KEY is missing (default provider)", async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await classifyDiff(sampleDiff, sampleDiff.added_lines);
    expect(res.fallbackReason).toBe("GEMINI_API_KEY missing");
    expect(res.items[0].confidence).toBe(0);
  });

  it("degrades gracefully when ANTHROPIC_API_KEY is missing and provider=anthropic", async () => {
    process.env.CLASSIFIER_PROVIDER = "anthropic";
    delete process.env.ANTHROPIC_API_KEY;
    const res = await classifyDiff(sampleDiff, sampleDiff.added_lines);
    expect(res.fallbackReason).toBe("ANTHROPIC_API_KEY missing");
    expect(res.items[0].confidence).toBe(0);
  });

  it("refines hasRfpSignals to catch real RFPs without triggering on boilerplate", () => {
    // Real RFPs: Lakewood, Kent ISD, Henry County, Elk Grove, Lakeside, Henderson
    expect(hasRfpSignals("RFP/EUS 07-2627 Medical Benefits\nJanuary 8, 2027")).toBe(true);
    expect(hasRfpSignals("2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446")).toBe(true);
    expect(hasRfpSignals("IFB-2027-180000-1027 Union Grove Middle")).toBe(true);
    expect(hasRfpSignals("1/19/27 1:00pm | Trigg Center Renovation RFPQ | ELK GROVE UNIFIED")).toBe(true);
    expect(hasRfpSignals("Child Nutrition RFP # 2024-06F Frozen Commodities")).toBe(true);
    expect(hasRfpSignals("Opening 2027-ITN-0007-SC 12/08/2026 at 8:18am EST.")).toBe(true);
    expect(hasRfpSignals("Notice of Intent to Award CSP 2027-04 due 01/15/2027")).toBe(true);
    expect(hasRfpSignals("RFQu #26-09 Engineering Services")).toBe(true);

    // Boilerplate false positives:
    expect(hasRfpSignals("Upload your proposal")).toBe(false);
    expect(hasRfpSignals("About 1 results | RFP | No Results")).toBe(false);
    expect(hasRfpSignals("About Crowder College Bids and RFP's")).toBe(false);
    expect(hasRfpSignals("ATTENTION ALL BIDDERS - ALL BID ADDENDA WILL BE POSTED")).toBe(false);
    expect(hasRfpSignals("No active RFPs at this time. View all bids.")).toBe(false);
  });

  it("never allows due_date_changed without an actual old->new absolute date change", async () => {
    const mockCountdownConfusion: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "due_date_changed",
            rfp_title: "Trigg Center Renovation RFPQ",
            rfp_id: "",
            due_date: "1/19/27 1:00pm",
            old_value: "41 days",
            new_value: "40 days",
            summary: "Countdown changed.",
            confidence: 0.9,
          },
        ])
      ),
    };

    const added = ["1/19/27 1:00pm", "Trigg Center Renovation RFPQ"];
    const res = await classifyDiff(
      { ...sampleDiff, school_name: "Elk Grove Unified", added_lines: added },
      added,
      mockCountdownConfusion
    );
    expect(res.items[0].change_type).toBe("new_rfp");
  });

  it("rethrows ClassifierRateLimitError instead of falling back to needs_review", async () => {
    const mock503Client: ClassifierClient = {
      createMessage: vi.fn().mockRejectedValue(new ClassifierRateLimitError("Gemini HTTP 503", 60)),
    };

    await expect(
      classifyDiff(sampleDiff, sampleDiff.added_lines, mock503Client)
    ).rejects.toThrow(ClassifierRateLimitError);
  });

  it("trips circuit breaker after 5 consecutive 503s and resets on success", () => {
    resetCircuitBreaker();
    for (let i = 0; i < 4; i++) {
      expect(recordGemini503(1000 + i).tripped).toBe(false);
    }
    const fifth = recordGemini503(2000);
    expect(fifth.tripped).toBe(true);
    expect(fifth.openUntilMs).toBe(2000 + GEMINI_CIRCUIT_BREAKER.cooldownMs);

    recordGeminiSuccess();
    expect(GEMINI_CIRCUIT_BREAKER.consecutive503s).toBe(0);
    expect(GEMINI_CIRCUIT_BREAKER.openUntilMs).toBe(0);
  });

  it("keys quota bucket by model and SHA-256 fingerprint without exposing the raw key", () => {
    process.env.GEMINI_API_KEY = "super-secret-gemini-key-example";
    const bucket = getQuotaBucketKey("gemini-3.1-flash-lite");
    expect(bucket).toMatch(/^gemini-3\.1-flash-lite:[a-f0-9]{12}$/);
    expect(bucket).not.toContain("super-secret");
  });

  it("forces edited_lines-only diffs to title_or_id_changed instead of new_rfp or removed", async () => {
    const mockEditMislabel: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "removed",
            rfp_title: "Montebello High School Gymnasium Floor",
            rfp_id: "",
            due_date: "",
            old_value: "Montebello High School Gymnasium Floor",
            new_value: "Bell Gardens High School Turf Replacement",
            summary: "Edited listing.",
            confidence: 0.9,
          },
        ])
      ),
    };
    const editDiff: NormalizedDiff = {
      ...sampleDiff,
      added_lines: [],
      removed_lines: [],
      edited_lines: [
        {
          old: "Montebello High School Gymnasium Floor",
          new: "Bell Gardens High School Turf Replacement",
        },
      ],
    };
    const res = await classifyDiff(editDiff, ["Montebello High School Gymnasium Floor"], mockEditMislabel);
    expect(res.items[0].change_type).toBe("title_or_id_changed");
  });

  it("classifies edited_lines-only date edit as due_date_changed and status edit as status_changed", async () => {
    const mockDateMislabel: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "new_rfp",
            rfp_title: "HVAC Replacement",
            rfp_id: "RFP-2027-01",
            due_date: "02/15/2027",
            old_value: "01/15/2027",
            new_value: "02/15/2027",
            summary: "Due date updated.",
            confidence: 0.9,
          },
        ])
      ),
    };
    const dateEditDiff: NormalizedDiff = {
      ...sampleDiff,
      added_lines: [],
      removed_lines: [],
      edited_lines: [{ old: "Due: 01/15/2027", new: "Due: 02/15/2027" }],
    };
    const resDate = await classifyDiff(dateEditDiff, ["Due: 01/15/2027 -> Due: 02/15/2027"], mockDateMislabel);
    expect(resDate.items[0].change_type).toBe("due_date_changed");

    const mockStatusMislabel: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "removed",
            rfp_title: "HVAC Replacement",
            rfp_id: "RFP-2027-01",
            due_date: "",
            old_value: "Open",
            new_value: "Closed",
            summary: "Status updated.",
            confidence: 0.9,
          },
        ])
      ),
    };
    const statusEditDiff: NormalizedDiff = {
      ...sampleDiff,
      added_lines: [],
      removed_lines: [],
      edited_lines: [{ old: "RFP-2027-01 Open", new: "RFP-2027-01 Closed" }],
    };
    const resStatus = await classifyDiff(statusEditDiff, ["RFP-2027-01 Open -> Closed"], mockStatusMislabel);
    expect(resStatus.items[0].change_type).toBe("status_changed");
  });

  it("overrides conflicting LLM types with structural diff type (#1110, #880, #831, #86, Montebello edit)", async () => {
    const makeMock = (wrongType: string, rfpTitle: string, rfpId: string): ClassifierClient => ({
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: wrongType,
            rfp_title: rfpTitle,
            rfp_id: rfpId,
            due_date: "",
            old_value: "",
            new_value: "",
            summary: "Mocked wrong type.",
            confidence: 0.9,
          },
        ])
      ),
    });

    // 1. #1110 Henry County: removed-only listing labeled title_or_id_changed -> removed
    const res1110 = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: [],
        removed_lines: ["2027-180000-1027- Addition to Union Grove Middle", "IFB-2027-180000-1027"],
      },
      ["IFB-2027-180000-1027"],
      makeMock("title_or_id_changed", "Henry County Schools addition to Union Grove Middle", "IFB-2027-180000-1027")
    );
    expect(res1110.items[0].change_type).toBe("removed");

    // 2. #880 Montebello: added-only listing labeled title_or_id_changed -> new_rfp
    const res880 = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: ["Bid No. 08(2026-2027) Phosphate Chemical Hazmat Cleanup"],
        removed_lines: [],
      },
      ["Bid No. 08(2026-2027) Phosphate Chemical Hazmat Cleanup"],
      makeMock("title_or_id_changed", "Phosphate Chemical Hazmat Cleanup", "Bid No. 08(2026-2027)")
    );
    expect(res880.items[0].change_type).toBe("new_rfp");

    // 3. #831 Loudoun County: added-only listing labeled other -> new_rfp
    const res831 = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: ["Loudoun County HS FACS/Culinary Renovations", "Active", "ID: IFB-26-550"],
        removed_lines: [],
      },
      ["Loudoun County HS FACS/Culinary Renovations", "ID: IFB-26-550"],
      makeMock("other", "Loudoun County HS FACS/Culinary Renovations", "IFB-26-550")
    );
    expect(res831.items[0].change_type).toBe("new_rfp");

    // 4. #86 Henry County: Addendum No.4 in added lines -> addendum
    const res86 = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: ["IFB-2027-180000-1027- addendums", "Addendum No.4"],
        removed_lines: [],
      },
      ["IFB-2027-180000-1027- addendums", "Addendum No.4"],
      makeMock("new_rfp", "Union Grove Middle", "IFB-2027-180000-1027")
    );
    expect(res86.items[0].change_type).toBe("addendum");

    // 5. Montebello edit: edited_lines-only labeled new_rfp -> title_or_id_changed
    const resEdit = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: [],
        removed_lines: [],
        edited_lines: [{ old: "Montebello High School Gymnasium Floor", new: "Bell Gardens High School Turf Replacement" }],
      },
      ["Montebello High School Gymnasium Floor -> Bell Gardens High School Turf Replacement"],
      makeMock("new_rfp", "Bell Gardens High School Turf Replacement", "")
    );
    expect(resEdit.items[0].change_type).toBe("title_or_id_changed");
  });

  it("does not treat plural section label '- addendums' (#1110) as addendum, and keeps due_date_changed on same-listing date edit", async () => {
    const makeMock = (change_type: "addendum" | "new_rfp", rfp_title: string, rfp_id: string): ClassifierClient => ({
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type,
            rfp_title,
            rfp_id,
            due_date: "",
            old_value: "",
            new_value: "",
            summary: "mock",
            confidence: 0.9,
          },
        ])
      ),
    });

    // #1110 Henry County: "IFB-2027-180000-1027- addendums" is a section header, not an addendum posting
    const res1110 = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: [
          "Operational Services",
          "IFB-2027-180000-1027- addendums",
          "2027-180000-1027-Henry County Schools addition to Union Grove Middle",
        ],
        removed_lines: [
          "Operations",
          "IFB-2027-180000-1027",
          "2027-180000-1027- Addition to Union Grove Middle",
        ],
      },
      ["IFB-2027-180000-1027- addendums", "2027-180000-1027-Henry County Schools addition to Union Grove Middle"],
      makeMock("addendum", "Henry County Schools addition to Union Grove Middle", "IFB-2027-180000-1027")
    );
    expect(res1110.items[0].change_type).toBe("title_or_id_changed");

    // Same listing appearing in both removed and added lines with changed absolute date -> due_date_changed
    const resDateEdit = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: ["RFP 2027-05 HVAC Replacement Due 01/07/2027"],
        removed_lines: ["RFP 2027-05 HVAC Replacement Due 12/17/2026"],
      },
      ["RFP 2027-05 HVAC Replacement Due 01/07/2027"],
      makeMock("new_rfp", "HVAC Replacement", "RFP 2027-05")
    );
    expect(resDateEdit.items[0].change_type).toBe("due_date_changed");
  });

  it("computes next Gemini daily quota reset at midnight Pacific Time (+5m buffer)", () => {
    // Winter (PST = UTC-8): 2026-12-10 -> 2026-12-11 08:05 UTC (13:35 IST)
    const pstReset = getNextPacificMidnightReset(new Date("2026-12-10T12:00:00.000Z"));
    expect(pstReset.toISOString()).toBe("2026-12-11T08:05:00.000Z");

    // Summer (PDT = UTC-7): 2026-07-10 -> 2026-07-11 07:05 UTC
    const pdtReset = getNextPacificMidnightReset(new Date("2026-07-10T12:00:00.000Z"));
    expect(pdtReset.toISOString()).toBe("2026-07-11T07:05:00.000Z");
  });

  it("grounds titles in changed lines and rejects junk/hallucinated titles (#1101, #898, #95)", async () => {
    // #1101 Fredericksburg: grounded title & ID preserved
    const grounded1101 = groundClassifierItem(
      {
        is_rfp_change: true,
        change_type: "removed",
        rfp_title: "Copier Lease Services",
        rfp_id: "2026-CP-01",
        due_date: "",
        old_value: "RFP 2026-CP-01 Copier Lease Services",
        new_value: "",
        summary: "Removed copier lease RFP",
        confidence: 0.95,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
      {
        ...sampleDiff,
        added_lines: ["No post to display."],
        removed_lines: ["RFP 2026-CP-01 Copier Lease Services"],
      }
    );
    expect(grounded1101.rfp_title).toBe("Copier Lease Services");
    expect(grounded1101.rfp_id).toBe("2026-CP-01");
    expect(grounded1101.confidence).toBe(0.95);

    // #898 Francis Howell: grounded title preserved; ungrounded hallucinated title rebuilt from diff
    const grounded898 = groundClassifierItem(
      {
        is_rfp_change: true,
        change_type: "new_rfp",
        rfp_title: "Hallucinated Unrelated Roof Project",
        rfp_id: "FAKE-999",
        due_date: "Jan. 4, 2027",
        old_value: "",
        new_value: "",
        summary: "Added math curriculum RFP",
        confidence: 0.95,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
      {
        ...sampleDiff,
        added_lines: ["FHSD Middle School Math Curriculum", "Open: Dec. 1, 2026", "Close: Jan. 4, 2027"],
        removed_lines: ["No bids or RFPs are currently open."],
      }
    );
    expect(grounded898.rfp_id).toBe("");
    expect(grounded898.rfp_title).toContain("FHSD Middle School Math Curriculum");

    // #95 Fau Lab Sch: junk title "Opening at EST." rejected and flagged needs_review (confidence <= 0.45)
    const grounded95 = groundClassifierItem(
      {
        is_rfp_change: true,
        change_type: "new_rfp",
        rfp_title: "Opening at EST.",
        rfp_id: "2027-ITN-0007-SC",
        due_date: "12/08/2026",
        old_value: "",
        new_value: "Opening 2027-ITN-0007-SC 12/08/2026 at 8:18am EST.",
        summary: "New ITN",
        confidence: 0.9,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
      {
        ...sampleDiff,
        added_lines: ["Opening\t2027-ITN-0007-SC\t12/08/2026 at 8:18am EST."],
        removed_lines: [],
      }
    );
    expect(grounded95.rfp_title).toBe("");
    expect(grounded95.rfp_id).toBe("2027-ITN-0007-SC");
    expect(grounded95.confidence).toBeLessThanOrEqual(0.45);
  });

  it("strips unchanged reordered blocks (#1007, #891) without stripping changed due-date blocks (#887) and rejects non-RFP content (#802, #1060)", async () => {
    const stripped1007 = stripUnchangedReorderedBlocks({
      ...sampleDiff,
      added_lines: [
        "Awarded Solicitations",
        "(In reverse chronological order of solicitation posting date.)",
        "NOTICE OF APPROV RFA 2027-02 GC PREQUALIFICATION FOR CTE ADDITION AND SECONDARY IMPROVEMENTS PROJECT POSTED 09/22/2026",
      ],
      removed_lines: [
        "Awarded Solicitations",
        "(In reverse chronological order of solicitation posting date.)",
      ],
    });
    expect(stripped1007.removed_lines).toEqual([]);
    expect(stripped1007.added_lines).toEqual([
      "NOTICE OF APPROV RFA 2027-02 GC PREQUALIFICATION FOR CTE ADDITION AND SECONDARY IMPROVEMENTS PROJECT POSTED 09/22/2026",
    ]);

    // #887 Miami-Dade: block with changed Due date must NOT be stripped
    const stripped887 = stripUnchangedReorderedBlocks({
      ...sampleDiff,
      added_lines: [
        "Vacant Lot Maintenance - Mowing and Fence Line Clearing",
        "Active",
        "ID: ITB-ITB-26-004-JS-0-2026/JS",
        "Due: 12/17/2026",
      ],
      removed_lines: [
        "Vacant Lot Maintenance - Mowing and Fence Line Clearing",
        "Active",
        "ID: ITB-ITB-26-004-JS-0-2026/JS",
        "Due: 12/03/2026",
      ],
    });
    expect(stripped887.added_lines.join(" ")).toContain("ITB-ITB-26-004-JS-0-2026/JS");
    expect(stripped887.added_lines.join(" ")).toContain("12/17/2026");
    expect(stripped887.removed_lines.join(" ")).toContain("ITB-ITB-26-004-JS-0-2026/JS");
    expect(stripped887.removed_lines.join(" ")).toContain("12/03/2026");

    // #1060 Fremont Union: Developer Fee Annual Report -> not_relevant
    const mockReport: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "new_rfp",
            rfp_title: "2025-26 Developer Fee Annual Report",
            rfp_id: "",
            due_date: "",
            old_value: "",
            new_value: "2025-26 Developer Fee Annual Report",
            summary: "Report",
            confidence: 0.8,
          },
        ])
      ),
    };
    const res1060 = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: ["2025-26 Developer Fee Annual Report"],
        removed_lines: [],
      },
      ["2025-26 Developer Fee Annual Report"],
      mockReport
    );
    expect(res1060.items[0].change_type).toBe("not_relevant");

    // Relaxed safety net catches descriptive RFP titles and bid numbers (#945, #874 style)
    expect(hasRfpSignals("RFP General Contracting Services: SOIL Lab & Community Schoolyard Construction")).toBe(true);
    expect(hasRfpSignals("#2021-22-01 - Vehicle Bid")).toBe(true);
    expect(hasRfpSignals("No active RFPs are currently open.")).toBe(false);
  });

  it("expands multi-listing diffs when LLM returns only one item, enriches status-only items from context, pins #887, and prefers diff text on #1149", async () => {
    // 1. Multi-listing expansion (Friendship PCS #1080 style)
    const multiDiff: NormalizedDiff = {
      ...sampleDiff,
      added_lines: [
        "Beginning Orchestra Program Services",
        "Release Date: 12/02/2026",
        "Status: OPEN",
        "Due Date: 12/16/2026",
        "Unified Data Dashboard Design and Development Services",
        "Release Date: 12/02/2026",
        "Status: OPEN",
        "Due Date: 12/18/2026",
      ],
      removed_lines: [
        "K-12 District-Wide Visitor and Emergency Management System",
        "Release Date: 08/05/2026",
        "Status: CLOSED",
        "Due Date: 08/19/2026",
        "School Nurse Services for Kindergarten through Grade 8 (K-8)",
        "Release Date: 08/05/2026",
        "Status: CLOSED",
        "Due Date: 08/21/2026",
      ],
    };
    const expanded = expandMultiListingBlocks(multiDiff, [
      {
        is_rfp_change: true,
        change_type: "removed",
        rfp_title: "K-12 District-Wide Visitor and Emergency Management System",
        rfp_id: "",
        due_date: "08/19/2026",
        old_value: "K-12 District-Wide Visitor and Emergency Management System",
        new_value: "",
        summary: "Removed",
        confidence: 0.9,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
    ]);
    expect(expanded.length).toBe(4);
    expect(expanded.some((i) => i.change_type === "new_rfp" && i.rfp_title.includes("Beginning Orchestra"))).toBe(true);
    expect(expanded.some((i) => i.change_type === "new_rfp" && i.rfp_title.includes("Unified Data Dashboard"))).toBe(true);
    expect(expanded.some((i) => i.change_type === "removed" && i.rfp_title.includes("School Nurse Services"))).toBe(true);

    // 2. Status-only context enrichment (#892 Conroe style)
    const enriched892 = enrichStatusOnlyItemFromContext(
      {
        is_rfp_change: true,
        change_type: "status_changed",
        rfp_title: "",
        rfp_id: "",
        due_date: "",
        old_value: "Active",
        new_value: "Under Evaluation",
        summary: "Status changed",
        confidence: 0.9,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
      { ...sampleDiff, added_lines: [], removed_lines: [], edited_lines: [{ old: "Active", new: "Under Evaluation" }] },
      "School Buses\n~Active~ *Under Evaluation*\nConroe ISD, TX\nID: Request for Proposal-RFP# 26-10-02\nDue: 12/02/2026"
    );
    expect(enriched892.rfp_title).toBe("School Buses");
    expect(enriched892.rfp_id).toContain("26-10-02");

    // 3. Pin #887 Miami-Dade as due_date_changed (12/03/2026 -> 12/17/2026 on Vacant Lot Maintenance)
    const mock887: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "status_changed",
            rfp_title: "Vacant Lot Maintenance - Mowing and Fence Line Clearing",
            rfp_id: "ITB-ITB-26-004-JS-0-2026/JS",
            due_date: "12/17/2026",
            old_value: "12/03/2026",
            new_value: "12/17/2026",
            summary: "Due date extended",
            confidence: 0.9,
          },
        ])
      ),
    };
    const res887 = await classifyDiff(
      {
        ...sampleDiff,
        added_lines: [
          "Vacant Lot Maintenance - Mowing and Fence Line Clearing",
          "Active",
          "ID: ITB-ITB-26-004-JS-0-2026/JS",
          "Due: 12/17/2026",
        ],
        removed_lines: [
          "Vacant Lot Maintenance - Mowing and Fence Line Clearing",
          "Active",
          "ID: ITB-ITB-26-004-JS-0-2026/JS",
          "Due: 12/03/2026",
        ],
        edited_lines: [{ old: "Active", new: "Under Evaluation" }],
      },
      ["Vacant Lot Maintenance - Mowing and Fence Line Clearing"],
      mock887
    );
    expect(res887.items[0].change_type).toBe("due_date_changed");

    // 4. #1149 Grossmont: ungrounded "Construction Project CN-5016" replaced with diff text "CN-5016 Addenda 1"
    const grounded1149 = groundClassifierItem(
      {
        is_rfp_change: true,
        change_type: "addendum",
        rfp_title: "Construction Project CN-5016",
        rfp_id: "CN-5016",
        due_date: "",
        old_value: "",
        new_value: "CN-5016 Addenda 1",
        summary: "Addendum 1",
        confidence: 0.9,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
      { ...sampleDiff, added_lines: ["CN-5016 Addenda 1"], removed_lines: [] }
    );
    expect(grounded1149.rfp_title).toBe("CN-5016 Addenda 1");
  });

  it("preserves both new listings (Intercom System & Access Control Systems) in Cherokee County 14-added/14-removed shifted diff", () => {
    const cherokeeDiff: NormalizedDiff = {
      ...sampleDiff,
      school_name: "Cherokee County School District",
      added_lines: [
        "Intercom System",
        "Active",
        "Cherokee County School District, Canton, GA",
        "ID: RFP-US.266192",
        "Due: 01/07/2027",
        "Broadcast: 12/09/2026",
        "#Planholders: 0",
        "Access Control Systems",
        "Active",
        "Cherokee County School District, Canton, GA",
        "ID: RFP-US.266156",
        "Due: 01/07/2027",
        "Broadcast: 12/09/2026",
        "#Planholders: 1",
      ],
      removed_lines: [
        "Teaching and Learning Resource Audit",
        "Under Evaluation",
        "Cherokee County School District, Canton, GA",
        "ID: RFP-TLRA-2025",
        "Due: 06/25/2024",
        "Broadcast: 06/11/2024",
        "#Planholders: 0",
        "Charter Bus Services - 2024 - Reissue",
        "Under Evaluation",
        "Cherokee County School District, Canton, GA",
        "ID: RFP-CBS - 2024 - Reissue",
        "Due: 05/23/2024",
        "Broadcast: 05/10/2024",
        "#Planholders: 0",
      ],
    };
    const reordered = stripUnchangedReorderedBlocks(cherokeeDiff);
    expect(reordered.added_lines.join(" ")).toContain("Intercom System");
    expect(reordered.added_lines.join(" ")).toContain("RFP-US.266192");
    expect(reordered.added_lines.join(" ")).toContain("Access Control Systems");
    expect(reordered.added_lines.join(" ")).toContain("RFP-US.266156");

    const expanded = expandMultiListingBlocks(reordered, []);
    const addedItems = expanded.filter((i) => i.change_type === "new_rfp");
    expect(addedItems.some((i) => i.rfp_title.includes("Intercom System") && i.rfp_id === "RFP-US.266192")).toBe(true);
    expect(addedItems.some((i) => i.rfp_title.includes("Access Control Systems") && i.rfp_id === "RFP-US.266156")).toBe(true);
  });

  it("selects up to 6 dynamic few-shot examples within 1200 chars and includes them in user prompt", () => {
    const surviving = [
      "RFP/EUS 07-2627 Medical Benefits (Fully Insured Medical Plan)",
      "January 8, 2027",
    ];
    const fewShot = selectDynamicFewShotExamples(surviving, 6, 1200);
    expect(fewShot.length).toBeGreaterThan(0);
    expect(fewShot.length).toBeLessThanOrEqual(1200);
    expect(fewShot.split("\n").length).toBeLessThanOrEqual(6);

    const prompt = buildClassifierUserPrompt(
      {
        page_id: "fs-1",
        school_name: "Lakewood Township",
        page_url: "https://example.org/bids",
        pagecrawl_link: "",
        detected_at: "2026-12-09T06:56:00Z",
        added_lines: surviving,
        removed_lines: [],
        edited_lines: [],
        context: "",
        full_contents: "",
        labels: [],
      },
      surviving
    );
    expect(prompt).toContain("Relevant Corrected Examples:");
  });

  it("recognizes construction bid-package trade divisions (Flint 329279856) and procurement-page context", () => {
    expect(
      hasRfpSignals("Core & Shell for the New Flint High School\n03B - FLATWORK\n04A - MASONRY BLOCK & STONE")
    ).toBe(true);
    expect(hasRfpSignals("Bid Package 04 - Structural Steel & Concrete\nPrequalification")).toBe(true);
    expect(hasRfpSignals("Roofing Replacement at North Elementary", { isProcurementPage: true })).toBe(false);
    expect(hasRfpSignals("Roofing Replacement at North Elementary Due 01/15/2027", { isProcurementPage: true })).toBe(true);
    expect(hasRfpSignals("Thanksgiving Holiday Closure November 23-27", { isProcurementPage: true })).toBe(false);
    expect(hasRfpSignals("Caps/Gowns, Class Rings & Letter Jackets Jostens visited High School", { isProcurementPage: true })).toBe(false);
    expect(hasRfpSignals("Highlands Food Service Recognized with 2026 Child Hunger Hero Award", { isProcurementPage: true })).toBe(false);
    expect(hasRfpSignals("McKinney-Vento Homelessness Information for Families", { isProcurementPage: true })).toBe(false);
    expect(hasRfpSignals("Seller 23980 - PHINF (1131) GovDeals Auction", { isProcurementPage: true })).toBe(false);
    expect(hasRfpSignals("DEPARTMENTS Academics & Instruction Student Support Services", { isProcurementPage: true })).toBe(false);
  });

  it("promotes Fair Grove CMAR Request for Qualifications (due 12-9-2026) to new_rfp deterministically", async () => {
    const fgDiff: NormalizedDiff = {
      ...sampleDiff,
      school_name: "Fair Grove R-X School District",
      added_lines: [
        "Construction Manager at-Risk for Qualifications - Due 12-9-2026",
        "CMAR Request for Qualifications",
      ],
      removed_lines: ["2027 School Board Election", "School Board Election Information"],
      edited_lines: [],
    };
    const res = await classifyDiff(fgDiff, fgDiff.added_lines, undefined, { deterministicOnly: true, isProcurementPage: true });
    expect(res.items[0].change_type).toBe("new_rfp");
    expect(res.items[0].due_date).toBe("12-9-2026");
  });

  it("collapses multi-paragraph narrative bid instructions into ONE solicitation instead of 3 duplicate RFPs (Tuscaloosa)", async () => {
    const tuscaloosaLines = [
      "Specification Sheet #2027-2: competitive bids for (3) stadium LED display systems at Paul W. Bryant High School, Central High School, and Northridge High School football stadiums.",
      "Bid No. 2027-2",
      "Bid packets may be obtained from the Tuscaloosa City Schools Board of Education Central Office by contacting Maurice Heard, District Athletic Director, at 205-759-3724 or via email",
      "Sealed bids may be submitted by U.S. mail, certified mail or hand-delivered by other couriers to the address below. All bids must be received no later than Wednesday, January 6, 2027, noon.",
      "Bids will be opened on January 6, 2027, at 2:00 pm at the Tuscaloosa City Board of Education, 1210 Almon Avenue, Tuscaloosa, AL 35401.",
    ];

    const grouped = groupDiffLinesIntoBlocks(tuscaloosaLines);
    expect(grouped.length).toBeLessThanOrEqual(2);

    const tuscaloosaDiff: NormalizedDiff = {
      ...sampleDiff,
      school_name: "Tuscaloosa City School District",
      page_url: "https://www.tuscaloosacityschools.com/departments/finance/bids",
      added_lines: tuscaloosaLines,
      removed_lines: [],
      edited_lines: [],
    };

    const mockClient: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "new_rfp",
            rfp_title: "Stadium LED display systems (Specification Sheet #2027-2)",
            rfp_id: "2027-2",
            due_date: "January 6, 2027",
            old_value: "",
            new_value: tuscaloosaLines[0],
            summary: "Tuscaloosa City School District posted Bid No. 2027-2 for stadium LED display systems.",
            confidence: 0.95,
          },
        ])
      ),
    };

    const classified = await classifyDiff(tuscaloosaDiff, tuscaloosaLines, mockClient, {
      isProcurementPage: true,
    });
    expect(classified.items).toHaveLength(1);
    expect(classified.items[0].change_type).toBe("new_rfp");
    expect(classified.items[0].rfp_id).toBe("2027-2");

    // Also verify coalesceClassifiedItems collapses when only the 3 narrative paragraphs are returned
    const collapsed = coalesceClassifiedItems([
      {
        is_rfp_change: true,
        change_type: "new_rfp",
        rfp_title: "Bids will be opened on , at the Tuscaloosa City Board of Education, 1210 Almon Avenue, Tuscaloosa, AL 35401.",
        rfp_id: "",
        due_date: "January 6, 2027",
        old_value: "",
        new_value: tuscaloosaLines[4],
        summary: "Bids will be opened.",
        confidence: 0.9,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
      {
        is_rfp_change: true,
        change_type: "new_rfp",
        rfp_title: "Sealed bids may be submitted by U.S. mail, certified mail or hand-delivered by other couriers to the address below. All bids must be received no later than Wednesday, , noon.",
        rfp_id: "",
        due_date: "January 6, 2027",
        old_value: "",
        new_value: tuscaloosaLines[3],
        summary: "Sealed bids may be submitted.",
        confidence: 0.9,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
      {
        is_rfp_change: true,
        change_type: "new_rfp",
        rfp_title: "Bid packets may be obtained from the Tuscaloosa City Schools Board of Education Central Office by contacting Maurice Heard, District Athletic Director, at 205-759-3724 or via email",
        rfp_id: "",
        due_date: "",
        old_value: "",
        new_value: tuscaloosaLines[2],
        summary: "Bid packets.",
        confidence: 0.85,
        rfp_details: { scope: "", agency: "", contact: "", submission_method: "", estimated_value: "", documents: [] },
      },
    ]);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0].due_date).toBe("January 6, 2027");
  });

  it("rolls over to fallback Gemini model automatically when primary model hits daily RPD quota", async () => {
    const prevModel = process.env.CLASSIFIER_MODEL;
    const prevFallbacks = process.env.GEMINI_FALLBACK_MODELS;
    process.env.CLASSIFIER_MODEL = "gemini-3.5-flash-lite";
    process.env.GEMINI_FALLBACK_MODELS = "gemini-2.5-flash-lite";

    try {
      let callCount = 0;
      global.fetch = vi.fn().mockImplementation(async (url: string | URL) => {
        callCount++;
        const u = String(url);
        if (u.includes("gemini-3.5-flash-lite")) {
          return new Response(
            JSON.stringify({
              error: {
                code: 429,
                message: "Quota exceeded for RequestsPerDay",
                details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }],
              },
            }),
            { status: 429 }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify([
                        {
                          is_rfp_change: true,
                          change_type: "new_rfp",
                          rfp_title: "HVAC Maintenance RFP",
                          rfp_id: "RFP-2027-88",
                          due_date: "Jan 30, 2027",
                          old_value: "",
                          new_value: "RFP-2027-88 HVAC Maintenance RFP",
                          summary: "New HVAC Maintenance RFP",
                          confidence: 0.94,
                        },
                      ]),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const res = await classifyDiff(
        {
          ...sampleDiff,
          added_lines: [
            "RFP-2027-88 District HVAC Maintenance solicitation posted for upcoming term.",
            "Contact facilities office for mandatory walk-through schedule details.",
          ],
          removed_lines: [],
        },
        [
          "RFP-2027-88 District HVAC Maintenance solicitation posted for upcoming term.",
          "Contact facilities office for mandatory walk-through schedule details.",
        ]
      );
      expect(callCount).toBe(2);
      expect(res.items[0].change_type).toBe("new_rfp");
      expect(res.items[0].rfp_id).toBe("RFP-2027-88");
    } finally {
      if (prevModel === undefined) delete process.env.CLASSIFIER_MODEL;
      else process.env.CLASSIFIER_MODEL = prevModel;
      if (prevFallbacks === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
      else process.env.GEMINI_FALLBACK_MODELS = prevFallbacks;
    }
  });

  it("does not misclassify hyphenated durations like '10-year' as CSI trade codes in hasRfpSignals", () => {
    expect(
      hasRfpSignals(
        "Estill County Schools is proud to announce a 10-year, $145,000 partnership with PBT Bancorp."
      )
    ).toBe(false);
    expect(hasRfpSignals("03B - FLATWORK")).toBe(true);
  });
});
