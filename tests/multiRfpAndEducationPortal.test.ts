import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  classifyDiff,
  type ClassifierClient,
} from "@/lib/pipeline/classifier";
import {
  classifyEducationLevel,
  isEducationRelevant,
  isExplicitNonEducationAgency,
} from "@/lib/sources/educationFilter";
import type { NormalizedDiff } from "@/lib/pagecrawl/types";

describe("Multi-RFP diff splitting (Hillsboro Deering & multi-listing cases)", () => {
  const baseDiff: NormalizedDiff = {
    page_id: "12220966",
    school_name: "Hillsboro Deering Coop School District",
    page_url: "https://sau34.org/en-us/business-office-bf963006/bid-information-2a806a69",
    pagecrawl_link: "https://pagecrawl.io/app/pages/hillsboro-deering-coop-school-district",
    labels: [],
    detected_at: "2026-12-19T13:16:32.000000Z",
    added_lines: [
      "RFP-HDES Roofing",
      "RFP-HDMS-Exterior Door Replacement",
    ],
    removed_lines: [],
    edited_lines: [],
    context: "Language\nRFP Information\n++RFP-HDES Roofing++ +1 more line",
  };

  it("splits Recall Guard results into 2 separate RFPs instead of combining line 1 title with line 2 ID", async () => {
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
            summary: "Nav update",
            confidence: 0.85,
          },
        ])
      ),
    };

    const res = await classifyDiff(baseDiff, baseDiff.added_lines, mockClient, {
      isProcurementPage: true,
    });

    expect(mockClient.createMessage).toHaveBeenCalledTimes(1);
    expect(res.safetyNetTriggered).toBe(true);
    expect(res.items).toHaveLength(2);
    expect(res.items[0].rfp_id).toBe("RFP-HDES");
    expect(res.items[0].rfp_title).toContain("RFP-HDES Roofing");
    expect(res.items[1].rfp_id).toBe("RFP-HDMS-Exterior");
    expect(res.items[1].rfp_title).toContain("Door Replacement");
  });

  it("expands into 2 separate new_rfp items when the model only returned the first solicitation", async () => {
    const mockClient: ClassifierClient = {
      createMessage: vi.fn().mockResolvedValue(
        JSON.stringify([
          {
            is_rfp_change: true,
            change_type: "new_rfp",
            rfp_title: "RFP-HDES Roofing",
            rfp_id: "RFP-HDES",
            due_date: "",
            old_value: "",
            new_value: "RFP-HDES Roofing",
            summary: "Added RFP-HDES Roofing.",
            confidence: 0.94,
          },
        ])
      ),
    };

    const expansionDiff: NormalizedDiff = {
      ...baseDiff,
      page_id: "12220966-expand",
      school_name: "Hillsboro Deering Expanded School District",
    };

    const res = await classifyDiff(expansionDiff, expansionDiff.added_lines, mockClient, {
      isProcurementPage: true,
    });

    expect(mockClient.createMessage).toHaveBeenCalledTimes(1);
    expect(res.items).toHaveLength(2);
    expect(res.items[0].rfp_title).toBe("RFP-HDES Roofing");
    expect(res.items[0].rfp_id).toBe("RFP-HDES");
    expect(res.items[1].rfp_id).toBe("RFP-HDMS-Exterior");
    expect(res.items[1].change_type).toBe("new_rfp");
  });

  it("groups multi-line table rows into 2 clean new_rfps (ignoring empty Awarded Vendor(s): labels & metadata lines)", async () => {
    const clarksvilleDiff: NormalizedDiff = {
      page_id: "12219627",
      school_name: "Clarksville-Montgomery County School District",
      page_url: "https://www.cmcss.net/business-affairs/bids",
      pagecrawl_link: "https://pagecrawl.io/app/pages/12219627",
      labels: [],
      detected_at: "2026-12-19T13:36:07.000000Z",
      added_lines: [
        "Bid/RFP #:\t27-6074-TH",
        "Link to RFP and Additional Information",
        "Bid Title/Description:\tRFP Palo Alto Support & Software (E-Rate)",
        "Pre-Bid Meeting (if applicable):\tLecture Hall, N/A",
        "Proposal Due Date:\tFebruary 02, 2027 @ 2:15 PM",
        "Awarded Vendor(s):",
        "Bid/RFP #:\t27-6075-TH",
        "Link to RFP and Additional Information",
        "Bid Title/Description:\tRFP Aruba Support (E-Rate)",
        "Pre-Bid Meeting (if applicable):\tLecture Hall, N/A",
        "Proposal Due Date:\tFebruary 02, 2027 @ 2:30 PM",
        "Awarded Vendor(s):",
      ],
      removed_lines: [
        "Bid/RFP #:\t26-6050-MC",
        "Bid Title/Description:\tDistrict Services for Student Activities Fundraising",
        "Bid Opening Date:\tJune 10, 2026 @ 2:00 PM",
        "Awarded Vendor(s):\tMultiple Vendors",
      ],
      edited_lines: [],
      context: "",
    };

    const res = await classifyDiff(clarksvilleDiff, clarksvilleDiff.added_lines, undefined, {
      deterministicOnly: true,
      isProcurementPage: true,
    });

    expect(res.items).toHaveLength(2);
    expect(res.items.every((i) => i.change_type === "new_rfp")).toBe(true);
    expect(res.items.map((i) => i.rfp_title)).toEqual([
      "RFP Palo Alto Support & Software (E-Rate)",
      "RFP Aruba Support (E-Rate)",
    ]);
    expect(res.items.every((i) => !/Proposal Due Date|Bid Opening Date|Pre-Bid Meeting/i.test(i.rfp_title))).toBe(true);
  });
});

describe("School / University / College education filtering", () => {
  it("recognizes K-12 unified/charter/education-office entities and higher ed while rejecting municipal/state offices", () => {
    expect(isEducationRelevant({ agency: "Hillsboro Deering Coop School District" })).toBe(true);
    expect(classifyEducationLevel({ agency: "San Marino Unified" })).toBe("k12");
    expect(classifyEducationLevel({ agency: "Kings County Office Of Education" })).toBe("k12");
    expect(classifyEducationLevel({ agency: "Friendship Pcs" })).toBe("k12");
    expect(classifyEducationLevel({ agency: "North Carolina State University" })).toBe("higher_ed");
    expect(classifyEducationLevel({ agency: "Wake Technical Community College" })).toBe("higher_ed");
    expect(classifyEducationLevel({ agency: "Marion", pageUrl: "https://www.marionschools.net/bids" })).toBe("k12");

    expect(isEducationRelevant({ agency: "CITY OF RALEIGH", title: "Tree Removal Project" })).toBe(false);
    expect(isEducationRelevant({ agency: "DEPARTMENT OF AGRICULTURE", title: "Swine Lagoons Decommission" })).toBe(false);
    expect(isEducationRelevant({ agency: "COUNTY OF MECKLENBURG", title: "Concrete Crushing RFP" })).toBe(false);
    expect(isEducationRelevant({ agency: "GOTRIANGLE", title: "Transit Fare Integration" })).toBe(false);
    expect(isExplicitNonEducationAgency({ agency: "Saint Joseph's Children's Home - Administration Office" })).toBe(true);
  });
});
