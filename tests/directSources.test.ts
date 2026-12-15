import { describe, it, expect, vi } from "vitest";
import dns from "dns/promises";
import { parseNcEvpGridResponse, extractNcEvpDetailInfo } from "@/lib/sources/adapters/ncEvp";
import { parseCrwListingHtml, parseCrwDetailHtml } from "@/lib/sources/adapters/crw";
import { classifyEducationLevel, isEducationRelevant } from "@/lib/sources/educationFilter";
import {
  buildCrawlerUserAgent,
  isPathAllowedByRules,
  parseRobotsTxt,
  PoliteCrawlerClient,
} from "@/lib/sources/http";
import {
  checkSpfDkimHeaders,
  matchAllowedSender,
  sanitizeEmailHtml,
} from "@/lib/email/sanitize";
import { EMAIL_SOURCE_NOTICE, parseAlertEmail } from "@/lib/email/parseAlertEmail";

const ncEvpFixture = {
  ItemCount: 2,
  PageCount: 1,
  Records: [
    {
      Id: "5fc0a018-15f0-f111-84e7-001dd80072e8",
      Attributes: [
        { Name: "evp_solicitationid", DisplayValue: "5fc0a018-15f0-f111-84e7-001dd80072e8" },
        { Name: "evp_name", DisplayValue: "RFQ Design Services - Chatham Main Campus" },
        { Name: "evp_solicitationnbr", DisplayValue: "Doc2406999413" },
        { Name: "owningbusinessunit", DisplayValue: "Central Carolina Community College" },
        { Name: "evp_posteddate", DisplayValue: "12/9/2026" },
        { Name: "evp_opendate", DisplayValue: "1/19/2027 2:00 PM" },
        { Name: "statuscode", DisplayValue: "Open" },
      ],
    },
    {
      Id: "2e883ff3-19f4-f111-84e9-001dd80072e8",
      Attributes: [
        { Name: "evp_solicitationid", DisplayValue: "2e883ff3-19f4-f111-84e9-001dd80072e8" },
        { Name: "evp_name", DisplayValue: "OEM Automotive Repair Parts" },
        { Name: "evp_solicitationnbr", DisplayValue: "Doc2406999499" },
        { Name: "owningbusinessunit", DisplayValue: "NC Department of Transportation" },
        { Name: "evp_posteddate", DisplayValue: "12/8/2026" },
        { Name: "evp_opendate", DisplayValue: "1/25/2027 2:00 PM" },
        { Name: "statuscode", DisplayValue: "Open" },
      ],
    },
  ],
};

const crwListingHtml = `
<table><tbody>
  <tr>
    <td><a href="ifcb/ifcb-detail/NDE0Nw==">Click to view IFCB</a></td>
    <td>Hilldale School District 29</td>
    <td>IFCB ID: 270002495</td>
    <td>IFCB Posted October 22, 2026</td>
    <td>IFCB Closing December 9, 2026</td>
    <td>Question Closing November 4, 2026</td>
  </tr>
</tbody></table>`;

const crwDetailHtml = `
<div>Applicant Address : Muskogee, OK 74403</div>
<div>IFCB Requirements : Network switches and wireless access points for E-Rate Category 2.</div>
<a href="uploads/files/2026_C2_Bidding_Instructions59.pdf">Bidding Instructions</a>
<a href="uploads/files/E_Rate.xlsx">Worksheet</a>
`;

