import crypto from "crypto";
import { and, eq, or } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isTransientDbError, withDbRetry } from "@/db/retry";
import { CLASSIFIER_CONFIG, CURRENT_PIPELINE_VERSION, SHOWN_UPDATE_CHANGE_TYPES } from "@/config/classifier";
import { decryptSecret } from "@/lib/crypto";
import {
  associateSchoolWithOwnersAndGlobalUsers,
  normalizeWebsiteUrl,
} from "@/lib/workspace/urlScope";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { parseMarkdownDiffLines, parsePageCrawlWebhookPayload } from "@/lib/pagecrawl/parsePayload";
import {
  computeContentHash,
  detectErrorPageInContent,
  isProcurementPageSchool,
  refreshSchoolContentState,
} from "@/lib/pagecrawl/contentState";
import { finalizeCheckLedgerOutcome, recordPayloadInCheckLedger } from "@/lib/pagecrawl/checkLedger";
import { fetchSchoolPage } from "@/lib/scraper/fetchSchoolPage";
import {
  extractLinksFromHtml,
  extractLinksFromMarkdown,
  extractRfpCandidates,
  ExtractedRfpCandidate,
  computeStableRfpKey,
  mergeDocuments,
} from "@/lib/scraper/extractRfpCandidates";
import { detectSupportingDocument } from "./supportingDocs";
import { filterNoise, stripNoiseFromDiff } from "./noiseFilter";
import {
  classifyDiff,
  ClassifierDailyQuotaError,
  ClassifierRateLimitError,
  coalesceClassifiedItems,
  deriveReviewDisplayTitle,
  determineStructuralChangeType,
  enrichStatusOnlyItemFromContext,
  getActiveClassifierModel,
  hasClosureOrAwardMarker,
  hasRfpSignals,
  shouldNonNewRowNeedReview,
  validateNewRfpQuality,
} from "./classifier";
import { computeCanonicalRfpKey, resolveOrCreateAgency } from "@/lib/dedupe/service";
import { normalizeRfpNumber, normalizeTitle } from "@/lib/dedupe/normalize";
import { sameMomentItemsMatch } from "@/lib/dedupe/sameMomentMatch";
import { classifyEducationLevel, isExplicitNonEducationAgency } from "@/lib/sources/educationFilter";
import { parseDueDateToIso } from "@/lib/dateUtils";

export interface SameMomentChangeCandidate {
  id: number;
  changeKey: string;
  dedupeSignature: string | null;
  changeType: string;
  rfpId: string | null;
  rfpTitle: string | null;
  reviewStatus: string;
  notes: string;
  adminCorrected: boolean;
  pipelineVersion: string;
  needsReclassify: boolean;
  rawDiff: Record<string, unknown> | null;
}

export function findMatchingSameMomentChange(
  candidates: SameMomentChangeCandidate[],
  claimedIds: Set<number>,
  input: {
    dedupeSignature: string;
    itemKey: string;
    resolvedId: string;
    resolvedTitle: string;
    cleanAddedLines: string[];
    cleanEditedNewLines: string[];
  }
): SameMomentChangeCandidate | undefined {
  const available = candidates.filter((c) => !claimedIds.has(c.id));
  if (available.length === 0) return undefined;

  const exact = available.find(
    (c) => c.dedupeSignature === input.dedupeSignature || c.changeKey === input.itemKey
  );
  if (exact) return exact;

  return available.find((c) =>
    sameMomentItemsMatch(c, {
      rfpId: input.resolvedId,
      rfpTitle: input.resolvedTitle,
      addedLines: input.cleanAddedLines,
      editedNewLines: input.cleanEditedNewLines,
    })
  );
}

export interface ProcessWebhookResult {
  status: "saved" | "filtered_noise" | "baseline" | "needs_review" | "page_error" | "skipped" | "error";
  details: string;
  createdChangeIds: number[];
}

