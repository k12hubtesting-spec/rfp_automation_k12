import crypto from "crypto";
import { and, desc, eq, gte, isNotNull, or } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { RfpDocumentLink } from "@/db/schema";
import {
  computeCanonicalRfpKey,
  flagPossibleDuplicatesForRfp,
  mergeMissingRfpFields,
  resolveOrCreateAgency,
} from "@/lib/dedupe/service";
import { classifyEducationLevel, isEducationRelevant } from "./educationFilter";
import { NcEvpAdapter } from "./adapters/ncEvp";
import { CrwAdapter } from "./adapters/crw";
import type { NormalizedSourceListing, SourceAdapter } from "./types";
import { parseDueDateToIso } from "@/lib/dateUtils";
import { triggerAssignmentForChanges } from "@/lib/sheets/assignTrigger";
import { mergeDocuments } from "@/lib/scraper/extractRfpCandidates";

export interface IngestSummary {
  itemsFound: number;
  newCount: number;
  updatedCount: number;
  mergedAcrossSourcesCount?: number;
  skippedCount: number;
  educationCount: number;
  requestCount?: number;
  stoppedEarlyReason?: string;
}

function docSignature(docs: RfpDocumentLink[]): string {
  return docs
    .map((d) => d.url)
    .sort()
    .join("|");
}

function formatSummaryLine(item: NormalizedSourceListing): string {
  const parts = [item.agency, item.rfp_number, item.due_date ? `Due: ${item.due_date}` : ""]
    .filter(Boolean)
    .join(" · ");
  return parts || item.title;
}

