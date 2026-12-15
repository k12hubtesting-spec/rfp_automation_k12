import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { extractRfpCandidates } from "@/lib/scraper/extractRfpCandidates";
import { isPrivateOrLocalIp, validateSafePublicUrl } from "@/lib/scraper/fetchSchoolPage";
import { classifyDiff, ClassifierClient } from "@/lib/pipeline/classifier";

function loadHtmlFixture(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "tests/fixtures/html", name), "utf-8");
}

describe("HTML RFP Extractor & SSRF Guard", () => {
  it("extracts Lakewood Township bug regression case with RFP number, Jan 8 due date, and PDF docs", () => {
    const html = loadHtmlFixture("lakewood-bids-bug.html");
    const res = extractRfpCandidates(html, "https://www.lakewoodpiners.org/departments/bids-rfps");

    expect(res.jsOnly).toBe(false);
    expect(res.candidates.length).toBe(2);

    const med = res.candidates[0];
    expect(med.rfpNumber).toBe("RFP/EUS 07-2627");
    expect(med.dueDate).toBe("January 8, 2027");
    expect(med.linksFound).toBe(true);
    expect(med.documents).toHaveLength(2);
    expect(med.documents[0].url).toBe(
      "https://www.lakewoodpiners.org/docs/rfp-eus-07-2627-medical-benefits.pdf"
    );
    expect(med.documents[0].file_type).toBe("pdf");
  });

  it("reproduces and catches Lakewood bug via safety net even if LLM says not_relevant", async () => {
    const html = loadHtmlFixture("lakewood-bids-bug.html");
    const res = extractRfpCandidates(html, "https://www.lakewoodpiners.org/departments/bids-rfps");
    const med = res.candidates[0];

    const mockNotRelevant: ClassifierClient = {
      createMessage: async () =>
        JSON.stringify([
          {
            is_rfp_change: false,
            change_type: "not_relevant",
            rfp_title: "",
            rfp_id: "",
            due_date: "",
            old_value: "",
            new_value: "",
            summary: "No new solicitations",
            confidence: 0.9,
          },
        ]),
    };

    const cls = await classifyDiff(
      {
        page_id: "lakewood_test",
        school_name: "Lakewood Township School District",
        page_url: "https://www.lakewoodpiners.org/departments/bids-rfps",
        pagecrawl_link: "",
        detected_at: "2026-12-09T09:00:00Z",
        added_lines: [med.surroundingText],
        removed_lines: [],
        edited_lines: [],
        labels: [],
      },
      [med.surroundingText],
      mockNotRelevant
    );

    expect(cls.safetyNetTriggered).toBe(true);
    expect(cls.items[0].is_rfp_change).toBe(true);
    expect(cls.items[0].confidence).toBeLessThan(0.7);
  });

  it("extracts Kent ISD Current RFPs list when no document attachments exist", () => {
    const html = loadHtmlFixture("kent-isd-current-rfps.html");
    const res = extractRfpCandidates(html, "https://www.kentisd.org/purchasing/rfps");

    expect(res.candidates.length).toBe(2);
    expect(res.candidates[0].rfpNumber).toContain("270000000446");
    expect(res.candidates[0].dueDate).toBe("February 12, 2027");
    expect(res.candidates[0].documents).toHaveLength(0);
    expect(res.candidates[0].linksFound).toBe(false);
  });

  it("extracts East Noble E-Rate 470 PDFs and resolves relative URLs", () => {
    const html = loadHtmlFixture("east-noble-erate-docs.html");
    const res = extractRfpCandidates(
      html,
      "https://www.eastnoble.net/documents/legal-notices/request-for-proposals/287886"
    );

    expect(res.candidates).toHaveLength(2);
    expect(res.candidates[0].rfpNumber).toBe("470 270002080");
    expect(res.candidates[0].documents[0].url).toBe(
      "https://www.eastnoble.net/documents/rfp-cat1-fy2027-470-270002080.pdf"
    );
  });

  it("extracts DemandStar detail link and SIGMA VSS DOCX/ZIP documents", () => {
    const ds = extractRfpCandidates(
      loadHtmlFixture("demandstar-openbids.html"),
      "https://www.demandstar.com/agency"
    );
    expect(ds.candidates).toHaveLength(1);
    expect(ds.candidates[0].detailUrl).toBe("https://www.demandstar.com/app/bids/27-014/details");

    const vss = extractRfpCandidates(
      loadHtmlFixture("sigma-vss-listing.html"),
      "https://sigma.michigan.gov/vss"
    );
    expect(vss.candidates).toHaveLength(1);
    expect(vss.candidates[0].rfpNumber).toBe("ITB-2027-08");
    expect(vss.candidates[0].dueDate).toBe("2027-02-20");
    expect(vss.candidates[0].documents.map((d) => d.file_type)).toEqual(["docx", "zip"]);
  });

  it("detects JS-only SPA shells", () => {
    const res = extractRfpCandidates(
      '<html><body><div id="root"></div><script src="/app.js"></script></body></html>',
      "https://example.edu/bids"
    );
    expect(res.jsOnly).toBe(true);
    expect(res.candidates).toHaveLength(0);
  });

  it("refuses private and local URLs (SSRF protection)", async () => {
    expect(isPrivateOrLocalIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrLocalIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrLocalIp("192.168.1.10")).toBe(true);
    expect(isPrivateOrLocalIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrLocalIp("8.8.8.8")).toBe(false);

    await expect(validateSafePublicUrl("http://localhost:3000/test")).rejects.toThrow();
    await expect(validateSafePublicUrl("http://192.168.1.1/admin")).rejects.toThrow();
    await expect(validateSafePublicUrl("file:///etc/passwd")).rejects.toThrow();
  });
});
