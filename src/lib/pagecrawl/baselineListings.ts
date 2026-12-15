import { and, eq, inArray, or } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { RfpDocumentLink } from "@/db/schema";
import { classifyEducationLevel } from "@/lib/sources/educationFilter";
import { computeCanonicalRfpKey, resolveOrCreateAgency } from "@/lib/dedupe/service";
import { isProcurementPageSchool } from "@/lib/pagecrawl/contentState";
import { filterNoise } from "@/lib/pipeline/noiseFilter";
import { classifyDiff } from "@/lib/pipeline/classifier";
import { detectSupportingDocument } from "@/lib/pipeline/supportingDocs";
import {
  computeStableRfpKey,
  extractAnchors,
  extractDueDate,
  extractRfpCandidates,
  extractRfpNumber,
  matchLinksToListing,
  mergeDocuments,
} from "@/lib/scraper/extractRfpCandidates";
import { fetchSchoolPage } from "@/lib/scraper/fetchSchoolPage";

export interface BaselineSchoolInput {
  id: number;
  connectionId: number | null;
  name: string;
  pageUrl: string;
  labels: string[];
  isProcurementPage: boolean;
  rfpChangeCount?: number;
}

export interface BaselineSchoolResult {
  schoolId: number;
  schoolName: string;
  listingsExtracted: number;
  inserted: number;
  updated: number;
  markedGone: number;
  withNumber: number;
  withDueDate: number;
  withDocuments: number;
  htmlFetchOk: boolean;
  error?: string;
}

export interface BaselineCandidate {
  title: string;
  rfpNumber: string;
  dueDate: string;
  detailUrl: string;
  documents: RfpDocumentLink[];
}

export function extractBaselineCandidatesFromText(
  contents: string,
  schoolName: string,
  isProcurementPage: boolean
): BaselineCandidate[] {
  const lines = contents
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 6);
  if (lines.length === 0) return [];

  const noise = filterNoise({
    page_id: "",
    school_name: schoolName,
    page_url: "",
    pagecrawl_link: "",
    labels: [],
    added_lines: lines,
    removed_lines: [],
    edited_lines: [],
    context: "",
    detected_at: new Date().toISOString(),
  });
  const candidates: BaselineCandidate[] = [];
  const seenKeys = new Set<string>();

  for (const line of noise.survivingLines) {
    // Skip obvious navigation / breadcrumb / category-only header lines
    if (
      /^(home|menu|skip to|search|login|contact|about|required postings|rfp'?s)$/i.test(line) ||
      (/\brequired postings\b|»/i.test(line) && !extractRfpNumber(line))
    ) {
      continue;
    }
    const rfpNumber = extractRfpNumber(line);
    const dueDate = extractDueDate(line);
    if (
      !rfpNumber &&
      !dueDate &&
      line.split(/\s+/).length <= 4 &&
      (/^(?:solicitations?|current|open|closed|past|view|all|non-?construction|construction)\b.*\bbids?$/i.test(line) ||
        /^(?:bids?|proposals?|rfps?)\s*(?:&|and)?\s*(?:proposals?|rfps?|contracts?)?$/i.test(line))
    ) {
      continue;
    }
    const hasProcWord =
      /\b(rfp|rfq|itb|ifb|rfi|itn|csp|cmar|bid|bids|proposal|solicitation|e-?rate|form\s*470)\b/i.test(
        line
      );

    if (!rfpNumber && !(hasProcWord && line.split(/\s+/).length >= 3)) {
      if (!isProcurementPage || !dueDate || line.split(/\s+/).length < 4) {
        continue;
      }
    }

    // Supporting documents (Q&A, Addendum, etc.) attach to parent RFP rather than creating a standalone RFP
    if (detectSupportingDocument(line).isSupporting) {
      continue;
    }

    const title = line.length > 180 ? line.slice(0, 177) + "..." : line;
    const key = computeStableRfpKey(title, rfpNumber);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    candidates.push({
      title,
      rfpNumber,
      dueDate,
      detailUrl: "",
      documents: [],
    });
  }

  return candidates;
}