export async function ingestSourceListings(
  sourceKey: string,
  listings: NormalizedSourceListing[],
  opts: { connectionId: number | null }
): Promise<IngestSummary> {
  const db = getDb();
  let newCount = 0;
  let updatedCount = 0;
  let mergedAcrossSourcesCount = 0;
  let skippedCount = 0;
  let educationCount = 0;

  for (const item of listings) {
    if (!item.external_id) {
      skippedCount++;
      continue;
    }

    const isEdu = isEducationRelevant(item);
    const eduLevel = classifyEducationLevel(item);
    if (isEdu) educationCount++;

    const { agencyId } = await resolveOrCreateAgency({
      name: item.agency || item.title,
      state: item.state,
      pageUrl: item.detail_url,
      sourceKey,
    });
    const canonicalKey = computeCanonicalRfpKey(
      agencyId,
      item.rfp_number,
      item.title,
      item.due_date
    );

    const [existing] = await db
      .select()
      .from(schema.rfps)
      .where(
        or(
          and(
            eq(schema.rfps.sourceKey, sourceKey),
            eq(schema.rfps.externalId, item.external_id)
          ),
          eq(schema.rfps.canonicalKey, canonicalKey)
        )
      )
      .limit(1);

    const linksFound = Boolean(item.detail_url) || item.documents.length > 0;
    const notice = item.source_notice ?? "";

    if (!existing) {
      const [insertedRfp] = await db
        .insert(schema.rfps)
        .values({
          connectionId: opts.connectionId,
          schoolId: null,
          agencyId,
          canonicalKey,
          fieldSources: {
            title: sourceKey,
            rfpNumber: sourceKey,
            dueDate: sourceKey,
            detailUrl: sourceKey,
            documents: sourceKey,
          },
          sourceKey,
          externalId: item.external_id,
          rfpKey: `${sourceKey}:${item.external_id}`,
          title: item.title,
          rfpNumber: item.rfp_number,
          agency: item.agency,
          state: item.state,
          postedDate: item.posted_date,
          dueDate: item.due_date,
          status: item.status || "Open",
          description: item.description,
          detailUrl: item.detail_url,
          documents: item.documents,
          sourcePageUrl: item.detail_url,
          linksFound,
          isEducation: isEdu,
          educationLevel: eduLevel,
          sourceNotice: notice,
          raw: item.raw,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        })
        .onConflictDoNothing()
        .returning({ id: schema.rfps.id });

      if (insertedRfp) {
        await db
          .insert(schema.rfpSources)
          .values({
            rfpId: insertedRfp.id,
            sourceKey,
            externalId: item.external_id,
            sourceUrl: item.detail_url,
            raw: item.raw,
          })
          .onConflictDoNothing();

        await flagPossibleDuplicatesForRfp(insertedRfp.id);

        const changeKey = `src:${sourceKey}:${item.external_id}:new`;
        const insertedChange = await db
          .insert(schema.rfpChanges)
          .values({
            connectionId: opts.connectionId,
            changeKey,
            schoolId: null,
            agencyId,
            sourceKey,
            agencyName: item.agency,
            isEducation: isEdu,
            educationLevel: eduLevel,
            dedupeSignature: `src:${sourceKey}:ext:${item.external_id}:type:new_rfp`,
            postedDate: item.posted_date,
            sourceNotice: notice,
            rfpRowId: insertedRfp.id,
            linksUnavailable: false,
            detectedAt: new Date(),
            changeType: "new_rfp",
            rfpTitle: item.title,
            rfpId: item.rfp_number,
            dueDate: item.due_date,
            dueDateParsed: parseDueDateToIso(item.due_date) ?? "",
            oldValue: "",
            newValue: formatSummaryLine(item),
            summary: item.description ? item.description.slice(0, 280) : formatSummaryLine(item),
            confidence: 1,
            needsReview: false,
            isImportant: isEdu,
            tags: isEdu ? ["RFP", "Education"] : ["RFP"],
            rfpDetails: {
              agency: item.agency,
              scope: item.description,
              documents: item.documents.map((d) => d.url),
              full_text: item.description,
            },
            reviewStatus: "new",
            notes: "",
            rawDiff: {
              source_key: sourceKey,
              external_id: item.external_id,
              posted_date: item.posted_date,
              due_date: item.due_date,
              status: item.status,
            },
          })
          .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
          .returning({ id: schema.rfpChanges.id });
        if (insertedChange[0] && isEdu) {
          await triggerAssignmentForChanges([insertedChange[0].id], { respectStartFrom: true }).catch(
            () => {}
          );
        }
        newCount++;
      } else {
        skippedCount++;
      }
      continue;
    }

    // Attach this source to rfp_sources if not already attached
    const [attached] = await db
      .insert(schema.rfpSources)
      .values({
        rfpId: existing.id,
        sourceKey,
        externalId: item.external_id,
        sourceUrl: item.detail_url,
        raw: item.raw,
      })
      .onConflictDoNothing()
      .returning({ id: schema.rfpSources.id });

    if (attached && existing.sourceKey !== sourceKey) {
      mergedAcrossSourcesCount++;
    }

    // Fill missing fields cleanly without overwriting non-empty values
    const mergedFields = mergeMissingRfpFields(existing, {
      sourceKey,
      title: item.title,
      rfpNumber: item.rfp_number,
      dueDate: item.due_date,
      status: item.status,
      description: item.description,
      detailUrl: item.detail_url,
      documents: item.documents,
      postedDate: item.posted_date,
    });

    const prevDocs = existing.documents ?? [];
    const mergedDocs =
      item.documents.length > 0
        ? mergeDocuments(prevDocs, item.documents)
        : prevDocs;
    const dueChanged = Boolean(item.due_date && existing.dueDate && item.due_date !== existing.dueDate);
    const statusChanged = Boolean(item.status && existing.status && item.status !== existing.status);
    const hasNewDocs =
      item.documents.length > 0 &&
      docSignature(mergedDocs) !== docSignature(prevDocs) &&
      existing.sourceKey === sourceKey;
    // Late initial document backfill (0 docs -> N docs) completes missing metadata on the
    // existing RFP instead of creating a separate "Updated RFP" change entry.
    const isLateInitialDocBackfill = prevDocs.length === 0 && hasNewDocs;
    const docsChanged = prevDocs.length > 0 && hasNewDocs;

    if (!dueChanged && !statusChanged && !docsChanged) {
      const updatePatch: Record<string, unknown> = {
        ...mergedFields,
        lastSeenAt: new Date(),
      };
      if (isLateInitialDocBackfill) {
        updatePatch.documents = mergedDocs;
        updatePatch.linksFound = true;
      }
      await db.update(schema.rfps).set(updatePatch).where(eq(schema.rfps.id, existing.id));
      if (isLateInitialDocBackfill) {
        const docUrls = mergedDocs.map((d) => d.url);
        const existingChanges = await db
          .select({ id: schema.rfpChanges.id, rfpDetails: schema.rfpChanges.rfpDetails })
          .from(schema.rfpChanges)
          .where(eq(schema.rfpChanges.rfpRowId, existing.id));
        for (const ch of existingChanges) {
          await db
            .update(schema.rfpChanges)
            .set({
              linksUnavailable: false,
              rfpDetails: { ...(ch.rfpDetails ?? {}), documents: docUrls },
              updatedAt: new Date(),
            })
            .where(eq(schema.rfpChanges.id, ch.id));
        }
      }
      if (!attached) skippedCount++;
      continue;
    }

    const finalIsEdu =
      !item.agency && !item.title ? existing.isEducation : isEdu;
    await db
      .update(schema.rfps)
      .set({
        ...mergedFields,
        documents: mergedDocs,
        linksFound: Boolean(existing.linksFound) || mergedDocs.length > 0,
        dueDate: item.due_date || existing.dueDate,
        status: item.status || existing.status,
        isEducation: finalIsEdu,
        lastSeenAt: new Date(),
      })
      .where(eq(schema.rfps.id, existing.id));

    const isClosedExisting =
      existing.status === "closed" ||
      existing.status === "awarded" ||
      existing.status === "cancelled";

    const changeType =
      statusChanged && /\b(closed|awarded|cancelled|canceled)\b/i.test(item.status)
        ? "closed_or_awarded"
        : isClosedExisting && (dueChanged || docsChanged)
          ? "closed_or_awarded"
          : dueChanged
            ? "due_date_changed"
            : statusChanged
              ? "status_changed"
              : "documents_added";
    const oldVal = dueChanged
      ? existing.dueDate
      : statusChanged
        ? existing.status
        : `${existing.documents?.length ?? 0} docs`;
    const newVal = dueChanged
      ? item.due_date
      : statusChanged
        ? item.status
        : `${mergedDocs.length} docs`;
    const hash = crypto
      .createHash("sha256")
      .update(`${changeType}:${oldVal}:${newVal}`)
      .digest("hex")
      .slice(0, 12);

    const parsedDue = parseDueDateToIso(item.due_date || existing.dueDate) ?? "";
    const insertedUpdate = await db
      .insert(schema.rfpChanges)
      .values({
        connectionId: opts.connectionId,
        changeKey: `src:${sourceKey}:${item.external_id}:${changeType}:${hash}`,
        schoolId: null,
        agencyId,
        sourceKey,
        agencyName: item.agency || existing.agency,
        isEducation: isEdu,
        postedDate: item.posted_date || existing.postedDate,
        sourceNotice: notice,
        rfpRowId: existing.id,
        linksUnavailable: false,
        detectedAt: new Date(),
        changeType,
        rfpTitle: item.title || existing.title,
        rfpId: item.rfp_number || existing.rfpNumber,
        dueDate: item.due_date || existing.dueDate,
        dueDateParsed: parsedDue,
        oldValue: oldVal,
        newValue: newVal,
        summary: `${changeType.replace(/_/g, " ")}: ${oldVal || "—"} → ${newVal}`,
        confidence: 1,
        needsReview: false,
        isImportant: isEdu,
        tags: isEdu ? ["RFP", "Education"] : ["RFP"],
        rfpDetails: {
          agency: item.agency || existing.agency,
          scope: item.description || existing.description,
          documents: (item.documents.length ? item.documents : existing.documents ?? []).map(
            (d) => d.url
          ),
        },
        reviewStatus: "new",
        notes: "",
        rawDiff: {
          source_key: sourceKey,
          external_id: item.external_id,
          old_value: oldVal,
          new_value: newVal,
        },
      })
      .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
      .returning({ id: schema.rfpChanges.id });

    if (dueChanged && parsedDue) {
      await db
        .update(schema.rfpChanges)
        .set({ dueDate: item.due_date, dueDateParsed: parsedDue, updatedAt: new Date() })
        .where(
          and(
            eq(schema.rfpChanges.rfpRowId, existing.id),
            eq(schema.rfpChanges.changeType, "new_rfp")
          )
        );
    }

    if (docsChanged) {
      const docUrls = mergedDocs.map((d) => d.url);
      const existingNewChanges = await db
        .select({ id: schema.rfpChanges.id, rfpDetails: schema.rfpChanges.rfpDetails })
        .from(schema.rfpChanges)
        .where(
          and(
            eq(schema.rfpChanges.rfpRowId, existing.id),
            eq(schema.rfpChanges.changeType, "new_rfp")
          )
        );
      for (const ch of existingNewChanges) {
        await db
          .update(schema.rfpChanges)
          .set({
            linksUnavailable: false,
            rfpDetails: { ...(ch.rfpDetails ?? {}), documents: docUrls },
            updatedAt: new Date(),
          })
          .where(eq(schema.rfpChanges.id, ch.id));
      }
    }

    if (insertedUpdate[0] && changeType === "due_date_changed") {
      await triggerAssignmentForChanges([insertedUpdate[0].id], { respectStartFrom: true }).catch(
        () => {}
      );
    }

    updatedCount++;
  }

  return {
    itemsFound: listings.length,
    newCount,
    updatedCount,
    mergedAcrossSourcesCount,
    skippedCount,
    educationCount,
  };
}

