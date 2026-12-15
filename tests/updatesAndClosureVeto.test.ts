import { describe, it, expect } from "vitest";
import { determineStructuralChangeType, hasClosureOrAwardMarker } from "@/lib/pipeline/classifier";
import {
  formatAssignmentSheetStatus,
  formatUpdateSummaryLine,
  isDefaultVisibleType,
  isShownUpdateType,
} from "@/lib/pipeline/updateLabels";
import { NormalizedDiff } from "@/lib/pagecrawl/types";

describe("RFP Updates & Closure Veto", () => {
  it("exposes SHOWN_UPDATE_CHANGE_TYPES and DEFAULT_VISIBLE_CHANGE_TYPES consistently", () => {
    expect(isDefaultVisibleType("new_rfp")).toBe(true);
    expect(isDefaultVisibleType("due_date_changed")).toBe(true);
    expect(isDefaultVisibleType("addendum")).toBe(true);
    expect(isDefaultVisibleType("documents_added")).toBe(true);
    expect(isDefaultVisibleType("closed_or_awarded")).toBe(false);
    expect(isDefaultVisibleType("removed")).toBe(false);
    expect(isShownUpdateType("due_date_changed")).toBe(true);
    expect(isShownUpdateType("new_rfp")).toBe(false);
  });

  it("vetoes addendum and due-date labels when closure or award markers are present", () => {
    expect(hasClosureOrAwardMarker("Bid closed ... Addendum 2 (archived)")).toBe(true);
    expect(hasClosureOrAwardMarker("Notice of Intent to Award - Roof Project")).toBe(true);
    expect(hasClosureOrAwardMarker("Rejected all bids | Due 01/15/2027")).toBe(true);
    expect(hasClosureOrAwardMarker("Status: Closed")).toBe(true);
    expect(hasClosureOrAwardMarker("Closed Bids")).toBe(true);
    expect(hasClosureOrAwardMarker("Addendum No. 2 posted for HVAC Upgrade")).toBe(false);
    // False-veto guards: closure words in non-status prose must not veto
    expect(hasClosureOrAwardMarker("Sealed bids will be closed to public")).toBe(false);
    expect(hasClosureOrAwardMarker("Board meeting closed session agenda")).toBe(false);

    const diffClosureWithAddendum: NormalizedDiff = {
      page_id: "",
      pagecrawl_link: "",
      labels: [],
      school_name: "Test SD",
      page_url: "https://example.edu/bids",
      detected_at: "2026-12-14T00:00:00Z",
      added_lines: ["RFP-2027-09 HVAC Upgrade - Bid closed - Addendum 2 (archived)"],
      removed_lines: [],
      edited_lines: [],
    };
    const reconciled = determineStructuralChangeType(diffClosureWithAddendum, {
      is_rfp_change: true,
      change_type: "addendum",
      rfp_title: "HVAC Upgrade",
      rfp_id: "RFP-2027-09",
      due_date: "",
      old_value: "",
      new_value: "Addendum 2 (archived)",
    });
    expect(reconciled).toBe("closed_or_awarded");

    const diffDueDateOnClosed: NormalizedDiff = {
      page_id: "",
      pagecrawl_link: "",
      labels: [],
      school_name: "Test SD",
      page_url: "https://example.edu/bids",
      detected_at: "2026-12-14T00:00:00Z",
      added_lines: [],
      removed_lines: [],
      edited_lines: [
        {
          old: "RFP-2027-10 Bus Fleet Due: 01/07/2027 Status: Open",
          new: "RFP-2027-10 Bus Fleet Due: 01/21/2027 Status: Awarded",
        },
      ],
    };
    const reconciledAward = determineStructuralChangeType(diffDueDateOnClosed, {
      is_rfp_change: true,
      change_type: "due_date_changed",
      rfp_title: "Bus Fleet",
      rfp_id: "RFP-2027-10",
      due_date: "01/21/2027",
      old_value: "01/07/2027",
      new_value: "01/21/2027",
    });
    expect(isDefaultVisibleType(reconciledAward)).toBe(false);
    expect(["closed_or_awarded", "status_changed"]).toContain(reconciledAward);
  });

  it("formats update one-liners and assignment sheet Column F statuses", () => {
    expect(
      formatUpdateSummaryLine({
        changeType: "due_date_changed",
        oldValue: "01/07/2027",
        newValue: "01/21/2027",
      })
    ).toBe("Due date extended: 01/07/2027 -> 01/21/2027");

    expect(
      formatUpdateSummaryLine({
        changeType: "due_date_changed",
        oldValue: "01/21/2027",
        newValue: "01/07/2027",
      })
    ).toBe("Due date moved earlier: 01/21/2027 -> 01/07/2027");

    expect(
      formatUpdateSummaryLine({
        changeType: "addendum",
        newValue: "Addendum No. 2",
      })
    ).toBe("Addendum No. 2 posted");

    expect(formatUpdateSummaryLine({ changeType: "documents_added" })).toBe("Documents added");
    expect(
      formatUpdateSummaryLine({
        changeType: "due_date_changed",
        oldValue: "—",
        newValue: "01/21/2027",
      })
    ).toBe("Due date updated to 01/21/2027");
    expect(
      formatUpdateSummaryLine({
        changeType: "addendum",
        oldValue: "—",
        newValue: "Addendum No. 4",
      })
    ).toBe("Addendum No. 4 posted");

    expect(
      formatAssignmentSheetStatus({
        changeType: "due_date_changed",
        oldValue: "01/07/2027",
        newValue: "01/21/2027",
      })
    ).toBe("Updated: due date extended to 01/21/2027");
    expect(formatAssignmentSheetStatus({ changeType: "addendum" })).toBe("Updated: addendum");
    expect(formatAssignmentSheetStatus({ changeType: "documents_added" })).toBe("Updated: documents added");
  });
});
