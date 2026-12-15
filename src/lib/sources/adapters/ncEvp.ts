import { z } from "zod";
import type { RfpDocumentLink } from "@/db/schema";
import { isSafeHttpUrl } from "@/lib/scraper/fetchSchoolPage";
import { extractLinksFromHtml, mergeDocuments } from "@/lib/scraper/extractRfpCandidates";
import { isEducationRelevant } from "../educationFilter";
import { PoliteCrawlerClient } from "../http";
import type { NormalizedSourceListing, SourceAdapter, SourceFetchContext, SourceFetchResult } from "../types";

export const NC_EVP_BASE_URL = "https://evp.nc.gov";
export const NC_EVP_LISTING_URL = `${NC_EVP_BASE_URL}/solicitations/`;
export const NC_EVP_GRID_URL = `${NC_EVP_BASE_URL}/_services/entity-grid-data.json/863ea987-6d3e-ed11-9daf-001dd805ec0b`;
export const NC_EVP_TOKEN_URL = `${NC_EVP_BASE_URL}/_layout/tokenhtml`;
export const NC_EVP_NOTES_URL = `${NC_EVP_BASE_URL}/_services/entity-notes/863ea987-6d3e-ed11-9daf-001dd805ec0b`;

const ncEvpAttrSchema = z.object({
  Name: z.string(),
  DisplayValue: z.unknown().optional(),
  Value: z.unknown().optional(),
});

const ncEvpRecordSchema = z.object({
  Id: z.string().min(1),
  Attributes: z.array(ncEvpAttrSchema).min(1),
});

export const ncEvpGridResponseSchema = z.object({
  ItemCount: z.number(),
  PageCount: z.number(),
  Records: z.array(ncEvpRecordSchema),
});

const REQUIRED_FIELDS = [
  "evp_name",
  "evp_solicitationnbr",
  "owningbusinessunit",
  "evp_posteddate",
] as const;

export function parseNcEvpGridResponse(rawJson: unknown): NormalizedSourceListing[] {
  const parsed = ncEvpGridResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new Error(
      `NC eVP grid response shape changed or invalid: ${parsed.error.issues.map((i) => i.message).join("; ")}`
    );
  }

  return parsed.data.Records.map((rec) => {
    const attrMap = new Map<string, string>();
    for (const a of rec.Attributes) {
      const val =
        typeof a.DisplayValue === "string"
          ? a.DisplayValue
          : a.DisplayValue != null
            ? String(a.DisplayValue)
            : typeof a.Value === "string"
              ? a.Value
              : a.Value != null
                ? String(a.Value)
                : "";
      attrMap.set(a.Name, val.trim());
    }

    for (const req of REQUIRED_FIELDS) {
      if (!attrMap.has(req)) {
        throw new Error(`NC eVP record ${rec.Id} is missing expected field "${req}"`);
      }
    }

    const externalId = attrMap.get("evp_solicitationid") || rec.Id;
    const title = attrMap.get("evp_name") || "(Untitled Solicitation)";
    const rfpNumber = attrMap.get("evp_solicitationnbr") || "";
    const agency = attrMap.get("owningbusinessunit") || "";
    const postedDate = attrMap.get("evp_posteddate") || "";
    const dueDate = attrMap.get("evp_opendate") || "";
    const status = attrMap.get("statuscode") || attrMap.get("statecode") || "Open";
    const description = attrMap.get("evp_description") || "";

    return {
      source_key: "nc_evp",
      external_id: externalId,
      title,
      rfp_number: rfpNumber,
      agency,
      state: "NC",
      posted_date: postedDate,
      due_date: dueDate,
      status,
      description,
      detail_url: `${NC_EVP_BASE_URL}/solicitations/details/?id=${encodeURIComponent(externalId)}`,
      documents: [],
      raw: Object.fromEntries(attrMap.entries()),
    };
  });
}

function parsePostedDateMs(dateStr: string): number | null {
  if (!dateStr) return null;
  const ts = Date.parse(dateStr);
  return Number.isNaN(ts) ? null : ts;
}