export async function baselineSchoolListings(
  school: BaselineSchoolInput,
  contents: string,
  opts: { allowGemini?: boolean; fetchHtml?: boolean } = {}
): Promise<BaselineSchoolResult> {
  const db = getDb();
  const isProcPage =
    school.isProcurementPage ||
    isProcurementPageSchool(
      { name: school.name, pageUrl: school.pageUrl, labels: school.labels },
      school.rfpChangeCount ?? 0
    );

  const candidates = extractBaselineCandidatesFromText(contents, school.name, isProcPage);

  // Optional Gemini pass ONLY when explicitly requested and deterministic extraction found nothing
  if (opts.allowGemini && candidates.length === 0 && contents.trim().length > 0) {
    const rawLines = contents.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const lines = filterNoise({
      page_id: "",
      school_name: school.name,
      page_url: school.pageUrl,
      pagecrawl_link: "",
      labels: school.labels,
      added_lines: rawLines,
      removed_lines: [],
      edited_lines: [],
      context: "",
      detected_at: new Date().toISOString(),
    }).survivingLines;
    if (lines.length > 0) {
      const classified = await classifyDiff(
        {
          page_id: "",
          school_name: school.name,
          page_url: school.pageUrl,
          pagecrawl_link: "",
          labels: school.labels,
          added_lines: lines.slice(0, 60),
          removed_lines: [],
          edited_lines: [],
          context: "",
          full_contents: contents,
          detected_at: new Date().toISOString(),
        },
        lines.slice(0, 60),
        undefined,
        { callerType: "backfill", deterministicOnly: false, isProcurementPage: isProcPage }
      );
      for (const item of classified.items) {
        if (!item.is_rfp_change || item.change_type === "not_relevant") continue;
        if (detectSupportingDocument(item.rfp_title).isSupporting) continue;
        if (!item.rfp_title.trim() && !item.rfp_id.trim()) continue;
        const key = computeStableRfpKey(item.rfp_title, item.rfp_id);
        if (!candidates.some((c) => computeStableRfpKey(c.title, c.rfpNumber) === key)) {
          candidates.push({
            title: item.rfp_title || item.rfp_id,
            rfpNumber: item.rfp_id || "",
            dueDate: item.due_date || "",
            detailUrl: "",
            documents: [],
          });
        }
      }
    }
  }

  let htmlFetchOk = false;
  let pageAnchors: Array<{ url: string; label: string }> = [];
  if (opts.fetchHtml !== false && school.pageUrl && /^https?:\/\//i.test(school.pageUrl)) {
    const fetchRes = await fetchSchoolPage(school.pageUrl);
    if (fetchRes.ok) {
      htmlFetchOk = true;
      pageAnchors = extractAnchors(fetchRes.html, fetchRes.finalUrl);
      const htmlExtracted = extractRfpCandidates(fetchRes.html, fetchRes.finalUrl);
      if (!htmlExtracted.jsOnly) {
        for (const hc of htmlExtracted.candidates) {
          if (detectSupportingDocument(hc.title).isSupporting) {
            // Attach supporting doc link to matching parent candidate by RFP number
            if (hc.rfpNumber && hc.documents.length > 0) {
              const normNum = hc.rfpNumber.toLowerCase().replace(/[^a-z0-9]/g, "");
              const parent = candidates.find(
                (c) =>
                  c.rfpNumber &&
                  c.rfpNumber.toLowerCase().replace(/[^a-z0-9]/g, "") === normNum
              );
              if (parent) {
                parent.documents = mergeDocuments(parent.documents, hc.documents);
              }
            }
            continue;
          }
          const hKey = computeStableRfpKey(hc.title, hc.rfpNumber);
          const existingCand = candidates.find(
            (c) => computeStableRfpKey(c.title, c.rfpNumber) === hKey
          );
          if (existingCand) {
            existingCand.documents = mergeDocuments(existingCand.documents, hc.documents);
            if (!existingCand.detailUrl && hc.detailUrl) existingCand.detailUrl = hc.detailUrl;
            if (!existingCand.dueDate && hc.dueDate) existingCand.dueDate = hc.dueDate;
            if (!existingCand.rfpNumber && hc.rfpNumber) existingCand.rfpNumber = hc.rfpNumber;
          } else {
            candidates.push({
              title: hc.title,
              rfpNumber: hc.rfpNumber,
              dueDate: hc.dueDate,
              detailUrl: hc.detailUrl,
              documents: hc.documents,
            });
          }
        }
      }
    }
  }

  // Enrich any candidate missing docs/detailUrl from pageAnchors
  if (pageAnchors.length > 0) {
    for (const c of candidates) {
      const matched = matchLinksToListing(pageAnchors, { title: c.title, rfpNumber: c.rfpNumber });
      if (matched.documents.length > 0) {
        c.documents = mergeDocuments(c.documents, matched.documents);
      }
      if (!c.detailUrl && matched.detailUrl) {
        c.detailUrl = matched.detailUrl;
      }
    }
  }

  const { agencyId } = await resolveOrCreateAgency({
    name: school.name,
    pageUrl: school.pageUrl,
    sourceKey: "pagecrawl",
  });

  const seenRfpIds: number[] = [];
  let inserted = 0;
  let updated = 0;
  let withNumber = 0;
  let withDueDate = 0;
  let withDocuments = 0;

  for (const cand of candidates) {
    if (cand.rfpNumber) withNumber++;
    if (cand.dueDate) withDueDate++;
    if (cand.documents.length > 0) withDocuments++;

    const rfpKey = computeStableRfpKey(cand.title, cand.rfpNumber);
    const cKey = computeCanonicalRfpKey(agencyId, cand.rfpNumber, cand.title, cand.dueDate);
    const eduLevel = classifyEducationLevel({ agency: school.name, title: cand.title });

    const [prev] = await db
      .select()
      .from(schema.rfps)
      .where(
        or(
          and(eq(schema.rfps.schoolId, school.id), eq(schema.rfps.rfpKey, rfpKey)),
          eq(schema.rfps.canonicalKey, cKey)
        )
      )
      .limit(1);

    if (prev) {
      const nextStatus =
        prev.status === "no longer on page"
          ? prev.isBaseline
            ? "existing"
            : "open"
          : prev.status;
      const mergedDocs = mergeDocuments(prev.documents ?? [], cand.documents);
      await db
        .update(schema.rfps)
        .set({
          agency: prev.agency || school.name,
          agencyId: prev.agencyId ?? agencyId,
          educationLevel: eduLevel,
          rfpNumber: prev.rfpNumber || cand.rfpNumber || "",
          dueDate: prev.dueDate || cand.dueDate || "",
          status: nextStatus,
          detailUrl: prev.detailUrl || cand.detailUrl || "",
          documents: mergedDocs,
          linksFound: prev.linksFound || mergedDocs.length > 0 || Boolean(cand.detailUrl),
          lastSeenAt: new Date(),
        })
        .where(eq(schema.rfps.id, prev.id));
      seenRfpIds.push(prev.id);
      updated++;
    } else {
      const [insertedRow] = await db
        .insert(schema.rfps)
        .values({
          connectionId: school.connectionId,
          schoolId: school.id,
          agencyId,
          agency: school.name,
          educationLevel: eduLevel,
          canonicalKey: cKey,
          rfpKey,
          title: cand.title,
          rfpNumber: cand.rfpNumber,
          dueDate: cand.dueDate,
          status: "existing",
          isBaseline: true,
          detailUrl: cand.detailUrl,
          documents: cand.documents,
          sourcePageUrl: school.pageUrl,
          linksFound: cand.documents.length > 0 || Boolean(cand.detailUrl),
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        })
        .onConflictDoNothing()
        .returning({ id: schema.rfps.id });
      if (insertedRow) {
        seenRfpIds.push(insertedRow.id);
        inserted++;
      }
    }
  }

  // Mark baseline listings that disappeared from the page as "no longer on page" (never delete)
  let markedGone = 0;
  if (contents.trim().length > 0) {
    const existingBaselines = await db
      .select({ id: schema.rfps.id, status: schema.rfps.status })
      .from(schema.rfps)
      .where(
        and(
          eq(schema.rfps.schoolId, school.id),
          eq(schema.rfps.isBaseline, true)
        )
      );
    const toMarkGone = existingBaselines
      .filter((r) => !seenRfpIds.includes(r.id) && r.status !== "no longer on page")
      .map((r) => r.id);
    if (toMarkGone.length > 0) {
      await db
        .update(schema.rfps)
        .set({ status: "no longer on page", lastSeenAt: new Date() })
        .where(inArray(schema.rfps.id, toMarkGone));
      markedGone = toMarkGone.length;
    }
  }

  return {
    schoolId: school.id,
    schoolName: school.name,
    listingsExtracted: candidates.length,
    inserted,
    updated,
    markedGone,
    withNumber,
    withDueDate,
    withDocuments,
    htmlFetchOk,
  };
}