export async function processWebhookEvent(
  webhookEventId: number,
  options?: { replaceChangeId?: number; forceReclassify?: boolean; deterministicOnly?: boolean; skipTimestampCheck?: boolean }
): Promise<ProcessWebhookResult> {
  const db = getDb();

  const [event] = await db
    .select()
    .from(schema.webhookEvents)
    .where(eq(schema.webhookEvents.id, webhookEventId))
    .limit(1);

  if (!event) {
    throw new Error(`Webhook event ${webhookEventId} not found`);
  }

  await db
    .update(schema.webhookEvents)
    .set({ processStatus: "processing", processingStartedAt: new Date(), error: null })
    .where(eq(schema.webhookEvents.id, webhookEventId));

  try {
    const payload =
      event.parsedBody ?? (JSON.parse(event.rawBody) as Record<string, unknown>);
    const parsed = parsePageCrawlWebhookPayload(payload);
    const isTestEvent =
      event.headers["x-test-data"] === "true" ||
      parsed.diff.page_id.startsWith("sim_") ||
      parsed.diff.page_id.startsWith("dup_");

    const connectionId = event.connectionId ?? null;
    let connApiKey: string | undefined;
    let connWorkspaceId: string | undefined;
    if (connectionId) {
      const [conn] = await db
        .select()
        .from(schema.pagecrawlConnections)
        .where(eq(schema.pagecrawlConnections.id, connectionId))
        .limit(1);
      if (conn) {
        connApiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : undefined;
        connWorkspaceId = conn.workspaceId || undefined;
      }
    }

    // Ensure school exists scoped to connection
    const pageUrlValue = parsed.diff.page_url || "https://pagecrawl.io";
    const normalizedUrlValue = normalizeWebsiteUrl(pageUrlValue);
    const [school] = await db
      .insert(schema.schools)
      .values({
        connectionId,
        name: parsed.diff.school_name,
        pageUrl: pageUrlValue,
        normalizedUrl: normalizedUrlValue,
        pagecrawlPageId: parsed.diff.page_id,
        pagecrawlLink: parsed.diff.pagecrawl_link,
        labels: parsed.diff.labels,
        status: parsed.status,
        isTest: isTestEvent,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [schema.schools.connectionId, schema.schools.pagecrawlPageId],
        set: {
          name: parsed.diff.school_name,
          pageUrl: parsed.diff.page_url || undefined,
          normalizedUrl: parsed.diff.page_url ? normalizedUrlValue : undefined,
          pagecrawlLink: parsed.diff.pagecrawl_link || undefined,
          labels: parsed.diff.labels.length ? parsed.diff.labels : undefined,
          status: parsed.status,
          updatedAt: new Date(),
        },
      })
      .returning();

    await associateSchoolWithOwnersAndGlobalUsers(db, {
      schoolId: school.id,
      connectionId,
      isTest: isTestEvent,
    });

    let agencyId = school.agencyId ?? null;
    if (!agencyId && !isTestEvent) {
      const resolved = await resolveOrCreateAgency({
        name: school.name,
        pageUrl: school.pageUrl,
        sourceKey: "pagecrawl",
      });
      agencyId = resolved.agencyId;
      await db.update(schema.schools).set({ agencyId }).where(eq(schema.schools.id, school.id));
    }

    if (!isTestEvent && parsed.checkId) {
      await recordPayloadInCheckLedger({
        connectionId,
        parsedBody: payload,
        sourcePath: "live_webhook",
        webhookEventId,
        schoolId: school.id,
        previousContentHash: school.lastContentHash ?? "",
      });
    }

    // Treat recovery from an error/empty previous_check as first baseline (do not create RFP rows)
    if (parsed.isBaselineFromErrorOrEmpty) {
      const details = `Baseline capture (${parsed.baselineReason ?? "previous check was error/empty"})`;
      await db.insert(schema.processingLog).values({
        webhookEventId,
        schoolId: school.id,
        changeKey: event.dedupeKey,
        outcome: "baseline",
        details,
      });

      await db
        .update(schema.webhookEvents)
        .set({ processStatus: "processed" })
        .where(eq(schema.webhookEvents.id, webhookEventId));

      await refreshSchoolContentState(school.id, {
        contentSeenAt: new Date(parsed.diff.detected_at),
        contentText: parsed.diff.full_contents ?? "",
        hasDiffLines: false,
      });
      if (!isTestEvent && parsed.checkId) {
        await finalizeCheckLedgerOutcome({
          connectionId,
          pageId: parsed.diff.page_id,
          checkId: parsed.checkId,
          schoolId: school.id,
          webhookEventId,
          outcome: "analysed",
          outcomeDetail: "baseline",
        });
      }

      return { status: "baseline", details, createdChangeIds: [] };
    }

    // Fetch diff from PageCrawl API if webhook payload omitted diff text
    if (parsed.needsApiDiffFetch && parsed.checkId) {
      const client = new PageCrawlClient({ apiKey: connApiKey, workspaceId: connWorkspaceId });
      if (client.isConfigured) {
        const md = await client.getCheckDiffMarkdown(parsed.diff.page_id, parsed.checkId);
        if (md) {
          const mdParsed = parseMarkdownDiffLines(md);
          parsed.diff.added_lines = mdParsed.added_lines;
          parsed.diff.removed_lines = mdParsed.removed_lines;
          parsed.diff.edited_lines = mdParsed.edited_lines;
        }
      }
    }

    // Part 3.2: Decide by content, never by PageCrawl status.
    const hasAnyDiffLines =
      parsed.diff.added_lines.length > 0 ||
      parsed.diff.removed_lines.length > 0 ||
      parsed.diff.edited_lines.length > 0;
    const currentHash = parsed.diff.full_contents ? computeContentHash(parsed.diff.full_contents) : "";
    const prevHash = parsed.diff.previous_contents
      ? computeContentHash(parsed.diff.previous_contents)
      : school.lastContentHash ?? "";

    if (!hasAnyDiffLines && (!currentHash || currentHash === prevHash)) {
      const details = "No content change detected (empty diff and unchanged content hash)";
      await db.insert(schema.processingLog).values({
        webhookEventId,
        schoolId: school.id,
        changeKey: event.dedupeKey,
        outcome: "no_content_change",
        details,
      });
      await db
        .update(schema.webhookEvents)
        .set({ processStatus: "processed" })
        .where(eq(schema.webhookEvents.id, webhookEventId));
      await refreshSchoolContentState(school.id, {
        contentSeenAt: new Date(parsed.diff.detected_at),
        contentText: parsed.diff.full_contents ?? "",
        hasDiffLines: false,
      });
      if (!isTestEvent && parsed.checkId) {
        await finalizeCheckLedgerOutcome({
          connectionId,
          pageId: parsed.diff.page_id,
          checkId: parsed.checkId,
          schoolId: school.id,
          webhookEventId,
          outcome: "no_content_change",
          outcomeDetail: "no_diff_and_identical_hash",
          contentHash: currentHash,
          previousContentHash: prevHash,
        });
      }
      return { status: "skipped", details, createdChangeIds: [] };
    }

    const contentForErrorCheck =
      parsed.diff.full_contents?.trim() || parsed.diff.added_lines.join(" ").trim();
    const errorPageCheck = detectErrorPageInContent(contentForErrorCheck);
    if (errorPageCheck.isErrorPage) {
      const details = `Baseline / unreadable content (${errorPageCheck.reason})`;
      await db.insert(schema.processingLog).values({
        webhookEventId,
        schoolId: school.id,
        changeKey: event.dedupeKey,
        outcome: "baseline",
        details,
      });
      await db
        .update(schema.webhookEvents)
        .set({ processStatus: "processed" })
        .where(eq(schema.webhookEvents.id, webhookEventId));
      await refreshSchoolContentState(school.id, {
        contentSeenAt: new Date(parsed.diff.detected_at),
        contentText: contentForErrorCheck,
        hasDiffLines: hasAnyDiffLines,
      });
      if (!isTestEvent && parsed.checkId) {
        await finalizeCheckLedgerOutcome({
          connectionId,
          pageId: parsed.diff.page_id,
          checkId: parsed.checkId,
          schoolId: school.id,
          webhookEventId,
          outcome: "unreadable_content",
          outcomeDetail: errorPageCheck.reason || "unreadable_page_content",
          contentHash: currentHash,
          previousContentHash: prevHash,
        });
      }
      return { status: "baseline", details, createdChangeIds: [] };
    }

    // Step 1: Rule-based noise filter (strip line-level countdown/counter noise before classification)
    const { cleanDiff, filterResult: noiseResult } = stripNoiseFromDiff(parsed.diff);
    let userTrainedAsRfp = false;
    if (noiseResult.isNoise) {
      try {
        const { lookupUserFeedbackPrecedent } = await import("@/lib/dataset/labelledDataset");
        const precedent = await lookupUserFeedbackPrecedent(school.name, parsed.diff);
        if (precedent?.isRfpChange) userTrainedAsRfp = true;
      } catch {
        // ignore in mocked tests
      }
    }
    if (noiseResult.isNoise && !userTrainedAsRfp) {
      const details = `Dropped as noise (${noiseResult.droppedLines.length} lines matched rules)`;
      if (options?.replaceChangeId) {
        await db
          .update(schema.rfpChanges)
          .set({
            changeType: "not_relevant",
            needsReview: false,
            isImportant: false,
            tags: [],
            pipelineVersion: CURRENT_PIPELINE_VERSION,
            needsReclassify: false,
            confidence: 1,
            summary: details,
            rawDiff: cleanDiff as unknown as Record<string, unknown>,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(schema.rfpChanges.id, options.replaceChangeId),
              eq(schema.rfpChanges.reviewStatus, "new"),
              eq(schema.rfpChanges.notes, "")
            )
          );
      }

      const allDiffLines = [
        ...parsed.diff.added_lines,
        ...parsed.diff.removed_lines,
        ...parsed.diff.edited_lines.flatMap((e) => [e.old, e.new]),
      ];
      const isProcPage =
        Boolean(school.isProcurementPage) ||
        isProcurementPageSchool(
          { name: school.name, pageUrl: school.pageUrl, labels: school.labels },
          school.rfpChangeCount ?? 0
        );
      if (
        parsed.diff.added_lines.length > 0 &&
        hasRfpSignals(parsed.diff.added_lines.join("\n"), { isProcurementPage: isProcPage })
      ) {
        // Part B.4 Recall Guard: never silently drop a diff with a bid number, RFP title, or due-date listing
        const guardKey = crypto
          .createHash("sha256")
          .update(`${event.dedupeKey}:recall_guard`)
          .digest("hex");
        const [guardInserted] = await db
          .insert(schema.rfpChanges)
          .values({
            connectionId: event.connectionId ?? school.connectionId,
            changeKey: guardKey,
            schoolId: school.id,
            agencyId,
            sourceKey: "pagecrawl",
            agencyName: school.name,
            isEducation: true,
            educationLevel: classifyEducationLevel({ agency: school.name }),
            dedupeSignature: `pc:recall_guard:${school.id}:${guardKey.slice(0, 12)}`,
            detectedAt: new Date(parsed.diff.detected_at),
            changeType: "other",
            rfpTitle: allDiffLines[0]?.slice(0, 180) ?? "",
            rfpId: "",
            dueDate: "",
            oldValue: parsed.diff.removed_lines.join(" | ").slice(0, 400),
            newValue: allDiffLines.join(" | ").slice(0, 400),
            summary: "recall guard: hidden diff contained procurement signal; flagged for review.",
            confidence: 0.45,
            classifierModel: "recall_guard",
            pipelineVersion: CURRENT_PIPELINE_VERSION,
            needsReview: true,
            isImportant: false,
            tags: ["recall_guard"],
            rawDiff: parsed.diff as unknown as Record<string, unknown>,
          })
          .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
          .returning({ id: schema.rfpChanges.id });

        await db.insert(schema.processingLog).values({
          webhookEventId,
          schoolId: school.id,
          changeKey: event.dedupeKey,
          outcome: "needs_review",
          details: `recall guard: prevented filtered_noise drop (${details})`,
        });
        await db
          .update(schema.webhookEvents)
          .set({ processStatus: "processed", processingStartedAt: null })
          .where(eq(schema.webhookEvents.id, webhookEventId));
        if (!isTestEvent && parsed.checkId) {
          await finalizeCheckLedgerOutcome({
            connectionId,
            pageId: parsed.diff.page_id,
            checkId: parsed.checkId,
            schoolId: school.id,
            webhookEventId,
            outcome: "analysed",
            outcomeDetail: "recall_guard_needs_review",
            linkedChangeIds: guardInserted ? [guardInserted.id] : [],
          });
        }
        return {
          status: "needs_review",
          details: `recall guard: ${details}`,
          createdChangeIds: guardInserted ? [guardInserted.id] : [],
        };
      }

      await db.insert(schema.processingLog).values({
        webhookEventId,
        schoolId: school.id,
        changeKey: event.dedupeKey,
        outcome: "filtered_noise",
        details,
      });

      await db
        .update(schema.webhookEvents)
        .set({ processStatus: "processed", processingStartedAt: null })
        .where(eq(schema.webhookEvents.id, webhookEventId));

      if (!isTestEvent && parsed.checkId) {
        await finalizeCheckLedgerOutcome({
          connectionId,
          pageId: parsed.diff.page_id,
          checkId: parsed.checkId,
          schoolId: school.id,
          webhookEventId,
          outcome: "analysed",
          outcomeDetail: `filtered_noise:${Array.from(new Set(noiseResult.droppedLines.map((d) => d.ruleId))).join(",") || "noise_rule"}`,
        });
      }

      return { status: "filtered_noise", details, createdChangeIds: [] };
    }

    // Step 2: Check PageCrawl html_difference & markdown_difference for links first, then fall back to live school page fetch
    const pageElementsHtml = Array.isArray(payload.page_elements)
      ? payload.page_elements
          .map((el) =>
            el && typeof el === "object"
              ? String((el as Record<string, unknown>).html ?? (el as Record<string, unknown>).html_difference ?? "")
              : ""
          )
          .filter(Boolean)
          .join("\n")
      : "";
    const htmlLinks =
      school.pageUrl && /^https?:\/\//i.test(school.pageUrl)
        ? extractLinksFromHtml(
            [String(payload.html_difference ?? ""), pageElementsHtml].filter(Boolean).join("\n"),
            school.pageUrl
          )
        : { documents: [], detailUrl: "" };
    const mdLinks =
      school.pageUrl && /^https?:\/\//i.test(school.pageUrl)
        ? extractLinksFromMarkdown(
            [String(payload.markdown_difference ?? ""), String(payload.human_difference ?? "")].filter(Boolean).join("\n"),
            school.pageUrl
          )
        : { documents: [], detailUrl: "" };
    const diffLinks = {
      documents: mergeDocuments(htmlLinks.documents, mdLinks.documents),
      detailUrl: htmlLinks.detailUrl || mdLinks.detailUrl,
    };
    const hasDiffLinks = diffLinks.documents.length > 0 || Boolean(diffLinks.detailUrl);

    let linksUnavailable = false;
    const liveCandidates: Array<{ cand: ExtractedRfpCandidate; rfpRowId: number }> = [];
    const candidateLinesForClassifier = noiseResult.survivingLines;

    if (diffLinks.documents.length === 0 && !isTestEvent && school.pageUrl && /^https?:\/\//i.test(school.pageUrl)) {
      const fetchRes = await fetchSchoolPage(school.pageUrl);
      if (!fetchRes.ok) {
        linksUnavailable = true;
      } else {
        const extracted = extractRfpCandidates(fetchRes.html, fetchRes.finalUrl);
        if (extracted.jsOnly) {
          linksUnavailable = true;
        } else if (extracted.candidates.length > 0) {
          for (const cand of extracted.candidates) {
            const cKey = computeCanonicalRfpKey(agencyId, cand.rfpNumber, cand.title, cand.dueDate);
            const [prev] = await db
              .select()
              .from(schema.rfps)
              .where(
                or(
                  and(eq(schema.rfps.schoolId, school.id), eq(schema.rfps.rfpKey, cand.rfpKey)),
                  eq(schema.rfps.canonicalKey, cKey)
                )
              )
              .limit(1);
            const candEduLevel = classifyEducationLevel({ agency: school.name, title: cand.title });
            let upsertedRfpId: number;
            if (prev) {
              await db
                .update(schema.rfps)
                .set({
                  agency: prev.agency || school.name,
                  agencyId: prev.agencyId ?? agencyId,
                  educationLevel: candEduLevel,
                  title: cand.title || prev.title,
                  rfpNumber: cand.rfpNumber || prev.rfpNumber || "",
                  dueDate: cand.dueDate || prev.dueDate || "",
                  status: cand.status,
                  detailUrl: cand.detailUrl || prev.detailUrl || "",
                  documents: mergeDocuments(prev.documents ?? [], cand.documents),
                  sourcePageUrl: fetchRes.finalUrl,
                  linksFound: cand.linksFound || Boolean(prev.linksFound),
                  lastSeenAt: new Date(),
                })
                .where(eq(schema.rfps.id, prev.id));
              upsertedRfpId = prev.id;
            } else {
              const [insertedRfp] = await db
                .insert(schema.rfps)
                .values({
                  connectionId,
                  schoolId: school.id,
                  agencyId,
                  agency: school.name,
                  educationLevel: candEduLevel,
                  canonicalKey: cKey,
                  rfpKey: cand.rfpKey,
                  title: cand.title,
                  rfpNumber: cand.rfpNumber,
                  dueDate: cand.dueDate,
                  status: cand.status,
                  detailUrl: cand.detailUrl,
                  documents: cand.documents,
                  sourcePageUrl: fetchRes.finalUrl,
                  linksFound: cand.linksFound,
                  firstSeenAt: new Date(),
                  lastSeenAt: new Date(),
                })
                .onConflictDoNothing()
                .returning({ id: schema.rfps.id });
              if (!insertedRfp) continue;
              upsertedRfpId = insertedRfp.id;
            }

            liveCandidates.push({ cand, rfpRowId: upsertedRfpId });
          }
        }
      }
    } else if (hasDiffLinks || isTestEvent) {
      linksUnavailable = false;
    } else {
      linksUnavailable = true;
    }

    // Step 3: LLM classifier (with deterministic candidate context + safety net)
    const threshold = Number(
      process.env.CONFIDENCE_THRESHOLD ?? CLASSIFIER_CONFIG.defaultConfidenceThreshold
    );
    const headersObj = (event.headers ?? {}) as Record<string, unknown>;
    const isLiveWebhook = Boolean(
      headersObj["x-pagecrawl-signature"] || headersObj["X-PageCrawl-Signature"]
    );
    const callerType =
      options?.replaceChangeId || options?.forceReclassify
        ? "reclassify"
        : isLiveWebhook
          ? "live_webhook"
          : "backfill";
    const isProcPage =
      Boolean(school.isProcurementPage) ||
      isProcurementPageSchool(
        { name: school.name, pageUrl: school.pageUrl, labels: school.labels },
        school.rfpChangeCount ?? 0
      );
    const classified = await classifyDiff(cleanDiff, candidateLinesForClassifier, undefined, {
      callerType,
      deterministicOnly: options?.deterministicOnly,
      isProcurementPage: isProcPage,
    });

    const detectedAtDate = new Date(parsed.diff.detected_at);
    const sameMomentChanges: SameMomentChangeCandidate[] = await db
      .select({
        id: schema.rfpChanges.id,
        changeKey: schema.rfpChanges.changeKey,
        dedupeSignature: schema.rfpChanges.dedupeSignature,
        changeType: schema.rfpChanges.changeType,
        rfpId: schema.rfpChanges.rfpId,
        rfpTitle: schema.rfpChanges.rfpTitle,
        reviewStatus: schema.rfpChanges.reviewStatus,
        notes: schema.rfpChanges.notes,
        adminCorrected: schema.rfpChanges.adminCorrected,
        pipelineVersion: schema.rfpChanges.pipelineVersion,
        needsReclassify: schema.rfpChanges.needsReclassify,
        rawDiff: schema.rfpChanges.rawDiff,
      })
      .from(schema.rfpChanges)
      .where(
        and(
          eq(schema.rfpChanges.schoolId, school.id),
          eq(schema.rfpChanges.detectedAt, detectedAtDate)
        )
      )
      .limit(25);
    const claimedSameMomentIds = new Set<number>();

    const createdChangeIds: number[] = [];
    const matchedExistingIds: number[] = [];
    let anyNeedsReview = false;
    let replacedTargetUsed = false;

    const itemsToProcess = coalesceClassifiedItems(classified.items);
    for (let idx = 0; idx < itemsToProcess.length; idx++) {
      let item = itemsToProcess[idx];
      if (!item.is_rfp_change || item.change_type === "not_relevant") {
        continue;
      }
      if ((!item.rfp_title.trim() || !item.rfp_id.trim()) && cleanDiff.context) {
        item = enrichStatusOnlyItemFromContext(item, cleanDiff, cleanDiff.context);
      }

      // Supporting document rule: Q&A, Addendum, Amendment, Clarification, Bid Results
      // must never create a new_rfp; they attach to the parent RFP as an update.
      const supportDoc = detectSupportingDocument(item.rfp_title);
      if (
        supportDoc.isSupporting &&
        (item.change_type === "new_rfp" ||
          item.change_type === "other" ||
          item.change_type === "addendum" ||
          item.change_type === "documents_added")
      ) {
        item = {
          ...item,
          change_type: supportDoc.targetChangeType,
          new_value: item.new_value && item.new_value !== "—" ? item.new_value : supportDoc.label,
          summary:
            item.summary && !/new\s+rfp/i.test(item.summary)
              ? item.summary
              : `${supportDoc.label} for ${item.rfp_id || item.rfp_title}`,
        };
      }

      // Part 1.6: A new_rfp must not already appear in previous_contents or removed_lines (moved/reordered)
      if (item.change_type === "new_rfp") {
        const prevSearch = [
          parsed.diff.previous_contents ?? "",
          ...cleanDiff.removed_lines,
        ]
          .join(" ")
          .toLowerCase();
        const idCheck = (item.rfp_id || "").trim().toLowerCase();
        const titleCheck = (item.rfp_title || "").trim().toLowerCase();
        const inPrevById = idCheck.length >= 4 && prevSearch.includes(idCheck);
        const inPrevByTitle = titleCheck.length >= 12 && prevSearch.includes(titleCheck.slice(0, 25));
        if (inPrevById || inPrevByTitle) {
          item = {
            ...item,
            change_type: "other",
            summary: `${item.summary} (Listing already present in previous content/removed lines; flagged for review instead of new_rfp)`.trim(),
          };
        }
      }

      // Item 3 guard: edited_lines-only diffs can never produce new_rfp
      if (
        item.change_type === "new_rfp" &&
        cleanDiff.added_lines.length === 0 &&
        cleanDiff.edited_lines.length > 0
      ) {
        item = {
          ...item,
          change_type: determineStructuralChangeType(cleanDiff, item),
        };
      }

      // Part 4 quality gate: require descriptive grounded title or real bid number + date for new_rfp
      const quality = validateNewRfpQuality(item, cleanDiff);
      item = quality.item;

      // Closure veto: closure/award notices are never shown as updates or new RFPs
      const closureProbe =
        cleanDiff.added_lines.length + cleanDiff.edited_lines.length <= 3
          ? [item.rfp_title, item.summary, item.new_value, ...cleanDiff.added_lines, ...cleanDiff.edited_lines.map((e) => e.new)].join("\n")
          : [item.rfp_title, item.summary, item.new_value].join("\n");
      if (
        (item.change_type === "new_rfp" || SHOWN_UPDATE_CHANGE_TYPES.includes(item.change_type)) &&
        hasClosureOrAwardMarker(closureProbe)
      ) {
        item = { ...item, change_type: "closed_or_awarded" };
      }

      const reviewDecision = shouldNonNewRowNeedReview({
        changeType: item.change_type,
        addedLines: cleanDiff.added_lines,
        removedLines: cleanDiff.removed_lines,
        editedLines: cleanDiff.edited_lines,
        previousContents: parsed.diff.previous_contents,
        rfpId: item.rfp_id,
        rfpTitle: item.rfp_title,
        dueDate: item.due_date,
        confidence: item.confidence,
        threshold,
        hasFallbackReason: Boolean(classified.fallbackReason),
      });

      const needsReview =
        item.change_type === "new_rfp"
          ? reviewDecision.needsReview || quality.forceNeedsReview
          : reviewDecision.needsReview;

      const itemKey = crypto
        .createHash("sha256")
        .update(`${event.dedupeKey}:${idx}:${item.change_type}:${item.rfp_title}:${item.rfp_id}`)
        .digest("hex");

      const isConfirmedRfp = !classified.fallbackReason && item.is_rfp_change;
      const tags = isConfirmedRfp ? ["RFP", "Important"] : [];
      const rfpDetails = {
        ...(item.rfp_details ?? {}),
        full_text: parsed.diff.full_contents || noiseResult.survivingLines.join("\n"),
      };

      // Enrich only by matching RFP number or title to live-page candidates for links/documents
      const normItemId = normalizeRfpNumber(item.rfp_id);
      const normItemTitle = normalizeTitle(item.rfp_title);
      const nonSupportingCandidates = liveCandidates.filter(
        (c) => !detectSupportingDocument(c.cand.title).isSupporting
      );
      const candidatePool =
        supportDoc.isSupporting && nonSupportingCandidates.length > 0
          ? nonSupportingCandidates
          : liveCandidates;
      const titleOnlySupportingAmbiguous =
        supportDoc.isSupporting && !normItemId && nonSupportingCandidates.length > 1;
      const linkedCandidate = titleOnlySupportingAmbiguous
        ? undefined
        : candidatePool.find((c) => {
            const normCandId = normalizeRfpNumber(c.cand.rfpNumber);
            const normCandTitle = normalizeTitle(c.cand.title);
            if (normItemId && normCandId && (normCandId.includes(normItemId) || normItemId.includes(normCandId))) {
              return true;
            }
            if (normItemTitle.length >= 8 && normCandTitle.length >= 8) {
              return normCandTitle.includes(normItemTitle.slice(0, 24)) || normItemTitle.includes(normCandTitle.slice(0, 24));
            }
            return false;
          });
      const supportingCandidate = supportDoc.isSupporting
        ? liveCandidates.find((c) => {
            const normCandTitle = normalizeTitle(c.cand.title);
            return normItemTitle.length >= 6 && normCandTitle.includes(normItemTitle.slice(0, 20));
          })
        : undefined;

      let rfpRowId = linkedCandidate?.rfpRowId ?? null;
      let resolvedTitle = item.rfp_title || "";
      if (needsReview && !resolvedTitle.trim()) {
        resolvedTitle = deriveReviewDisplayTitle(cleanDiff, item.summary);
      }
      const resolvedId = item.rfp_id || "";
      const eduLevel = classifyEducationLevel({
        agency: school.name,
        title: resolvedTitle,
        pageUrl: school.pageUrl,
      });
      const isEduSchool = !isExplicitNonEducationAgency({
        agency: school.name,
        pageUrl: school.pageUrl,
      });
      let firstSeenAsUpdate = false;
      let effectiveNeedsReview = needsReview || titleOnlySupportingAmbiguous;
      if (titleOnlySupportingAmbiguous && !/ambiguous/i.test(item.summary)) {
        item = {
          ...item,
          summary: `${supportDoc.label} without RFP number; parent RFP ambiguous across multiple listings (needs review).`,
        };
      }

      const refPart =
        normalizeRfpNumber(resolvedId) ||
        normalizeTitle(resolvedTitle).replace(/^\d+[a-z]?\s+/, "").slice(0, 80) ||
        String(idx);
      const dayIst = detectedAtDate.toLocaleDateString("en-CA", {
        timeZone: "Asia/Kolkata",
      });
      const dedupeSignature = `pc:conn:${connectionId ?? 0}:school:${school.id}:type:${item.change_type}:ref:${refPart}:day:${dayIst}`;

      const modelName = classified.model || getActiveClassifierModel();
      let existingSig: SameMomentChangeCandidate | undefined = findMatchingSameMomentChange(
        sameMomentChanges,
        claimedSameMomentIds,
        {
          dedupeSignature,
          itemKey,
          resolvedId,
          resolvedTitle,
          cleanAddedLines: cleanDiff.added_lines,
          cleanEditedNewLines: cleanDiff.edited_lines.map((e) => e.new),
        }
      );
      if (!existingSig) {
        const [sigRow] = await db
          .select({
            id: schema.rfpChanges.id,
            changeKey: schema.rfpChanges.changeKey,
            dedupeSignature: schema.rfpChanges.dedupeSignature,
            changeType: schema.rfpChanges.changeType,
            rfpId: schema.rfpChanges.rfpId,
            rfpTitle: schema.rfpChanges.rfpTitle,
            reviewStatus: schema.rfpChanges.reviewStatus,
            notes: schema.rfpChanges.notes,
            adminCorrected: schema.rfpChanges.adminCorrected,
            pipelineVersion: schema.rfpChanges.pipelineVersion,
            needsReclassify: schema.rfpChanges.needsReclassify,
            rawDiff: schema.rfpChanges.rawDiff,
          })
          .from(schema.rfpChanges)
          .where(eq(schema.rfpChanges.dedupeSignature, dedupeSignature))
          .limit(1);
        existingSig = sigRow;
      }

      if (existingSig) {
        claimedSameMomentIds.add(existingSig.id);
        const isPreserved =
          existingSig.adminCorrected ||
          existingSig.reviewStatus !== "new" ||
          existingSig.notes !== "";
        const shouldReprocessInPlace =
          !isPreserved &&
          (existingSig.pipelineVersion !== CURRENT_PIPELINE_VERSION ||
            existingSig.needsReclassify ||
            Boolean(options?.replaceChangeId) ||
            Boolean(options?.forceReclassify));
        if (isPreserved || !shouldReprocessInPlace) {
          matchedExistingIds.push(existingSig.id);
          if (options?.replaceChangeId === existingSig.id) {
            replacedTargetUsed = true;
          }
          continue;
        }
      }

      if (effectiveNeedsReview) anyNeedsReview = true;

      const incomingDocsForRfp = mergeDocuments(
        diffLinks.documents,
        supportingCandidate?.cand.documents ?? []
      );
      if (rfpRowId && incomingDocsForRfp.length > 0) {
        const [parentRow] = await db
          .select({ id: schema.rfps.id, documents: schema.rfps.documents, detailUrl: schema.rfps.detailUrl, linksFound: schema.rfps.linksFound })
          .from(schema.rfps)
          .where(eq(schema.rfps.id, rfpRowId))
          .limit(1);
        if (parentRow) {
          await db
            .update(schema.rfps)
            .set({
              documents: mergeDocuments(parentRow.documents ?? [], incomingDocsForRfp),
              detailUrl: parentRow.detailUrl || diffLinks.detailUrl || "",
              linksFound: parentRow.linksFound || incomingDocsForRfp.length > 0,
              lastSeenAt: new Date(),
            })
            .where(eq(schema.rfps.id, parentRow.id));
        }
      }

      if (!rfpRowId && (hasDiffLinks || Boolean(resolvedTitle || resolvedId))) {
        const title = resolvedTitle || school.name;
        const rfpNumber = resolvedId;
        const rfpKey = computeStableRfpKey(title, rfpNumber);
        const cKey = computeCanonicalRfpKey(agencyId, rfpNumber, title, item.due_date || "");
        let [existingRfp] = await db
          .select()
          .from(schema.rfps)
          .where(
            or(
              and(eq(schema.rfps.schoolId, school.id), eq(schema.rfps.rfpKey, rfpKey)),
              eq(schema.rfps.canonicalKey, cKey)
            )
          )
          .limit(1);

        if (!existingRfp && supportDoc.isSupporting && normItemId.length >= 3) {
          const schoolRfps = await db
            .select()
            .from(schema.rfps)
            .where(eq(schema.rfps.schoolId, school.id))
            .limit(100);
          existingRfp =
            schoolRfps.find(
              (r) =>
                !detectSupportingDocument(r.title).isSupporting &&
                (normalizeRfpNumber(r.rfpNumber) === normItemId ||
                  normalizeRfpNumber(r.title).includes(normItemId))
            ) ?? existingRfp;
        }

        if (existingRfp) {
          const isExistingClosed =
            existingRfp.status === "closed" ||
            existingRfp.status === "awarded" ||
            existingRfp.status === "cancelled" ||
            hasClosureOrAwardMarker(existingRfp.status);

          if (SHOWN_UPDATE_CHANGE_TYPES.includes(item.change_type) && isExistingClosed) {
            item = { ...item, change_type: "closed_or_awarded" };
            effectiveNeedsReview = false;
          }

          const nextRfpStatus =
            item.change_type === "closed_or_awarded"
              ? /\baward/i.test(`${item.summary} ${item.new_value}`)
                ? "awarded"
                : "closed"
              : existingRfp.status;

          const nextRfpDueDate =
            item.change_type === "due_date_changed" && (item.due_date || item.new_value)
              ? item.due_date || item.new_value
              : existingRfp.dueDate;

          await db
            .update(schema.rfps)
            .set({
              agency: existingRfp.agency || school.name,
              agencyId: existingRfp.agencyId ?? agencyId,
              isEducation: isEduSchool,
              educationLevel: eduLevel,
              dueDate: nextRfpDueDate,
              status: nextRfpStatus,
              detailUrl: existingRfp.detailUrl || diffLinks.detailUrl || "",
              documents: mergeDocuments(existingRfp.documents ?? [], incomingDocsForRfp),
              linksFound: existingRfp.linksFound || hasDiffLinks || incomingDocsForRfp.length > 0,
              lastSeenAt: new Date(),
            })
            .where(eq(schema.rfps.id, existingRfp.id));
          rfpRowId = existingRfp.id;
        } else {
          if (SHOWN_UPDATE_CHANGE_TYPES.includes(item.change_type)) {
            firstSeenAsUpdate = true;
          }
          const initialStatus =
            item.change_type === "closed_or_awarded"
              ? /\baward/i.test(`${item.summary} ${item.new_value}`)
                ? "awarded"
                : "closed"
              : supportDoc.isSupporting
                ? "existing"
                : "open";
          const [insertedRfp] = await db
            .insert(schema.rfps)
            .values({
              connectionId,
              schoolId: school.id,
              agencyId,
              agency: school.name,
              isEducation: isEduSchool,
              educationLevel: eduLevel,
              canonicalKey: cKey,
              rfpKey,
              title,
              rfpNumber,
              dueDate: item.due_date || "",
              status: initialStatus,
              isBaseline: supportDoc.isSupporting,
              detailUrl: diffLinks.detailUrl || "",
              documents: incomingDocsForRfp,
              sourcePageUrl: school.pageUrl,
              sourceNotice: firstSeenAsUpdate ? "first seen as an update" : "",
              linksFound: hasDiffLinks || incomingDocsForRfp.length > 0,
              firstSeenAt: new Date(),
              lastSeenAt: new Date(),
            })
            .onConflictDoNothing()
            .returning({ id: schema.rfps.id });
          rfpRowId = insertedRfp?.id ?? null;
        }
      }

      const rowLinksUnavailable =
        linksUnavailable &&
        !rfpRowId &&
        !(linkedCandidate?.cand.linksFound);

      const effectiveDueDate =
        item.change_type === "due_date_changed" && (item.due_date || item.new_value)
          ? item.due_date || item.new_value
          : item.due_date || linkedCandidate?.cand.dueDate || "";
      const effectiveDueDateParsed = parseDueDateToIso(effectiveDueDate) ?? "";

      const newFields = {
        connectionId,
        changeKey: itemKey,
        dedupeSignature,
        schoolId: school.id,
        agencyId,
        agencyName: school.name,
        isEducation: isEduSchool,
        educationLevel: eduLevel,
        rfpRowId,
        linksUnavailable: rowLinksUnavailable,
        sourceNotice: firstSeenAsUpdate ? "first seen as an update" : "",
        detectedAt: new Date(parsed.diff.detected_at),
        changeType: item.change_type,
        rfpTitle: resolvedTitle,
        rfpId: resolvedId,
        dueDate: effectiveDueDate,
        dueDateParsed: effectiveDueDateParsed,
        oldValue: item.old_value || "",
        newValue: item.new_value || "",
        summary: item.summary,
        confidence: item.confidence,
        classifierModel: modelName,
        pipelineVersion: CURRENT_PIPELINE_VERSION,
        needsReclassify: false,
        needsReview: effectiveNeedsReview,
        isImportant: isConfirmedRfp,
        tags,
        rfpDetails,
        rawDiff: cleanDiff as unknown as Record<string, unknown>,
        aiSummary: parsed.aiSummary,
        aiPriorityScore: parsed.aiPriorityScore,
        updatedAt: new Date(),
      };

      if (existingSig) {
        matchedExistingIds.push(existingSig.id);
        const { changeKey: _omitKey, ...updateFields } = newFields;
        await db
          .update(schema.rfpChanges)
          .set(updateFields)
          .where(eq(schema.rfpChanges.id, existingSig.id));
        createdChangeIds.push(existingSig.id);
        if (options?.replaceChangeId && options.replaceChangeId !== existingSig.id && !replacedTargetUsed) {
          await db
            .delete(schema.rfpChanges)
            .where(
              and(
                eq(schema.rfpChanges.id, options.replaceChangeId),
                eq(schema.rfpChanges.reviewStatus, "new"),
                eq(schema.rfpChanges.notes, "")
              )
            );
          replacedTargetUsed = true;
        } else if (options?.replaceChangeId === existingSig.id) {
          replacedTargetUsed = true;
        }
      } else if (options?.replaceChangeId && !replacedTargetUsed) {
        await db
          .update(schema.rfpChanges)
          .set(newFields)
          .where(
            and(
              eq(schema.rfpChanges.id, options.replaceChangeId),
              eq(schema.rfpChanges.reviewStatus, "new"),
              eq(schema.rfpChanges.notes, "")
            )
          );
        createdChangeIds.push(options.replaceChangeId);
        replacedTargetUsed = true;
      } else {
        const inserted = await db
          .insert(schema.rfpChanges)
          .values({
            ...newFields,
            reviewStatus: "new",
            notes: "",
          })
          .onConflictDoNothing()
          .returning({ id: schema.rfpChanges.id });

        if (inserted[0]) {
          createdChangeIds.push(inserted[0].id);
        }
      }

      // Item 4: Sync current due_date_parsed on earlier new_rfp rows for this RFP so Hide past due uses current date
      if (item.change_type === "due_date_changed" && rfpRowId && effectiveDueDateParsed) {
        await db
          .update(schema.rfpChanges)
          .set({
            dueDate: effectiveDueDate,
            dueDateParsed: effectiveDueDateParsed,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(schema.rfpChanges.rfpRowId, rfpRowId),
              eq(schema.rfpChanges.changeType, "new_rfp")
            )
          );
      }
    }

    // If replaceChangeId was passed and classifier returned 0 RFP items (all not_relevant), hide that row
    if (options?.replaceChangeId && createdChangeIds.length === 0) {
      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "not_relevant",
          needsReview: false,
          isImportant: false,
          tags: [],
          pipelineVersion: CURRENT_PIPELINE_VERSION,
          needsReclassify: false,
          summary: "Classifier marked all items not_relevant",
          rawDiff: cleanDiff as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.rfpChanges.id, options.replaceChangeId),
            eq(schema.rfpChanges.reviewStatus, "new"),
            eq(schema.rfpChanges.notes, "")
          )
        );
    }

    const allLinkedIds = Array.from(new Set([...createdChangeIds, ...matchedExistingIds]));
    if (createdChangeIds.length > 0) {
      try {
        const { triggerAssignmentForChanges } = await import("@/lib/sheets/assignTrigger");
        await triggerAssignmentForChanges(createdChangeIds, { respectStartFrom: true });
      } catch (err) {
        console.warn("[assign] Non-blocking assignment trigger error:", err);
      }
    }
    const outcome =
      allLinkedIds.length === 0
        ? "filtered_noise"
        : anyNeedsReview
          ? "needs_review"
          : "saved";

    const firstMatchedItem = classified.items[0];
    const matchedHint = firstMatchedItem?.rfp_title
      ? `"${firstMatchedItem.rfp_title.slice(0, 80)}"${firstMatchedItem.rfp_id ? ` (${firstMatchedItem.rfp_id})` : ""}`
      : `#${matchedExistingIds[0]}`;
    const details =
      createdChangeIds.length > 0
        ? `Saved ${createdChangeIds.length} RFP change(s)${classified.fallbackReason ? ` (${classified.fallbackReason})` : ""}`
        : matchedExistingIds.length > 0
          ? `Duplicate of existing RFP ${matchedHint} — already tracked`
          : "Classifier marked all items not_relevant";

    await db.insert(schema.processingLog).values({
      webhookEventId,
      schoolId: school.id,
      changeKey: event.dedupeKey,
      outcome,
      details,
    });

    await db
      .update(schema.webhookEvents)
      .set({ processStatus: "processed" })
      .where(eq(schema.webhookEvents.id, webhookEventId));

    await refreshSchoolContentState(school.id, {
      contentSeenAt: new Date(parsed.diff.detected_at),
      contentChangedAt: new Date(parsed.diff.detected_at),
      contentText: parsed.diff.full_contents ?? "",
      hasDiffLines: true,
    });

    if (!isTestEvent && parsed.checkId) {
      await finalizeCheckLedgerOutcome({
        connectionId,
        pageId: parsed.diff.page_id,
        checkId: parsed.checkId,
        schoolId: school.id,
        webhookEventId,
        outcome: "analysed",
        outcomeDetail:
          createdChangeIds.length > 0
            ? anyNeedsReview
              ? "needs_review"
              : "rfp_changes_saved"
            : matchedExistingIds.length > 0
              ? "duplicate_rfp_change_exists"
              : "not_relevant",
        linkedChangeIds: allLinkedIds,
        contentHash: currentHash,
        previousContentHash: prevHash,
      });
    }

    return {
      status: outcome === "filtered_noise" ? "filtered_noise" : anyNeedsReview ? "needs_review" : "saved",
      details,
      createdChangeIds,
    };
  } catch (err) {
    if (err instanceof ClassifierRateLimitError || err instanceof ClassifierDailyQuotaError) {
      try {
        const p = (event.parsedBody ?? {}) as Record<string, unknown>;
        const pId = String((p.page as Record<string, unknown> | undefined)?.id ?? "");
        const cId = String(p.id ?? "");
        if (pId && cId) {
          await finalizeCheckLedgerOutcome({
            connectionId: event.connectionId ?? 1,
            pageId: pId,
            checkId: cId,
            webhookEventId,
            outcome: "pending",
            outcomeDetail: "waiting_for_model_quota",
          });
        }
      } catch {
        // non-fatal
      }
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    const nextAttempts = (event.classificationAttempts ?? 0) + 1;
    const transientDbFailure = isTransientDbError(err) && nextAttempts <= 5;

    try {
      await withDbRetry(async (freshDb) => {
        await freshDb
          .update(schema.webhookEvents)
          .set({
            processStatus: transientDbFailure ? "pending" : "failed",
            processingStartedAt: transientDbFailure ? null : undefined,
            classificationAttempts: transientDbFailure ? nextAttempts : undefined,
            error: transientDbFailure
              ? `Transient DB error (pending retry ${nextAttempts}/5): ${message}`
              : message,
          })
          .where(eq(schema.webhookEvents.id, webhookEventId));

        await freshDb.insert(schema.processingLog).values({
          webhookEventId,
          changeKey: event.dedupeKey,
          outcome: transientDbFailure ? "transient_error_retry" : "error",
          details: transientDbFailure
            ? `Transient DB error (attempt ${nextAttempts}/5, queued for retry): ${message}`
            : message,
        });
      });
    } catch {
      // Best-effort status persistence if database itself remains unreachable
    }

    throw err;
  }
}
