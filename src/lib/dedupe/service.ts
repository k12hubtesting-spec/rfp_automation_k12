import { and, eq, ne } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { RfpDocumentLink } from "@/db/schema";
import {
  computeCanonicalRfpKey,
  diceSimilarity,
  extractDomain,
  levenshteinDistance,
  normalizeAgencyName,
  normalizeDueDate,
  normalizeRfpNumber,
  normalizeTitle,
} from "./normalize";

export async function resolveOrCreateAgency(opts: {
  name: string;
  state?: string;
  pageUrl?: string;
  sourceKey?: string;
}): Promise<{ agencyId: number; matchedBy: "exact" | "alias" | "fuzzy" | "created" }> {
  const db = getDb();
  const cleanName = opts.name.trim() || "Unknown Agency";
  const norm = normalizeAgencyName(cleanName) || cleanName.toLowerCase();
  const domain = extractDomain(opts.pageUrl ?? "");
  const state = (opts.state ?? "").trim().toUpperCase();

  // 1. Exact canonical normalized_name match
  const [exact] = await db
    .select()
    .from(schema.agencies)
    .where(eq(schema.agencies.normalizedName, norm))
    .limit(1);
  if (exact) {
    return { agencyId: exact.id, matchedBy: "exact" };
  }

  // 2. Exact alias match
  const [alias] = await db
    .select()
    .from(schema.agencyAliases)
    .where(eq(schema.agencyAliases.normalizedAlias, norm))
    .limit(1);
  if (alias) {
    return { agencyId: alias.agencyId, matchedBy: "alias" };
  }

  // 3. Conservative fuzzy match: similarity >= 0.86 AND (same domain OR (both have same state))
  const candidates = await db.select().from(schema.agencies);
  for (const cand of candidates) {
    const sim = diceSimilarity(norm, cand.normalizedName);
    const sameDomain = Boolean(domain && cand.domain && domain === cand.domain);
    const sameState = Boolean(state && cand.state && state === cand.state);
    if ((sim >= 0.86 && (sameDomain || sameState)) || (sameDomain && sim >= 0.72)) {
      await db
        .insert(schema.agencyAliases)
        .values({
          agencyId: cand.id,
          aliasName: cleanName,
          normalizedAlias: norm,
          sourceKey: opts.sourceKey ?? "pagecrawl",
        })
        .onConflictDoNothing();
      return { agencyId: cand.id, matchedBy: "fuzzy" };
    }
  }

  // 4. Create new canonical agency
  const [created] = await db
    .insert(schema.agencies)
    .values({
      canonicalName: cleanName,
      normalizedName: norm,
      state,
      type: /school|district|isd|usd|academy|esd/i.test(cleanName) ? "school_district" : "public_agency",
      pageUrl: opts.pageUrl ?? "",
      domain,
    })
    .onConflictDoNothing({ target: schema.agencies.normalizedName })
    .returning({ id: schema.agencies.id });

  if (created) {
    return { agencyId: created.id, matchedBy: "created" };
  }

  const [fallback] = await db
    .select({ id: schema.agencies.id })
    .from(schema.agencies)
    .where(eq(schema.agencies.normalizedName, norm))
    .limit(1);
  return { agencyId: fallback.id, matchedBy: "exact" };
}

export function isRevisionOrSuffixMatch(numA: string, numB: string): string | null {
  if (!numA || !numB) return null;
  if (numA === numB) return "Same normalized RFP number";

  const [shorter, longer] = numA.length <= numB.length ? [numA, numB] : [numB, numA];
  if (shorter.length >= 6 && longer.startsWith(shorter)) {
    const suffix = longer.slice(shorter.length);
    if (/^(?:[1-9]|R\d*|REV\d*|REBID|ADD\d*|AMD\d*|[A-C])$/i.test(suffix)) {
      return `Revision/suffix variant (${shorter} vs ${longer})`;
    }
  }
  return null;
}

