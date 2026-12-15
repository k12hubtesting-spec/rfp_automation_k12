import crypto from "crypto";
import { RfpDocumentLink } from "@/db/schema";

export interface ExtractedRfpCandidate {
  rfpKey: string;
  title: string;
  rfpNumber: string;
  dueDate: string;
  status: string;
  detailUrl: string;
  documents: RfpDocumentLink[];
  linksFound: boolean;
  surroundingText: string;
}

export interface ExtractRfpResult {
  jsOnly: boolean;
  candidates: ExtractedRfpCandidate[];
  visibleText: string;
}

const DOC_EXT_REGEX = /\.(pdf|docx?|xlsx?|zip|csv)(?:$|[?#])/i;
const RFP_KEYWORD_REGEX =
  /\b(rfp|rfq|itb|ifb|rfi|eus|bid|bids|proposal|proposals|solicitation|e-?rate|form\s*470|sigma\s*vss|addendum)\b/i;

const RFP_NUMBER_PATTERNS: RegExp[] = [
  /\b((?:RFP|RFQ|ITB|IFB|ITN|CSP|CMAR|BID|CC|EUS)(?:\/[A-Z]+)?(?:\s*#?\s*|[-–_])[A-Z0-9]{1,6}(?:[-–_][A-Z0-9]{2,8})+)\b/i,
  /\b(SIGMA\s*VSS\s*ID[:\s#]*\d{6,14})\b/i,
  /\b(470\s*#?\s*\d{6,12})\b/i,
  /\b(Bid\s*#?\s*\d{2,4}[-–_]\d{2,6})\b/i,
  /\b(RFP\s*#?\s*\d{2,4}[-–_]\d{2,6})\b/i,
];

const DUE_DATE_REGEX =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/i;

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "));
}

function resolveSafeHttpUrl(href: string, baseUrl: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(trimmed)) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function detectFileType(url: string, label: string): string | null {
  const match = url.match(DOC_EXT_REGEX);
  if (match) return match[1].toLowerCase();
  const labelMatch = label.match(/\b(pdf|docx?|xlsx?|zip)\b/i);
  if (labelMatch && /download|document|attachment|spec|addendum|packet/i.test(label + " " + url)) {
    return labelMatch[1].toLowerCase();
  }
  return null;
}

export function extractAnchors(blockHtml: string, baseUrl: string): Array<{ url: string; label: string }> {
  const anchors: Array<{ url: string; label: string }> = [];
  const regex = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(blockHtml)) !== null) {
    const url = resolveSafeHttpUrl(m[1], baseUrl);
    if (!url) continue;
    const label = stripTags(m[2]) || url;
    anchors.push({ url, label });
  }
  return anchors;
}

export function mergeDocuments(
  existing: RfpDocumentLink[] | null | undefined,
  incoming: RfpDocumentLink[] | null | undefined
): RfpDocumentLink[] {
  const result: RfpDocumentLink[] = [];
  const byUrl = new Map<string, number>();
  const nowIso = new Date().toISOString();

  for (const doc of existing ?? []) {
    if (!doc?.url) continue;
    const normUrl = doc.url.trim();
    if (!normUrl || byUrl.has(normUrl)) continue;
    byUrl.set(normUrl, result.length);
    result.push({ ...doc, url: normUrl });
  }

  for (const doc of incoming ?? []) {
    if (!doc?.url) continue;
    const normUrl = doc.url.trim();
    if (!normUrl) continue;
    const existingIdx = byUrl.get(normUrl);
    if (existingIdx !== undefined) {
      const prev = result[existingIdx];
      result[existingIdx] = {
        ...prev,
        label: doc.label && doc.label !== normUrl ? doc.label : prev.label,
        file_type: doc.file_type || prev.file_type,
        size: doc.size || prev.size,
        first_seen: prev.first_seen || doc.first_seen,
      };
    } else {
      byUrl.set(normUrl, result.length);
      result.push({
        ...doc,
        url: normUrl,
        first_seen: doc.first_seen || nowIso,
      });
    }
  }

  return result;
}

export function matchLinksToListing(
  anchors: Array<{ url: string; label: string }>,
  listing: { title: string; rfpNumber?: string }
): { documents: RfpDocumentLink[]; detailUrl: string } {
  const numNorm = (listing.rfpNumber || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const titleWords = (listing.title || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4);

  const documents: RfpDocumentLink[] = [];
  let detailUrl = "";

  for (const a of anchors) {
    const hay = `${a.label} ${a.url}`.toLowerCase();
    const hayCompact = hay.replace(/[^a-z0-9]/g, "");
    const matchesNumber = numNorm.length >= 4 && hayCompact.includes(numNorm);
    const matchingWords = titleWords.filter((w) => hay.includes(w));
    const matchesTitle = titleWords.length > 0 && matchingWords.length >= Math.min(2, titleWords.length);

    if (!matchesNumber && !matchesTitle) continue;

    const fileType = detectFileType(a.url, a.label);
    if (fileType) {
      if (!documents.some((d) => d.url === a.url)) {
        documents.push({ url: a.url, label: a.label, file_type: fileType });
      }
    } else if (!detailUrl) {
      detailUrl = a.url;
    }
  }

  return { documents, detailUrl };
}

function classifyAnchors(
  anchors: Array<{ url: string; label: string }>
): { documents: RfpDocumentLink[]; detailUrl: string } {
  const documents: RfpDocumentLink[] = [];
  let detailUrl = "";
  for (const a of anchors) {
    const fileType = detectFileType(a.url, a.label);
    if (fileType) {
      if (!documents.some((d) => d.url === a.url)) {
        documents.push({ url: a.url, label: a.label, file_type: fileType });
      }
    } else if (!detailUrl) {
      detailUrl = a.url;
    }
  }
  return { documents, detailUrl };
}

export function extractLinksFromHtml(
  html: string,
  baseUrl: string
): { documents: RfpDocumentLink[]; detailUrl: string } {
  if (!html || !baseUrl) return { documents: [], detailUrl: "" };
  return classifyAnchors(extractAnchors(html, baseUrl));
}

export function extractLinksFromMarkdown(
  markdown: string,
  baseUrl: string
): { documents: RfpDocumentLink[]; detailUrl: string } {
  if (!markdown || !baseUrl) return { documents: [], detailUrl: "" };
  const anchors: Array<{ url: string; label: string }> = [];
  const mdLinkRegex = /\[([^\]]*)\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdLinkRegex.exec(markdown)) !== null) {
    const url = resolveSafeHttpUrl(m[2], baseUrl);
    if (!url) continue;
    anchors.push({ url, label: m[1].trim() || url });
  }
  const bareUrlRegex = /https?:\/\/[^\s)>"']+/gi;
  while ((m = bareUrlRegex.exec(markdown)) !== null) {
    const url = resolveSafeHttpUrl(m[0].replace(/[.,;]+$/, ""), baseUrl);
    if (url && !anchors.some((a) => a.url === url)) {
      anchors.push({ url, label: url });
    }
  }
  return classifyAnchors(anchors);
}

export function extractRfpNumber(text: string): string {
  for (const pat of RFP_NUMBER_PATTERNS) {
    const m = text.match(pat);
    if (m) return m[1].trim();
  }
  return "";
}

export function extractDueDate(text: string): string {
  const m = text.match(DUE_DATE_REGEX);
  return m ? m[0].trim() : "";
}

export function inferStatus(text: string): string {
  if (/\b(awarded)\b/i.test(text)) return "awarded";
  if (/\b(cancel(?:ed|led))\b/i.test(text)) return "canceled";
  if (/\b(closed|expired)\b/i.test(text)) return "closed";
  return "open";
}

export function computeStableRfpKey(title: string, rfpNumber: string): string {
  if (rfpNumber) {
    return `num:${rfpNumber.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  }
  const normalizedTitle = title
    .toLowerCase()
    .replace(/\b(opens in new window|pdf|kb|mb|view details)\b/gi, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const hash = crypto.createHash("sha256").update(normalizedTitle).digest("hex").slice(0, 16);
  return `title:${hash}`;
}

export function extractRfpCandidates(html: string, sourcePageUrl: string): ExtractRfpResult {
  const cleanedHtml = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, "");

  const visibleText = stripTags(cleanedHtml);

  // Detect JS-only SPA shells (e.g., DemandStar / React root with minimal server-rendered text)
  const isSpaShell =
    visibleText.length < 220 &&
    (/id=["'](root|app|__next)["']/i.test(html) || /enable javascript/i.test(visibleText));

  if (isSpaShell) {
    return { jsOnly: true, candidates: [], visibleText };
  }

  // Extract candidate blocks from table rows, list items, articles, or card divs
  const blocks: string[] = [];
  const blockPatterns = [
    /<tr\b[\s\S]*?<\/tr>/gi,
    /<li\b[\s\S]*?<\/li>/gi,
    /<article\b[\s\S]*?<\/article>/gi,
  ];

  for (const pat of blockPatterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.exec(cleanedHtml)) !== null) {
      blocks.push(m[0]);
    }
  }

  // Fallback for pages using <div class="..."> or <p> blocks without tables/lists
  if (blocks.length === 0) {
    const divRegex = /<(?:div|p)\b[^>]*>[\s\S]{20,1200}?<\/(?:div|p)>/gi;
    let m: RegExpExecArray | null;
    while ((m = divRegex.exec(cleanedHtml)) !== null) {
      blocks.push(m[0]);
    }
  }

  // Also include standalone anchor tags whose text/href looks like an RFP or bid file,
  // in case the page has nav <li>s but puts RFPs inside <p> or <div> elements.
  const anchorRegex = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = anchorRegex.exec(cleanedHtml)) !== null) {
    const label = stripTags(am[2]);
    if (
      label.length >= 12 &&
      (RFP_KEYWORD_REGEX.test(label) || Boolean(extractRfpNumber(label))) &&
      !blocks.some((b) => b.includes(am![1]))
    ) {
      blocks.push(am[0]);
    }
  }

  const seenKeys = new Set<string>();
  const candidates: ExtractedRfpCandidate[] = [];

  for (const blockHtml of blocks) {
    const text = stripTags(blockHtml);
    if (text.length < 12 || text.length > 1500) continue;

    // Skip table header rows
    if (/^bid\s*#.*date\s*due$/i.test(text) || /^name\s+type\s+size$/i.test(text)) {
      continue;
    }

    const rfpNumber = extractRfpNumber(text);
    const hasKeyword = RFP_KEYWORD_REGEX.test(text);
    if (!hasKeyword && !rfpNumber) continue;

    const anchors = extractAnchors(blockHtml, sourcePageUrl);
    const documents: RfpDocumentLink[] = [];
    let detailUrl = "";

    for (const a of anchors) {
      const fileType = detectFileType(a.url, a.label);
      if (fileType) {
        if (!documents.some((d) => d.url === a.url)) {
          documents.push({ url: a.url, label: a.label, file_type: fileType });
        }
      } else if (
        !detailUrl &&
        (/view\s*details|bid|rfp|rfq|itb|solicitation|notice|open|more/i.test(a.label + " " + a.url) ||
          a.label.length > 10)
      ) {
        detailUrl = a.url;
      }
    }

    const dueDate = extractDueDate(text);
    const status = inferStatus(text);

    // Build concise title from text (strip trailing boilerplate)
    let title = text
      .replace(/\(opens in new window\)/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (title.length > 180) {
      title = title.slice(0, 177) + "...";
    }

    const rfpKey = computeStableRfpKey(title, rfpNumber);
    if (seenKeys.has(rfpKey)) continue;
    seenKeys.add(rfpKey);

    candidates.push({
      rfpKey,
      title,
      rfpNumber,
      dueDate,
      status,
      detailUrl,
      documents,
      linksFound: documents.length > 0 || Boolean(detailUrl),
      surroundingText: text,
    });
  }

  return { jsOnly: false, candidates, visibleText };
}
