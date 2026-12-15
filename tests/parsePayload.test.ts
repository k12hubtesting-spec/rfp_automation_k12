import { describe, it, expect } from "vitest";
import fixture from "./fixtures/pagecrawl-change-detected.json";
import {
  computeWebhookDedupeKey,
  parseMarkdownDiffLines,
  parsePageCrawlWebhookPayload,
} from "@/lib/pagecrawl/parsePayload";

describe("PageCrawl Payload Parser (Real Fixture + Variants)", () => {
  it("parses the real East Noble School Corp fixture and flags previous HTTP 406 error as baseline", () => {
    const parsed = parsePageCrawlWebhookPayload(fixture as Record<string, unknown>);

    expect(parsed.eventType).toBe("change_detected");
    expect(parsed.checkId).toBe("329008058");
    expect(parsed.diff.page_id).toBe("12219125");
    expect(parsed.diff.school_name).toBe("East Noble School Corp");
    expect(parsed.diff.page_url).toBe(
      "https://www.eastnoble.net/documents/legal-notices/request-for-proposals/287886"
    );
    expect(parsed.diff.pagecrawl_link).toBe(
      "https://pagecrawl.io/app/pages/east-noble-school-corp"
    );
    expect(parsed.diff.detected_at).toBe("2026-11-04T19:27:41.000000Z");

    // Removed lines wrapped in ~...~ and added lines wrapped in *...*, with "# Element" excluded
    expect(parsed.diff.removed_lines).toContain("This page isn’t working");
    expect(parsed.diff.removed_lines).toContain("HTTP ERROR 406");
    expect(parsed.diff.added_lines).toContain(
      "RFP Cat1 FY2027 TT CLC Internet Service 470 270002080"
    );
    expect(parsed.diff.added_lines).toContain(
      "RFP CAT2 FY2027 Elementary Switches 470 270002082"
    );
    expect(parsed.diff.added_lines).not.toContain("# Element");

    // Baseline edge case: previous_check.contents was an HTTP ERROR 406 page
    expect(parsed.isBaselineFromErrorOrEmpty).toBe(true);
    expect(parsed.needsApiDiffFetch).toBe(false);

    // Dedupe key uses numeric page.id + id
    const dedupeKey = computeWebhookDedupeKey(
      JSON.stringify(fixture),
      fixture as Record<string, unknown>
    );
    expect(dedupeKey).toBe("pc:12219125:329008058");
  });

  it("parses a normal added-line change (not a baseline)", () => {
    const payload = {
      id: 400001,
      status: "ok",
      event_type: "change_detected",
      changed_at: "2026-12-09T10:00:00Z",
      markdown_difference: "# Element\n*RFP #2027-05 District Solar Project*\n",
      page: {
        id: 9001,
        name: "Normal School District",
        url: "https://normal.edu/bids",
        link: "https://pagecrawl.io/app/pages/normal-school",
      },
      previous_check: {
        id: 400000,
        contents: "Current Solicitations\nRFP #2027-01 Bus Maintenance",
      },
    };

    const parsed = parsePageCrawlWebhookPayload(payload);
    expect(parsed.isBaselineFromErrorOrEmpty).toBe(false);
    expect(parsed.diff.added_lines).toEqual(["RFP #2027-05 District Solar Project"]);
    expect(parsed.diff.removed_lines).toEqual([]);
  });

  it("parses an edited line", () => {
    const payload = {
      id: 400002,
      status: "ok",
      event_type: "change_detected",
      changed_at: "2026-12-09T10:00:00Z",
      markdown_difference: "# Element\n~~Due Date: Jan 10, 2027~~ -> Due Date: Jan 24, 2027\n",
      page: { id: 9002, name: "Edit Test District", url: "https://edit.edu/bids" },
      previous_check: { id: 400001, contents: "Due Date: Jan 10, 2027" },
    };

    const parsed = parsePageCrawlWebhookPayload(payload);
    expect(parsed.diff.edited_lines).toEqual([
      { old: "Due Date: Jan 10, 2027", new: "Due Date: Jan 24, 2027" },
    ]);
  });

  it("parses a removed line", () => {
    const payload = {
      id: 400003,
      status: "ok",
      event_type: "change_detected",
      changed_at: "2026-12-09T10:00:00Z",
      markdown_difference: "# Element\n~RFP #2026-12 Playground Resurfacing~\n",
      page: { id: 9003, name: "Remove Test District", url: "https://remove.edu/bids" },
      previous_check: { id: 400002, contents: "RFP #2026-12 Playground Resurfacing" },
    };

    const parsed = parsePageCrawlWebhookPayload(payload);
    expect(parsed.diff.removed_lines).toEqual(["RFP #2026-12 Playground Resurfacing"]);
    expect(parsed.diff.added_lines).toEqual([]);
  });

  it("falls back to comparing contents vs previous_check.contents when markdown_difference is missing", () => {
    const payload = {
      id: 400004,
      status: "ok",
      event_type: "change_detected",
      changed_at: "2026-12-09T10:00:00Z",
      markdown_difference: null,
      contents: "Current RFPs\nRFP #2027-09 Roofing",
      page: { id: 9004, name: "Fallback District", url: "https://fallback.edu/bids" },
      previous_check: {
        id: 400003,
        contents: "Current RFPs\nRFP #2026-01 Old Paving",
      },
    };

    const parsed = parsePageCrawlWebhookPayload(payload);
    expect(parsed.isBaselineFromErrorOrEmpty).toBe(false);
    expect(parsed.diff.added_lines).toEqual(["RFP #2027-09 Roofing"]);
    expect(parsed.diff.removed_lines).toEqual(["RFP #2026-01 Old Paving"]);
    expect(parsed.needsApiDiffFetch).toBe(false);
  });

  it("extracts only the 4 real added lines from Lakewood diff.markdown and never puts unchanged page text into added_lines", () => {
    const lakewoodDiffMarkdown = [
      "# Element",
      "This website is AudioEye enabled and is being optimized for accessibility.",
      "Skip To Main Content",
      "Bids / RFPs / PROPOSALS",
      "BID #\t2026-2027 RFPs/ BIDs/ Proposals\tDate Due",
      " *RFP/EUS 07-2627\tMedical Benefits (Fully Insured Medical Plan)*",
      "*(opens in new window)*",
      "*\tJanuary 8, 2027*",
      "*10:00 a.m.*",
      "CC 07-2627\tHigh Impact Tutoring",
    ].join("\n");

    const parsed = parseMarkdownDiffLines(lakewoodDiffMarkdown);
    expect(parsed.added_lines).toEqual([
      "RFP/EUS 07-2627\tMedical Benefits (Fully Insured Medical Plan)",
      "(opens in new window)",
      "January 8, 2027",
      "10:00 a.m.",
    ]);
    expect(parsed.added_lines.join(" ")).not.toContain("AudioEye");
    expect(parsed.added_lines.join(" ")).not.toContain("Skip To Main Content");
  });

  it("parses inline PageCrawl word-level diffs (~old~ *new*) into edited_lines and added_lines", () => {
    const md = [
      "# Element",
      "#Planholders: 1 ~3~ *4*",
      "*2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID:* 270000000 ~23~ *44* 6",
      "2026 KCTC-E Greenhouse Roof Replacement REBID SIGMA VSS ID: *270000000500*",
    ].join("\n");

    const parsed = parseMarkdownDiffLines(md);
    expect(parsed.edited_lines).toEqual([
      { old: "#Planholders: 1 3", new: "#Planholders: 1 4" },
      {
        old: "270000000 23 6",
        new: "2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000 44 6",
      },
    ]);
    expect(parsed.added_lines).toEqual([
      "2026 KCTC-E Greenhouse Roof Replacement REBID SIGMA VSS ID: 270000000500",
    ]);
  });

  it("treats PageCrawl status 'notified' as a normal change event, not an error", () => {
    const res = parsePageCrawlWebhookPayload({
      id: "329813072",
      event_type: "change_detected",
      status: "notified",
      changed_at: "2026-12-10T22:40:41.000000Z",
      page: {
        id: "12219320",
        name: "Cherokee County School District",
        url: "https://example.org/cherokee",
      },
      markdown_difference: "",
    });
    expect(res.eventType).toBe("change_detected");
    expect(res.needsApiDiffFetch).toBe(true);
  });
});
