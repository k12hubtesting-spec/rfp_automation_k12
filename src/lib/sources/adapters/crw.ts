import type { RfpDocumentLink } from "@/db/schema";
import { isSafeHttpUrl } from "@/lib/scraper/fetchSchoolPage";
import { extractLinksFromHtml } from "@/lib/scraper/extractRfpCandidates";
import { PoliteCrawlerClient } from "../http";
import type { NormalizedSourceListing, SourceAdapter, SourceFetchContext, SourceFetchResult } from "../types";

export const CRW_BASE_URL = "https://www.crwconsulting.com";
export const CRW_LISTING_URL = `${CRW_BASE_URL}/ifcb/`;

function stripHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCrwListingHtml(html: string, baseUrl = CRW_LISTING_URL): NormalizedSourceListing[] {
  const listings: NormalizedSourceListing[] = [];
  const tbodyMatch = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
  const scopeHtml = tbodyMatch?.[1] ?? html;

  const trMatches = scopeHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const tr of trMatches) {
    const rowHtml = tr[1];
    const hrefMatch = rowHtml.match(/href=["']([^"']*ifcb-detail\/([^"']+))["']/i);
    if (!hrefMatch?.[1]) continue;

    let detailUrl = "";
    try {
      detailUrl = new URL(hrefMatch[1], baseUrl).toString();
    } catch {
      continue;
    }

    const cells = Array.from(rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)).map((m) =>
      stripHtml(m[1])
    );

    const agency = cells[1] ?? "";
    const idRaw = cells[2] ?? "";
    const postedRaw = cells[3] ?? "";
    const closingRaw = cells[4] ?? "";

    const rfpNumber = idRaw.replace(/^IFCB\s*ID\s*:\s*/i, "").trim() || hrefMatch[2];
    const postedDate = postedRaw.replace(/^IFCB\s*Posted\s*:?\s*/i, "").trim();
    const dueDate = closingRaw.replace(/^IFCB\s*Closing\s*:?\s*/i, "").trim();

    if (!agency && !rfpNumber) continue;

    listings.push({
      source_key: "crw",
      external_id: rfpNumber,
      title: `${agency} - E-Rate IFCB ${rfpNumber}`.trim(),
      rfp_number: rfpNumber,
      agency,
      state: "",
      posted_date: postedDate,
      due_date: dueDate,
      status: "Open",
      description: "",
      detail_url: detailUrl,
      documents: [],
      raw: { cells },
    });
  }

  return listings;
}

export function parseCrwDetailHtml(
  html: string,
  detailUrl: string
): { state: string; description: string; documents: RfpDocumentLink[] } {
  const cleanText = stripHtml(
    html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
  );

  let state = "";
  const stateMatch = cleanText.match(/Applicant Address\s*:\s*[^,]+,\s*([A-Z]{2})\b/);
  if (stateMatch?.[1]) state = stateMatch[1];

  let description = "";
  const reqIdx = cleanText.indexOf("IFCB Requirements");
  if (reqIdx >= 0) {
    description = cleanText.slice(reqIdx, reqIdx + 800).trim();
  }

  const { documents } = extractLinksFromHtml(html, detailUrl);
  return { state, description, documents };
}

export class CrwAdapter implements SourceAdapter {
  key = "crw";

  constructor(private readonly clientFactory: (maxRequests: number) => PoliteCrawlerClient = (m) => new PoliteCrawlerClient({ maxRequests: m })) {}

  async fetchListings(ctx: SourceFetchContext): Promise<SourceFetchResult> {
    const client = this.clientFactory(ctx.maxRequests);
    const res = await client.request(CRW_LISTING_URL, { method: "GET" });
    if (!res.ok) {
      throw new Error(`CRW listing page returned HTTP ${res.status}`);
    }
    const html = await res.text();
    const listings = parseCrwListingHtml(html, CRW_LISTING_URL);

    let stoppedEarlyReason: string | undefined;
    for (const item of listings) {
      if (
        ctx.existingExternalIds.has(item.external_id) &&
        !ctx.missingDetailExternalIds?.has(item.external_id)
      ) {
        continue;
      }
      if (!client.hasBudget()) {
        stoppedEarlyReason = `Reached request cap (${ctx.maxRequests}) during CRW detail fetch`;
        break;
      }
      if (!(await isSafeHttpUrl(item.detail_url))) continue;

      try {
        const dRes = await client.request(item.detail_url, { method: "GET" });
        if (dRes.ok) {
          const dHtml = await dRes.text();
          const detail = parseCrwDetailHtml(dHtml, item.detail_url);
          if (detail.state) item.state = detail.state;
          if (detail.description) item.description = detail.description;
          if (detail.documents.length > 0) item.documents = detail.documents;
        }
      } catch {
        // Keep listing metadata if individual detail page fails
      }
    }

    return {
      listings,
      requestCount: client.totalRequests,
      stoppedEarlyReason,
    };
  }
}