const ADAPTER_REGISTRY: Record<string, SourceAdapter> = {
  nc_evp: new NcEvpAdapter(),
  crw: new CrwAdapter(),
};

export async function runSourceSync(
  sourceKey: string,
  opts: { force?: boolean; maxRequests?: number } = {}
): Promise<IngestSummary & { skipped?: boolean; reason?: string }> {
  const db = getDb();
  const [src] = await db
    .select()
    .from(schema.sources)
    .where(eq(schema.sources.key, sourceKey))
    .limit(1);

  if (!src) {
    throw new Error(`Unknown source key: ${sourceKey}`);
  }
  if (!src.isActive && !opts.force) {
    return {
      itemsFound: 0,
      newCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      educationCount: 0,
      skipped: true,
      reason: "Source is disabled",
    };
  }

  const adapter = ADAPTER_REGISTRY[sourceKey];
  if (!adapter) {
    return {
      itemsFound: 0,
      newCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      educationCount: 0,
      skipped: true,
      reason: `No HTTP adapter registered for ${sourceKey}`,
    };
  }

  await db
    .update(schema.sources)
    .set({ lastStatus: "running", lastError: "" })
    .where(eq(schema.sources.id, src.id));

  try {
    const existingRows = await db
      .select({
        externalId: schema.rfps.externalId,
        isEducation: schema.rfps.isEducation,
        description: schema.rfps.description,
        documents: schema.rfps.documents,
        firstSeenAt: schema.rfps.firstSeenAt,
      })
      .from(schema.rfps)
      .where(and(eq(schema.rfps.sourceKey, sourceKey), isNotNull(schema.rfps.externalId)))
      .orderBy(desc(schema.rfps.firstSeenAt));

    const existingExternalIds = new Set(
      existingRows.map((r) => r.externalId).filter((v): v is string => Boolean(v))
    );
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const missingDetailExternalIds = new Set(
      existingRows
        .filter(
          (r) =>
            r.firstSeenAt >= sevenDaysAgo &&
            (!r.description || (r.documents ?? []).length === 0)
        )
        .slice(0, 20)
        .map((r) => r.externalId)
        .filter((v): v is string => Boolean(v))
    );

    const fetchRes = await adapter.fetchListings({
      existingExternalIds,
      missingDetailExternalIds,
      maxRequests: opts.maxRequests ?? 60,
      isFirstBackfill: existingExternalIds.size === 0,
    });

    const summary = await ingestSourceListings(sourceKey, fetchRes.listings, {
      connectionId: null, // open sources are shared across all users
    });
    summary.requestCount = fetchRes.requestCount;
    summary.stoppedEarlyReason = fetchRes.stoppedEarlyReason;

    await db
      .update(schema.sources)
      .set({
        lastRunAt: new Date(),
        lastStatus: "ok",
        lastError: "",
        lastSummary: summary as unknown as Record<string, unknown>,
      })
      .where(eq(schema.sources.id, src.id));

    return summary;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .update(schema.sources)
      .set({
        lastRunAt: new Date(),
        lastStatus: "error",
        lastError: msg,
      })
      .where(eq(schema.sources.id, src.id));
    return {
      itemsFound: 0,
      newCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      educationCount: 0,
      skipped: true,
      reason: msg,
    };
  }
}