export function extractNcEvpNotesConfig(
  html: string,
  externalId: string
): { notesUrl: string; regarding: Record<string, unknown> } {
  const divMatch = html.match(/<div[^>]*class="[^"]*entity-notes[^"]*"[^>]*>/i)?.[0] || "";
  const urlMatch = divMatch.match(/data-url-get="([^"]+)"/i);
  const targetMatch = divMatch.match(/data-(?:target|regarding)="([^"]+)"/i);

  const notesPath = urlMatch?.[1]?.trim() || "/_services/entity-notes/863ea987-6d3e-ed11-9daf-001dd805ec0b";
  const notesUrl = notesPath.startsWith("http")
    ? notesPath
    : new URL(notesPath, NC_EVP_BASE_URL).toString();

  let regarding: Record<string, unknown> = {
    Id: externalId,
    LogicalName: "evp_solicitation",
    Name: null,
    KeyAttributes: [],
    RowVersion: null,
  };
  if (targetMatch?.[1]) {
    try {
      const decoded = targetMatch[1]
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'");
      const parsed = JSON.parse(decoded) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && parsed.Id) {
        regarding = parsed;
      }
    } catch {
      // keep default regarding
    }
  }

  return { notesUrl, regarding };
}

function inferNcEvpFileType(fileName: string, contentType: string): string {
  const extMatch = fileName.match(/\.([a-z0-9]{2,5})$/i);
  if (extMatch) return extMatch[1].toLowerCase();
  const ct = (contentType || "").toLowerCase();
  if (ct.includes("pdf")) return "pdf";
  if (ct.includes("word")) return "docx";
  if (ct.includes("sheet") || ct.includes("excel")) return "xlsx";
  if (ct.includes("zip")) return "zip";
  return "file";
}

export function parseNcEvpEntityNotesResponse(
  rawJson: unknown,
  detailUrl: string,
  baseUrl = NC_EVP_BASE_URL
): RfpDocumentLink[] {
  if (!rawJson || typeof rawJson !== "object") return [];
  const records = (rawJson as { Records?: unknown[] }).Records;
  if (!Array.isArray(records)) return [];

  const docs: RfpDocumentLink[] = [];
  for (const rec of records) {
    if (!rec || typeof rec !== "object") continue;
    const r = rec as Record<string, unknown>;
    const hasAttachment = Boolean(r.HasAttachment) || Boolean(r.AttachmentUrl) || Boolean(r.AttachmentFileName);
    if (!hasAttachment) continue;

    const rawUrl =
      typeof r.AttachmentUrl === "string" && r.AttachmentUrl.trim()
        ? r.AttachmentUrl.trim()
        : typeof r.AttachmentUrlWithTimeStamp === "string" && r.AttachmentUrlWithTimeStamp.trim()
          ? r.AttachmentUrlWithTimeStamp.trim()
          : "";
    let resolvedUrl = detailUrl;
    if (rawUrl) {
      try {
        resolvedUrl = new URL(rawUrl, baseUrl).toString();
      } catch {
        resolvedUrl = detailUrl;
      }
    }

    const fileName =
      typeof r.AttachmentFileName === "string" && r.AttachmentFileName.trim()
        ? r.AttachmentFileName.trim()
        : typeof r.Subject === "string" && r.Subject.trim()
          ? r.Subject.trim()
          : "Solicitation Attachment";
    const size =
      typeof r.AttachmentSizeDisplay === "string" && r.AttachmentSizeDisplay.trim()
        ? r.AttachmentSizeDisplay.trim()
        : undefined;
    const contentType = typeof r.AttachmentContentType === "string" ? r.AttachmentContentType : "";
    const fileType = inferNcEvpFileType(fileName, contentType);

    if (!docs.some((d) => d.url === resolvedUrl && d.label === fileName)) {
      docs.push({
        url: resolvedUrl,
        label: fileName,
        file_type: fileType,
        ...(size ? { size } : {}),
      });
    }
  }
  return docs;
}

export function extractNcEvpDetailInfo(
  html: string,
  detailUrl: string
): { description: string; documents: RfpDocumentLink[] } {
  let description = "";
  const descMatch = html.match(/<textarea[^>]*id="evp_description"[^>]*>([\s\S]*?)<\/textarea>/i);
  if (descMatch?.[1]) {
    description = descMatch[1]
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/\s+/g, " ")
      .trim();
  }

  const { documents } = extractLinksFromHtml(html, detailUrl);
  return { description, documents };
}

export class NcEvpAdapter implements SourceAdapter {
  key = "nc_evp";