describe("Phase 1: Direct Sources, Polite Crawler & Email Alerts", () => {
  it("normalizes NC eVP JSON fixture and extracts detail documents", () => {
    const items = parseNcEvpGridResponse(ncEvpFixture);
    expect(items).toHaveLength(2);
    expect(items[0].source_key).toBe("nc_evp");
    expect(items[0].rfp_number).toBe("Doc2406999413");
    expect(items[0].agency).toBe("Central Carolina Community College");
    expect(items[0].detail_url).toContain("5fc0a018-15f0-f111-84e7-001dd80072e8");

    const detail = extractNcEvpDetailInfo(
      `<textarea id="evp_description">LEED Silver campus building RFQ</textarea>
       <a href="/files/rfq-packet.pdf">RFQ Packet</a>`,
      items[0].detail_url
    );
    expect(detail.description).toContain("LEED Silver");
    expect(detail.documents).toHaveLength(1);
    expect(detail.documents[0].url).toBe("https://evp.nc.gov/files/rfq-packet.pdf");
  });

  it("fails loudly when NC eVP response shape or required fields are missing", () => {
    expect(() => parseNcEvpGridResponse({ unexpected: true })).toThrow(/shape changed|invalid/i);
    expect(() =>
      parseNcEvpGridResponse({
        ItemCount: 1,
        PageCount: 1,
        Records: [
          {
            Id: "abc",
            Attributes: [{ Name: "evp_name", DisplayValue: "Test" }],
          },
        ],
      })
    ).toThrow(/missing expected field/i);
  });

  it("parses CRW HTML listing and detail documents without mirroring files", () => {
    const rows = parseCrwListingHtml(crwListingHtml, "https://www.crwconsulting.com/ifcb/");
    expect(rows).toHaveLength(1);
    expect(rows[0].external_id).toBe("270002495");
    expect(rows[0].agency).toBe("Hilldale School District 29");
    expect(rows[0].due_date).toBe("December 9, 2026");

    const detail = parseCrwDetailHtml(crwDetailHtml, "https://www.crwconsulting.com/ifcb/ifcb-detail/NDE0Nw==");
    expect(detail.state).toBe("OK");
    expect(detail.documents.map((d) => d.file_type)).toEqual(["pdf", "xlsx"]);
  });

  it("identifies education-relevant items and rejects non-education municipal/utility/state false positives", () => {
    const items = parseNcEvpGridResponse(ncEvpFixture);
    expect(isEducationRelevant(items[0])).toBe(true);
    expect(isEducationRelevant(items[1])).toBe(false);
    expect(isEducationRelevant({ title: "E-Rate Category 2 Switches", agency: "City Library" })).toBe(true);
    expect(isEducationRelevant({ agency: "TOWN OF CARY", title: "McCrimmon Parkway Signal Improvements near High School" })).toBe(false);
    expect(isEducationRelevant({ agency: "CAPE FEAR PUBLIC UTILITY AUTHORITY", title: "Manhole Repair near College Rd" })).toBe(false);
    expect(isEducationRelevant({ agency: "STATE OF NC - CONSTRUCTION OFFICE", title: "DEQ Marine Campus" })).toBe(false);

    expect(classifyEducationLevel({ agency: "PENDER COUNTY BOARD OF EDUCATION" })).toBe("k12");
    expect(classifyEducationLevel({ agency: "NORTH CAROLINA STATE UNIVERSITY" })).toBe("higher_ed");
    expect(classifyEducationLevel({ agency: "WAKE TECHNICAL COMMUNITY COLLEGE" })).toBe("higher_ed");
    expect(classifyEducationLevel({ agency: "CITY OF ASHEVILLE" })).toBe("other");
  });

  it("enforces >=2s per-host delay, User-Agent contact, and robots.txt rules", async () => {
    const dnsSpy = vi.spyOn(dns, "lookup").mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ] as unknown as Awaited<ReturnType<typeof dns.lookup>>);

    expect(buildCrawlerUserAgent("ops@example.com")).toContain("ops@example.com");

    const rules = parseRobotsTxt("User-agent: *\nDisallow: /private/\nDisallow: /*?*sort=\n");
    expect(isPathAllowedByRules("/solicitations/", rules)).toBe(true);
    expect(isPathAllowedByRules("/private/bids", rules)).toBe(false);
    expect(isPathAllowedByRules("/bids?sort=asc", rules)).toBe(false);

    const sleeps: number[] = [];
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/robots.txt")) {
        return new Response("User-agent: *\nDisallow: /private/\n", { status: 200 });
      }
      return new Response("ok", { status: 200 });
    });

    const client = new PoliteCrawlerClient({
      minDelayMs: 2000,
      maxRequests: 5,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      userAgentContact: "ops@example.com",
    });

    await client.request("https://example.com/public/1");
    await client.request("https://example.com/public/2");
    expect(sleeps.length).toBeGreaterThanOrEqual(1);
    expect(sleeps[0]).toBeGreaterThan(1500);

    await expect(client.request("https://example.com/private/secret")).rejects.toThrow(/robots\.txt/i);
    await expect(client.request("http://127.0.0.1/secret")).rejects.toThrow(/unsafe or private/i);
    dnsSpy.mockRestore();
  });

  it("enforces email sender allowlist, SPF/DKIM checks, HTML sanitization, and provisional parsing", () => {
    const rules = {
      demandstar: ["alerts@demandstar.com"],
      bidnet: ["noreply@bidnetdirect.com"],
    };
    expect(matchAllowedSender("DemandStar <alerts@demandstar.com>", rules)).toBe("demandstar");
    expect(matchAllowedSender("phish@evil.example", rules)).toBeNull();

    expect(checkSpfDkimHeaders({ "authentication-results": "mx; dkim=pass; spf=pass" })).toBe("pass");
    expect(checkSpfDkimHeaders({ "authentication-results": "mx; dkim=fail" })).toBe("fail");

    const sanitized = sanitizeEmailHtml(`<p onclick="alert(1)">Hello</p><script>evil()</script>`);
    expect(sanitized).not.toContain("<script>");
    expect(sanitized).not.toContain("onclick");

    const dsItems = parseAlertEmail({
      sourceKey: "demandstar",
      subject: "New Bid Match: Classroom Chromebooks",
      textBody:
        "Title: Classroom Chromebooks 2027\nBid Number: BID-2027-044\nAgency: Oakridge School District\nDue Date: 2027-02-15\nhttps://www.demandstar.com/app/bids/12345",
      htmlBody: "",
    });
    expect(dsItems[0].source_key).toBe("demandstar");
    expect(dsItems[0].external_id).toBe("BID-2027-044");
    expect(dsItems[0].documents).toEqual([]);
    expect(dsItems[0].source_notice).toBe(EMAIL_SOURCE_NOTICE);

    const bnItems = parseAlertEmail({
      sourceKey: "bidnet",
      subject: "BidNet Direct Daily Alert",
      textBody: "",
      htmlBody: `<p>Agency: Metro Unified School District</p><p>Title: Roof Replacement</p><p>Closing Date: 2027-03-01</p><a href="https://www.bidnetdirect.com/solicitation/998877">View Bid</a>`,
    });
    expect(bnItems[0].source_key).toBe("bidnet");
    expect(bnItems[0].external_id).toBe("998877");
    expect(bnItems[0].detail_url).toBe("https://www.bidnetdirect.com/solicitation/998877");
    expect(bnItems[0].source_notice).toBe(EMAIL_SOURCE_NOTICE);
  });
});
