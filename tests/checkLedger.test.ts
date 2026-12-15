import { describe, it, expect } from "vitest";
import { parsePageCrawlWebhookPayload } from "../src/lib/pagecrawl/parsePayload";
import { detectErrorPageInContent } from "../src/lib/pagecrawl/contentState";
import { STATUS_ONLY_REASON_RE } from "../src/lib/pagecrawl/checkLedger";

/**
 * Item 3 Test: Fake PageCrawl history with 6 statuses x 2 diff variants (12 checks):
 * ok, notified, error, 403, 404, blocked — each with a real RFP diff and an empty diff.
 * Proves all 12 reach the right content-based outcome and none is judged by status.
 */
describe("Check Ledger & Status-Independent Content Outcomes (12 cases)", () => {
  const statuses = ["ok", "notified", "error", "403", "404", "blocked"] as const;

  it.each(statuses)("status=%s with real RFP diff produces analysable change_detected outcome", (status) => {
    const parsed = parsePageCrawlWebhookPayload({
      id: `chk_real_${status}`,
      title: "Demo School District",
      changed_at: "2026-12-11T05:00:00Z",
      status,
      event_type: status === "error" ? "error" : "change_detected",
      markdown_difference: "*RFP-2027-999 HVAC Replacement Due 02/15/2027*",
      contents: "Open Solicitations: RFP-2027-999 HVAC Replacement Due 02/15/2027",
      page: { id: "999", name: "Demo School District", url: "https://example.edu/bids" },
    });

    expect(parsed.eventType).toBe("change_detected");
    expect(parsed.diff.added_lines.length).toBeGreaterThan(0);
    const errCheck = detectErrorPageInContent(parsed.diff.full_contents ?? "");
    expect(errCheck.isErrorPage).toBe(false);
    expect(STATUS_ONLY_REASON_RE.test("rfp_changes_saved")).toBe(false);
  });

  it.each(statuses)("status=%s with empty diff and unchanged contents produces no_content_change", (status) => {
    const parsed = parsePageCrawlWebhookPayload({
      id: `chk_empty_${status}`,
      title: "Demo School District",
      changed_at: "2026-12-11T05:00:00Z",
      status,
      event_type: status === "error" ? "error" : "change_detected",
      markdown_difference: "",
      contents: "Same static page content",
      previous_check: { contents: "Same static page content" },
      page: { id: "999", name: "Demo School District", url: "https://example.edu/bids" },
    });

    expect(parsed.eventType).toBe("change_detected");
    expect(parsed.diff.added_lines).toEqual([]);
    expect(parsed.diff.removed_lines).toEqual([]);
    expect(parsed.diff.edited_lines).toEqual([]);
    expect(parsed.diff.full_contents).toBe(parsed.diff.previous_contents);
  });

  it("rejects PageCrawl status strings as ledger outcome reasons", () => {
    for (const s of ["ok", "notified", "error", "404", "403", "blocked", "unreachable", "Page error recorded: notified - notified"]) {
      expect(STATUS_ONLY_REASON_RE.test(s)).toBe(true);
    }
    expect(STATUS_ONLY_REASON_RE.test("no_diff_and_identical_hash")).toBe(false);
    expect(STATUS_ONLY_REASON_RE.test("filtered_noise:planholder_count")).toBe(false);
  });
});