  constructor(private readonly clientFactory: (maxRequests: number) => PoliteCrawlerClient = (m) => new PoliteCrawlerClient({ maxRequests: m })) {}

  async fetchListings(ctx: SourceFetchContext): Promise<SourceFetchResult> {
    const client = this.clientFactory(ctx.maxRequests);
    const cookieJar: string[] = [];

    const mergeCookies = (res: Response) => {
      const setCookie = res.headers.get("set-cookie");
      if (!setCookie) return;
      for (const part of setCookie.split(/,(?=[^;]+=[^;]+)/)) {
        const kv = part.split(";")[0]?.trim();
        if (kv) {
          const name = kv.split("=")[0];
          const idx = cookieJar.findIndex((c) => c.startsWith(`${name}=`));
          if (idx >= 0) cookieJar[idx] = kv;
          else cookieJar.push(kv);
        }
      }
    };

    const listingRes = await client.request(NC_EVP_LISTING_URL, { method: "GET" });
    if (!listingRes.ok) {
      throw new Error(`NC eVP listing page returned HTTP ${listingRes.status}`);
    }
    mergeCookies(listingRes);
    const listingHtml = await listingRes.text();

    const layoutMatch = listingHtml.match(/data-view-layouts="([^"]+)"/);
    if (!layoutMatch?.[1]) {
      throw new Error("NC eVP listing HTML missing data-view-layouts configuration");
    }
    const layouts = JSON.parse(Buffer.from(layoutMatch[1], "base64").toString("utf8")) as Array<{
      Base64SecureConfiguration?: string;
    }>;
    const base64Config = layouts[0]?.Base64SecureConfiguration;
    if (!base64Config) {
      throw new Error("NC eVP data-view-layouts missing Base64SecureConfiguration");
    }

