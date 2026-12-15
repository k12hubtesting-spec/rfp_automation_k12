import { describe, expect, it } from "vitest";
import { detectSupportingDocument } from "@/lib/pipeline/supportingDocs";
import { formatUpdateSummaryLine } from "@/lib/pipeline/updateLabels";
import { extractBaselineCandidatesFromText } from "@/lib/pagecrawl/baselineListings";
import {
  extractRfpCandidates,
  extractRfpNumber,
  mergeDocuments,
} from "@/lib/scraper/extractRfpCandidates";
import {
  extractNcEvpNotesConfig,
  parseNcEvpEntityNotesResponse,
} from "@/lib/sources/adapters/ncEvp";

describe("Supporting document detection & labels", () => {
  it("detects Q&A / QandA / Addendum / Clarification / Bid Results", () => {
    expect(detectSupportingDocument("Elverta YR30 RFP 27_110 QandA")).toMatchObject({
      isSupporting: true,
      kind: "qa",
      label: "Q&A posted",
      targetChangeType: "documents_added",
    });
    expect(detectSupportingDocument("RFP 27-105 Questions and Answers")).toMatchObject({
      isSupporting: true,
      kind: "qa",
      targetChangeType: "documents_added",
    });
    expect(detectSupportingDocument("Addendum No. 2 - HVAC Replacement")).toMatchObject({
      isSupporting: true,
      kind: "addendum",
      label: "Addendum No. 2 posted",
      targetChangeType: "addendum",
    });
    expect(detectSupportingDocument("Bid Results - Roof Project")).toMatchObject({
      isSupporting: true,
      kind: "results",
      targetChangeType: "closed_or_awarded",
    });
    expect(detectSupportingDocument("Elverta YR 30 RFP 27_110 Cabling Infrastructure").isSupporting).toBe(false);
  });

  it("formats documents_added summary with supporting label when present", () => {
    expect(
      formatUpdateSummaryLine({
        changeType: "documents_added",
        newValue: "Q&A posted",
      })
    ).toBe("Q&A posted");
  });
});

describe("Baseline listing extraction & anchor merging", () => {
  it("extracts underscore RFP numbers and excludes supporting docs from standalone baseline RFPs", () => {
    expect(extractRfpNumber("Elverta YR 30 RFP 27_105 Switch Power Supplies")).toBe("RFP 27_105");
    expect(extractRfpNumber("Elverta YR 30 RFP 27_110 Cabling Infrastructure")).toBe("RFP 27_110");

    const contents = [
      "Required Postings » RFP's",
      "RFP's",
      "Elverta YR 30 RFP 27_105 Switch Power Supplies",
      "Elverta YR 30 RFP 27_110 Cabling Infrastructure",
      "Elverta YR30 RFP 27_110 QandA",
    ].join("\n");

    const cands = extractBaselineCandidatesFromText(contents, "Elverta Joint Elementary", true);
    expect(cands).toHaveLength(2);
    expect(cands.map((c) => c.rfpNumber)).toEqual(["RFP 27_105", "RFP 27_110"]);
  });

  it("extracts standalone anchor PDF links even when page has nav lists", () => {
    const html = `
      <ul><li>Home</li><li>About</li></ul>
      <p><a href="https://4.files.edl.io/a.pdf">Elverta YR 30 RFP 27_105 Switch Power Supplies</a></p>
      <p><a href="https://4.files.edl.io/b.pdf">Elverta YR 30 RFP 27_110 Cabling Infrastructure</a></p>
    `;
    const res = extractRfpCandidates(html, "https://www.ejesd.net/rfps");
    expect(res.candidates.length).toBeGreaterThanOrEqual(2);
    expect(res.candidates.some((c) => c.documents.some((d) => d.url.endsWith("/a.pdf")))).toBe(true);
    expect(res.candidates.some((c) => c.documents.some((d) => d.url.endsWith("/b.pdf")))).toBe(true);
  });

  it("merges documents without overwriting existing links or metadata", () => {
    const merged = mergeDocuments(
      [{ url: "https://example.com/a.pdf", label: "Doc A", file_type: "pdf", first_seen: "2026-12-01T00:00:00Z" }],
      [
        { url: "https://example.com/a.pdf", label: "Doc A", file_type: "pdf", size: "120 KB" },
        { url: "https://example.com/b.pdf", label: "Doc B", file_type: "pdf" },
      ]
    );
    expect(merged).toHaveLength(2);
    expect(merged[0].first_seen).toBe("2026-12-01T00:00:00Z");
    expect(merged[0].size).toBe("120 KB");
    expect(merged[1].first_seen).toBeTruthy();
  });
});

describe("NC eVP entity-notes attachment parser", () => {
  it("extracts notes endpoint config and parses attachment records with file size", () => {
    const html = `<div class="col-md-8 entity-notes" data-url-get="/_services/entity-notes/863ea987-6d3e-ed11-9daf-001dd805ec0b" data-target="{&quot;Id&quot;:&quot;230955a1-9af5-f111-84eb-001dd803db57&quot;,&quot;LogicalName&quot;:&quot;evp_solicitation&quot;}"></div>`;
    const cfg = extractNcEvpNotesConfig(html, "230955a1-9af5-f111-84eb-001dd803db57");
    expect(cfg.notesUrl).toBe("https://evp.nc.gov/_services/entity-notes/863ea987-6d3e-ed11-9daf-001dd805ec0b");
    expect(cfg.regarding.Id).toBe("230955a1-9af5-f111-84eb-001dd803db57");

    const docs = parseNcEvpEntityNotesResponse(
      {
        MoreRecords: false,
        Records: [
          {
            HasAttachment: true,
            AttachmentUrl: "/_entity/annotation/bdf751a7-9af5-f111-84eb-001dd803db57/863ea987-6d3e-ed11-9daf-001dd805ec0b",
            AttachmentContentType: "application/pdf",
            AttachmentFileName: "ECU New Regional Outpatient Behavioral Health Facility_27582-PQB-RB1.pdf",
            AttachmentSizeDisplay: "124.53 KB",
          },
        ],
      },
      "https://evp.nc.gov/solicitations/details/?id=230955a1-9af5-f111-84eb-001dd803db57"
    );
    expect(docs).toEqual([
      {
        url: "https://evp.nc.gov/_entity/annotation/bdf751a7-9af5-f111-84eb-001dd803db57/863ea987-6d3e-ed11-9daf-001dd805ec0b",
        label: "ECU New Regional Outpatient Behavioral Health Facility_27582-PQB-RB1.pdf",
        file_type: "pdf",
        size: "124.53 KB",
      },
    ]);
  });
});
