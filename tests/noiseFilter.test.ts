import { describe, it, expect } from "vitest";
import { filterNoise, matchNoiseRule, stripNoiseFromDiff } from "@/lib/pipeline/noiseFilter";
import { parsePageCrawlWebhookPayload } from "@/lib/pagecrawl/parsePayload";
import { NormalizedDiff } from "@/lib/pagecrawl/types";

function makeDiff(overrides: Partial<NormalizedDiff>): NormalizedDiff {
  return {
    page_id: "page_1",
    school_name: "Test School",
    page_url: "https://example.edu/rfp",
    pagecrawl_link: "https://pagecrawl.io/monitor/page_1",
    detected_at: "2026-12-09T09:00:00Z",
    added_lines: [],
    removed_lines: [],
    edited_lines: [],
    labels: [],
    ...overrides,
  };
}

describe("Noise Filter", () => {
  it("drops Leon County / DemandStar planholder-only and broadcast timestamp diffs", () => {
    const diff = makeDiff({
      school_name: "Leon County Schools",
      removed_lines: ["#Planholders: 12"],
      added_lines: ["#Planholders: 13", "Broadcast: 12/09/2026 09:00 AM EST"],
    });

    const result = filterNoise(diff);
    expect(result.isNoise).toBe(true);
    expect(result.survivingLines).toHaveLength(0);
  });

  it("keeps Kent ISD 'A Wing Mechanical Improvements' addition", () => {
    const diff = makeDiff({
      school_name: "Kent ISD",
      added_lines: [
        "2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446",
      ],
    });

    const result = filterNoise(diff);
    expect(result.isNoise).toBe(false);
    expect(result.survivingLines).toEqual([
      "2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446",
    ]);
  });

  it("keeps a mixed diff when at least one non-noise line survives", () => {
    const diff = makeDiff({
      added_lines: [
        "#Planholders: 15",
        "RFP #2026-88 District Roofing Replacement Due Jan 30, 2027",
      ],
    });

    const result = filterNoise(diff);
    expect(result.isNoise).toBe(false);
    expect(result.survivingLines).toHaveLength(1);
    expect(result.survivingLines[0]).toContain("Roofing Replacement");
  });

  it("drops whitespace and punctuation-only edits", () => {
    const diff = makeDiff({
      added_lines: ["   ", "---", "..."],
      removed_lines: ["|"],
    });

    const result = filterNoise(diff);
    expect(result.isNoise).toBe(true);
  });

  it("parses provisional PageCrawl webhook markdown_difference and preserves Kent ISD line", () => {
    const parsed = parsePageCrawlWebhookPayload({
      id: "chk_1",
      title: "Kent ISD",
      changed_at: "2026-12-09T09:00:00Z",
      status: "ok",
      event_type: "change_detected",
      markdown_difference: "+ 2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446",
      page: { id: "p_kent", name: "Kent ISD", url: "https://kentisd.org/rfps" },
    });

    const result = filterNoise(parsed.diff);
    expect(result.isNoise).toBe(false);
    expect(result.survivingLines[0]).toContain("270000000446");
  });

  it("drops pure relative countdown ticks and view/planholder counters as noise", () => {
    const diff = makeDiff({
      added_lines: [
        "Bids due in 4 0 days",
        "3 days left",
        "closes in 2 hours",
        "posted 4 hours ago",
        "12 planholders",
        "1,234 views",
      ],
      removed_lines: ["Bids due in 4 1 days"],
      edited_lines: [{ old: "Bids due in 1 4 days", new: "Bids due in 1 3 days" }],
    });

    const { filterResult } = stripNoiseFromDiff(diff);
    expect(filterResult.isNoise).toBe(true);
    expect(filterResult.survivingLines).toHaveLength(0);
  });

  it("strips countdown ticks from mixed Elk Grove diff while preserving RFPQ listing and due date", () => {
    const diff = makeDiff({
      school_name: "Elk Grove Unified",
      added_lines: [
        "Bids due in 45 days",
        "1/19/27 1:00pm",
        "Trigg Center Renovation RFPQ",
        "ELK GROVE UNIFIED SCHOOL DISTRICT",
        "Bids due in 40 days",
      ],
      removed_lines: ["Bids due in 41 days"],
      edited_lines: [
        { old: "Bids due in 4 1 days", new: "Bids due in 4 0 days" },
        { old: "Bids due in 1 4 days", new: "Bids due in 1 3 days" },
      ],
    });

    const { cleanDiff, filterResult } = stripNoiseFromDiff(diff);
    expect(filterResult.isNoise).toBe(false);
    expect(cleanDiff.edited_lines).toHaveLength(0);
    expect(cleanDiff.removed_lines).toHaveLength(0);
    expect(cleanDiff.added_lines).toEqual([
      "1/19/27 1:00pm",
      "Trigg Center Renovation RFPQ",
      "ELK GROVE UNIFIED SCHOOL DISTRICT",
    ]);
  });

  it("matches each noise rule on pure noise lines and never drops a counter-example containing an RFP title/ID/due date", () => {
    const cases: Array<{ ruleId: string; noise: string; counterExample: string }> = [
      {
        ruleId: "planholder_count",
        noise: "#Planholders: 14",
        counterExample: "RFP 2027-01 HVAC Replacement | #Planholders: 14",
      },
      {
        ruleId: "relative_due_countdown",
        noise: "Bids due in 5 days",
        counterExample: "Bids due in 5 days: RFP 2027-02 Roof Replacement",
      },
      {
        ruleId: "relative_posted_ago",
        noise: "posted 3 hours ago",
        counterExample: "Posted 3 hours ago: ITB 2027-10 Bus Fleet Maintenance",
      },
      {
        ruleId: "broadcast_timestamp",
        noise: "Broadcast: 12/09/2026",
        counterExample: "Posted: RFP 2027-05 District Solar Project Due Jan 15, 2027",
      },
      {
        ruleId: "date_time_only",
        noise: "12/15/2026 02:00 PM",
        counterExample: "RFP 2027-08 Security Cameras 12/15/2026 02:00 PM",
      },
      {
        ruleId: "visitor_counter",
        noise: "1,420 views",
        counterExample: "RFQ 2027-03 Architectural Services (1,420 views)",
      },
      {
        ruleId: "copyright_year",
        noise: "© 2026 School District",
        counterExample: "© 2026 RFP 2027-09 Cafeteria Equipment",
      },
      {
        ruleId: "rotating_banner",
        noise: "Slide 2 of 5",
        counterExample: "Slide 2 of 5: IFB 2027-11 Classroom Furniture",
      },
      {
        ruleId: "news_events_social",
        noise: "Upcoming Events",
        counterExample: "Upcoming Events: RFP 2027-12 Pre-Bid Conference",
      },
      {
        ruleId: "translate_language_picker",
        noise: "Select Language",
        counterExample: "Select Language: Request for Proposals #2027-04",
      },
      {
        ruleId: "ui_navigation_chrome",
        noise: "Skip to Main Content",
        counterExample: "Skip to Main Content - ITB #2027-06 Bus Garage",
      },
      {
        ruleId: "file_meta_count_only",
        noise: "150 KB",
        counterExample: "RFP 2027-07 Roof Repair Packet (150 KB)",
      },
    ];

    for (const c of cases) {
      expect(matchNoiseRule(c.noise)).toBe(c.ruleId);
      expect(matchNoiseRule(c.counterExample)).toBeNull();
    }
  });
});