    const tokenRes = await client.request(NC_EVP_TOKEN_URL, {
      method: "GET",
      headers: cookieJar.length ? { Cookie: cookieJar.join("; ") } : {},
    });
    if (!tokenRes.ok) {
      throw new Error(`NC eVP token endpoint returned HTTP ${tokenRes.status}`);
    }
    mergeCookies(tokenRes);
    const tokenHtml = await tokenRes.text();
    const tokenMatch = tokenHtml.match(/value="([^"]+)"/);
    if (!tokenMatch?.[1]) {
      throw new Error("NC eVP tokenhtml response missing __RequestVerificationToken");
    }
    const antiForgeryToken = tokenMatch[1];

    const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
    const allListings: NormalizedSourceListing[] = [];
    let stoppedEarlyReason: string | undefined;

    const fetchDetailAndAttachments = async (
      detailUrl: string,
      extId: string
    ): Promise<{ description: string; documents: RfpDocumentLink[] } | null> => {
      const detailRes = await client.request(detailUrl, {
        method: "GET",
        headers: cookieJar.length ? { Cookie: cookieJar.join("; ") } : {},
      });
      if (!detailRes.ok) return null;
      mergeCookies(detailRes);
      const detailHtml = await detailRes.text();
      const detailInfo = extractNcEvpDetailInfo(detailHtml, detailUrl);
      let docs = detailInfo.documents;

      if (client.hasBudget()) {
        const { notesUrl, regarding } = extractNcEvpNotesConfig(detailHtml, extId);
        if (await isSafeHttpUrl(notesUrl)) {
          try {
            const notesRes = await client.request(notesUrl, {
              method: "POST",
              headers: {
                "Content-Type": "application/json; charset=UTF-8",
                Accept: "application/json, text/javascript, */*; q=0.01",
                "X-Requested-With": "XMLHttpRequest",
                __RequestVerificationToken: antiForgeryToken,
                Referer: detailUrl,
                ...(cookieJar.length ? { Cookie: cookieJar.join("; ") } : {}),
              },
              body: JSON.stringify({
                regarding,
                orders: [{ Attribute: "createdon", Direction: "Descending" }],
                page: 1,
                pageSize: 20,
              }),
            });
            if (notesRes.ok) {
              const notesJson = await notesRes.json();
              const notesDocs = parseNcEvpEntityNotesResponse(notesJson, detailUrl);
              docs = mergeDocuments(docs, notesDocs);
            }
          } catch {
            // Keep HTML-extracted docs even if entity-notes fails
          }
        }
      }

      return { description: detailInfo.description, documents: docs };
    };

    for (let page = 1; page <= 10; page++) {
      if (!client.hasBudget()) {
        stoppedEarlyReason = `Reached request cap (${ctx.maxRequests}) during grid paging`;
        break;
      }

      const gridRes = await client.request(NC_EVP_GRID_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          "__RequestVerificationToken": antiForgeryToken,
          ...(cookieJar.length ? { Cookie: cookieJar.join("; ") } : {}),
        },
        body: JSON.stringify({
          base64SecureConfiguration: base64Config,
          sortExpression: "evp_posteddate DESC",
          search: "",
          page,
          pageSize: 50,
          filter: "",
          metaFilter: "",
        }),
      });

      if (!gridRes.ok) {
        throw new Error(`NC eVP entity-grid-data.json returned HTTP ${gridRes.status}`);
      }

      const rawJson = await gridRes.json();
      const pageItems = parseNcEvpGridResponse(rawJson);
      if (pageItems.length === 0) {
        stoppedEarlyReason = "Empty grid page";
        break;
      }

      let hitKnownId = false;
      let olderCount = 0;

      for (const item of pageItems) {
        if (!ctx.isFirstBackfill && ctx.existingExternalIds.has(item.external_id)) {
          hitKnownId = true;
          continue;
        }
        const postedMs = parsePostedDateMs(item.posted_date);
        if (postedMs !== null && postedMs < cutoffMs) {
          olderCount++;
          continue;
        }
        allListings.push(item);
      }

      if (hitKnownId) {
        stoppedEarlyReason = "Reached already-known solicitation IDs";
        break;
      }
      if (olderCount === pageItems.length) {
        stoppedEarlyReason = "Reached 14-day window cutoff";
        break;
      }
    }

    // Fetch detail pages & attachments for ALL new listings first (education-relevant prioritized)
    const prioritizedNew = [
      ...allListings.filter((item) => isEducationRelevant(item)),
      ...allListings.filter((item) => !isEducationRelevant(item)),
    ];
    const fetchedIds = new Set<string>();
    for (const item of prioritizedNew) {
      if (!client.hasBudget()) {
        stoppedEarlyReason = stoppedEarlyReason ?? `Reached request cap (${ctx.maxRequests}) during detail fetch`;
        break;
      }
      if (!(await isSafeHttpUrl(item.detail_url))) continue;
      fetchedIds.add(item.external_id);

      try {
        const detailInfo = await fetchDetailAndAttachments(item.detail_url, item.external_id);
        if (detailInfo) {
          if (detailInfo.description && detailInfo.description.length > item.description.length) {
            item.description = detailInfo.description;
          }
          if (detailInfo.documents.length > 0) {
            item.documents = mergeDocuments(item.documents, detailInfo.documents);
          }
        }
      } catch {
        // Keep listing metadata even if an individual detail page fails
      }
    }

    // With remaining budget, backfill recent existing records missing documents/details
    if (ctx.missingDetailExternalIds && ctx.missingDetailExternalIds.size > 0) {
      for (const extId of ctx.missingDetailExternalIds) {
        if (fetchedIds.has(extId)) continue;
        if (!client.hasBudget()) {
          stoppedEarlyReason = stoppedEarlyReason ?? `Reached request cap (${ctx.maxRequests}) while backfilling missing details`;
          break;
        }
        const detailUrl = `${NC_EVP_BASE_URL}/solicitations/details/?id=${encodeURIComponent(extId)}`;
        if (!(await isSafeHttpUrl(detailUrl))) continue;
        try {
          const detailInfo = await fetchDetailAndAttachments(detailUrl, extId);
          if (detailInfo && (detailInfo.documents.length > 0 || detailInfo.description)) {
            allListings.push({
              source_key: "nc_evp",
              external_id: extId,
              title: "",
              rfp_number: "",
              agency: "",
              state: "NC",
              posted_date: "",
              due_date: "",
              status: "",
              description: detailInfo.description || "Detail checked (no description text)",
              detail_url: detailUrl,
              documents: detailInfo.documents,
              raw: { detailBackfill: true },
            });
          }
        } catch {
          // continue to next missing detail
        }
      }
    }

    return {
      listings: allListings,
      requestCount: client.totalRequests,
      stoppedEarlyReason,
    };
  }
}