export async function flagPossibleDuplicatesForRfp(rfpId: number): Promise<number> {
  const db = getDb();
  const [target] = await db.select().from(schema.rfps).where(eq(schema.rfps.id, rfpId)).limit(1);
  if (!target || !target.agencyId) return 0;

  const siblings = await db
    .select()
    .from(schema.rfps)
    .where(and(eq(schema.rfps.agencyId, target.agencyId), ne(schema.rfps.id, target.id)));

  const tNum = normalizeRfpNumber(target.rfpNumber);
  const tTitle = normalizeTitle(target.title);
  const tDue = normalizeDueDate(target.dueDate);
  let flagged = 0;

  for (const sib of siblings) {
    const sNum = normalizeRfpNumber(sib.rfpNumber);
    const sTitle = normalizeTitle(sib.title);
    const sDue = normalizeDueDate(sib.dueDate);
    const titleSim = diceSimilarity(tTitle, sTitle);

    let reason = "";
    let similarity = titleSim;

    if (tNum && sNum) {
      const revReason = isRevisionOrSuffixMatch(tNum, sNum);
      if (revReason && titleSim >= 0.75) {
        reason = `${revReason} (${target.rfpNumber} vs ${sib.rfpNumber})`;
        similarity = Math.max(titleSim, 0.92);
      }
      // Different numbers (e.g., 016 vs 017) are NEVER flagged even if titles are similar
    } else if (!tNum && !sNum) {
      if (tTitle && sTitle && titleSim >= 0.85 && tDue && sDue && tDue === sDue) {
        reason = `No RFP number; same agency, close title (${Math.round(titleSim * 100)}%) and same due date (${target.dueDate})`;
        similarity = Math.max(titleSim, 0.88);
      }
    }

    if (reason) {
      const a = Math.min(target.id, sib.id);
      const b = Math.max(target.id, sib.id);
      const [ins] = await db
        .insert(schema.possibleDuplicates)
        .values({
          rfpIdA: a,
          rfpIdB: b,
          agencyId: target.agencyId,
          reason,
          similarity,
          status: "pending",
        })
        .onConflictDoNothing()
        .returning({ id: schema.possibleDuplicates.id });
      if (ins) flagged++;
    }
  }

  return flagged;
}

export function mergeMissingRfpFields(
  existing: {
    title: string;
    rfpNumber: string;
    dueDate: string;
    status: string;
    description: string;
    detailUrl: string;
    documents: RfpDocumentLink[];
    postedDate: string;
    fieldSources: Record<string, string>;
  },
  incoming: {
    sourceKey: string;
    title?: string;
    rfpNumber?: string;
    dueDate?: string;
    status?: string;
    description?: string;
    detailUrl?: string;
    documents?: RfpDocumentLink[];
    postedDate?: string;
  }
) {
  const fieldSources = { ...(existing.fieldSources ?? {}) };
  const updates: Record<string, unknown> = { lastSeenAt: new Date() };

  const fillIfEmpty = (key: string, curVal: string, newVal?: string) => {
    if (!curVal && newVal && newVal.trim()) {
      updates[key] = newVal.trim();
      fieldSources[key] = incoming.sourceKey;
    }
  };

  fillIfEmpty("title", existing.title, incoming.title);
  fillIfEmpty("rfpNumber", existing.rfpNumber, incoming.rfpNumber);
  fillIfEmpty("dueDate", existing.dueDate, incoming.dueDate);
  fillIfEmpty("description", existing.description, incoming.description);
  fillIfEmpty("detailUrl", existing.detailUrl, incoming.detailUrl);
  fillIfEmpty("postedDate", existing.postedDate, incoming.postedDate);

  const existingDocs = existing.documents ?? [];
  const incomingDocs = incoming.documents ?? [];
  if (incomingDocs.length > 0) {
    const merged = [...existingDocs];
    for (const d of incomingDocs) {
      if (!merged.some((e) => e.url === d.url)) {
        merged.push(d);
      }
    }
    if (merged.length > existingDocs.length) {
      updates.documents = merged;
      updates.linksFound = true;
      fieldSources.documents = existingDocs.length
        ? `${fieldSources.documents ?? "existing"},${incoming.sourceKey}`
        : incoming.sourceKey;
    }
  }

  updates.fieldSources = fieldSources;
  return updates;
}

export { computeCanonicalRfpKey };
