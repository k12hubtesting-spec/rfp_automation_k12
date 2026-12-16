import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, gte, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { DEFAULT_VISIBLE_CHANGE_TYPES } from "@/config/classifier";
import { getTodayIstDateString, parseDueDateToIso } from "@/lib/dateUtils";
import {
  connectionOrSharedScopeCondition,
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { stripBlockedFields } from "@/lib/accessPolicy";
import { parseMarkdownDiffLines, parsePageCrawlWebhookPayload } from "@/lib/pagecrawl/parsePayload";
import { deriveFilterReason, describeMatchedChangeLocation } from "@/lib/pipeline/filterReason";
import { NormalizedDiff } from "@/lib/pagecrawl/types";

const QUICK_SIGNAL_RE =
  /\b(rfp|rfq|rfqu|rfb|rfi|rfs|itb|ifb|itn|csp|noi|cmar|solicitation|addendum|bid\s*#|proposal|due\s*date|closing\s*date|form\s*470)\b/i;

function extractDiffLinesFromMarkdown(md: string): string {
  if (!md) return "";
  const lines = md
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l !== "# Element");
  const changed = lines.filter((l) => /[~*]/.test(l) || /^[+-]\s/.test(l));
  const picked = changed.length > 0 ? changed : lines;
  return picked.slice(0, 12).join("\n").slice(0, 600);
}

export type FilteredCategory =
  | "duplicate"
  | "not_relevant"
  | "filtered_noise"
  | "no_content_change"
  | "unreadable_content"
  | "baseline"
  | "past_due"
  | "non_new_rfp"
  | "rejected_webhook";

export interface DuplicateMatchInfo {
  pairId: number;
  rfpTitle: string;
  rfpNumber: string;
  schoolName: string;
  sourceKey: string;
  similarity: number;
  matchedChangeId?: number | null;
  matchedLocation?: string;
  matchedDetectedAt?: string;
}

export interface FilteredReportItem {
  uid: string;
  refKind: "check_ledger" | "rfp_change" | "webhook_attempt" | "processing_log" | "possible_duplicate";
  refId: number;
  inspectChangeId?: number | null;
  schoolId: number | null;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  sourceKey: string;
  sourcePath: string;
  captureLabel: string;
  pageId: string;
  checkId: string;
  timestamp: string;
  category: FilteredCategory;
  reason: string;
  duplicateOf?: DuplicateMatchInfo;
  diffLines: string;
  diffSummary?: {
    addedLines: string[];
    editedLines: Array<{ old: string; new: string }>;
    removedLines: string[];
  };
  rfpId: string;
  rfpTitle: string;
  dueDate: string;
  hasProcurementSignal: boolean;
  canRestore: boolean;
  userTrainedNotRelevant?: boolean;
  reviewStatus?: "new" | "reviewed" | "flagged";
}

function getWindowStart(windowKey: string): Date | null {
  const now = Date.now();
  switch (windowKey) {
    case "2h":
      return new Date(now - 2 * 3600_000);
    case "24h":
      return new Date(now - 24 * 3600_000);
    case "7d":
      return new Date(now - 7 * 24 * 3600_000);
    case "30d":
      return new Date(now - 30 * 24 * 3600_000);
    case "all":
      return null;
    default:
      return new Date(now - 24 * 3600_000);
  }
}

function formatCaptureLabel(sourcePath: string): string {
  switch (sourcePath) {
    case "live_webhook":
      return "Live Webhook";
    case "poll_sync":
      return "Poll Sync";
    case "reconcile":
      return "Reconcile Sync";
    case "history":
      return "History Import";
    case "analyze_all":
      return "Content Audit";
    case "import":
      return "Import";
    default:
      if (sourcePath.startsWith("/api/webhooks/pagecrawl")) return "Webhook Attempt";
      return sourcePath;
  }
}

function buildDiffSummaryFromRaw(
  rawDiff: unknown,
  fallbackOld = "",
  fallbackNew = ""
): {
  diffSummary?: FilteredReportItem["diffSummary"];
  diffLines: string;
} {
  const d = (rawDiff ?? {}) as Partial<NormalizedDiff>;
  const addedLines = Array.isArray(d.added_lines)
    ? d.added_lines.map((l) => String(l ?? "").trim()).filter(Boolean).slice(0, 12)
    : [];
  const editedLines = Array.isArray(d.edited_lines)
    ? d.edited_lines
        .map((e) => ({
          old: String(e?.old ?? "").trim(),
          new: String(e?.new ?? "").trim(),
        }))
        .filter((e) => e.old || e.new)
        .slice(0, 12)
    : [];
  const removedLines = Array.isArray(d.removed_lines)
    ? d.removed_lines.map((l) => String(l ?? "").trim()).filter(Boolean).slice(0, 12)
    : [];

  if (addedLines.length === 0 && editedLines.length === 0 && removedLines.length === 0) {
    if (fallbackOld || fallbackNew) {
      if (fallbackOld && fallbackNew && fallbackOld !== fallbackNew) {
        editedLines.push({ old: fallbackOld.trim(), new: fallbackNew.trim() });
      } else if (fallbackNew) {
        addedLines.push(fallbackNew.trim());
      } else if (fallbackOld) {
        removedLines.push(fallbackOld.trim());
      }
    }
  }

  const lines = [
    ...addedLines.map((l) => `+ ${l}`),
    ...editedLines.map((e) => `~ ${e.old} -> ${e.new}`),
    ...removedLines.map((l) => `- ${l}`),
  ];
  const hasAny = addedLines.length > 0 || editedLines.length > 0 || removedLines.length > 0;
  return {
    diffSummary: hasAny ? { addedLines, editedLines, removedLines } : undefined,
    diffLines: (lines.join("\n") || `${fallbackOld} ${fallbackNew}`.trim()).slice(0, 600),
  };
}

function buildDiffSummaryFromMarkdown(md: string): {
  diffSummary?: FilteredReportItem["diffSummary"];
  diffLines: string;
} {
  if (!md || !md.trim()) return { diffLines: "" };
  const parsed = parseMarkdownDiffLines(md);
  const addedLines = parsed.added_lines.slice(0, 12);
  const editedLines = parsed.edited_lines.slice(0, 12);
  const removedLines = parsed.removed_lines.slice(0, 12);
  const hasAny = addedLines.length > 0 || editedLines.length > 0 || removedLines.length > 0;
  if (hasAny) {
    const lines = [
      ...addedLines.map((l) => `+ ${l}`),
      ...editedLines.map((e) => `~ ${e.old} -> ${e.new}`),
      ...removedLines.map((l) => `- ${l}`),
    ];
    return {
      diffSummary: { addedLines, editedLines, removedLines },
      diffLines: lines.join("\n").slice(0, 600),
    };
  }
  return { diffLines: extractDiffLinesFromMarkdown(md) };
}

function extractDiffLinesFromWebhookBody(rawBodyObj: Record<string, unknown> | null | undefined): {
  diffSummary?: FilteredReportItem["diffSummary"];
  diffLines: string;
} {
  if (!rawBodyObj) return { diffLines: "" };
  const md =
    typeof rawBodyObj.markdown_difference === "string"
      ? rawBodyObj.markdown_difference
      : typeof rawBodyObj.human_difference === "string"
        ? rawBodyObj.human_difference
        : "";
  if (!md) return { diffLines: "" };
  return buildDiffSummaryFromMarkdown(md);
}

function classifyLedgerCategory(
  outcome: string,
  outcomeDetail: string,
  logDetail = ""
): FilteredCategory {
  const detail = outcomeDetail.toLowerCase();
  const log = logDetail.toLowerCase();
  if (outcome === "duplicate" || detail.includes("duplicate") || log.includes("deduplicated")) {
    return "duplicate";
  }
  if (outcome === "no_content_change") return "no_content_change";
  if (outcome === "unreadable_content") return "unreadable_content";
  if (detail.includes("baseline")) return "baseline";
  if (detail.includes("not_relevant")) return "not_relevant";
  return "filtered_noise";
}

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const detailKind = sp.get("refKind")?.trim();
  const detailId = Number(sp.get("id") || "0");

  if (detailKind === "check_ledger" && Number.isInteger(detailId) && detailId > 0) {
    const db = getDb();
    const [ledgerRow] = await db
      .select({
        cl: schema.checkLedger,
        schoolName: schema.schools.name,
        schoolUrl: schema.schools.pageUrl,
        pagecrawlLink: schema.schools.pagecrawlLink,
        parsedBody: schema.webhookEvents.parsedBody,
        receivedAt: schema.webhookEvents.receivedAt,
      })
      .from(schema.checkLedger)
      .leftJoin(schema.schools, eq(schema.checkLedger.schoolId, schema.schools.id))
      .leftJoin(schema.webhookEvents, eq(schema.checkLedger.webhookEventId, schema.webhookEvents.id))
      .where(eq(schema.checkLedger.id, detailId))
      .limit(1);

    if (!ledgerRow) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    let logDetail = "";
    if (ledgerRow.cl.webhookEventId) {
      const logQuery = db
        .select({ details: schema.processingLog.details })
        .from(schema.processingLog)
        .where(eq(schema.processingLog.webhookEventId, ledgerRow.cl.webhookEventId));
      const [logRow] = await (
        "id" in schema.processingLog && schema.processingLog.id
          ? logQuery.orderBy(desc(schema.processingLog.id)).limit(1)
          : logQuery.limit(1)
      );
      logDetail = logRow?.details ?? "";
    }

    const bodyObj = (ledgerRow.parsedBody ?? null) as Record<string, unknown> | null;
    const parsedWebhook = bodyObj ? parsePageCrawlWebhookPayload(bodyObj) : null;
    const diff = parsedWebhook?.diff ?? {
      page_id: ledgerRow.cl.pageId,
      school_name: ledgerRow.schoolName ?? `Page #${ledgerRow.cl.pageId}`,
      page_url: ledgerRow.schoolUrl ?? "",
      pagecrawl_link: ledgerRow.pagecrawlLink ?? "",
      added_lines: [],
      removed_lines: [],
      edited_lines: [],
      labels: [],
      detected_at: (ledgerRow.receivedAt ?? new Date()).toISOString(),
    };
    const schoolName = ledgerRow.schoolName ?? diff.school_name;
    const schoolUrl = ledgerRow.schoolUrl || diff.page_url || "";
    const pagecrawlLink = ledgerRow.pagecrawlLink || diff.pagecrawl_link || "";

    const [{ extractStructuredListingIfCertain, RFP_NUMBER_SIGNAL_REGEX, DATE_SIGNAL_REGEX }, { extractLinksFromHtml }] =
      await Promise.all([
        import("@/lib/pipeline/classifier"),
        import("@/lib/scraper/extractRfpCandidates"),
      ]);
    const structured = extractStructuredListingIfCertain(diff)?.[0];
    const allDiffText = [
      ...diff.added_lines,
      ...diff.edited_lines.map((e) => e.new),
      ...diff.removed_lines,
    ].join(" ");
    const rfpTitle =
      structured?.rfp_title ||
      diff.added_lines[0] ||
      diff.edited_lines[0]?.new ||
      diff.removed_lines[0] ||
      "";
    const rfpId =
      structured?.rfp_id ||
      allDiffText.match(RFP_NUMBER_SIGNAL_REGEX)?.[0]?.trim() ||
      "";
    const dueDate =
      structured?.due_date ||
      allDiffText.match(DATE_SIGNAL_REGEX)?.[0]?.trim() ||
      "";

    const extractedLinks =
      schoolUrl && /^https?:\/\//i.test(schoolUrl) && typeof bodyObj?.html_difference === "string"
        ? extractLinksFromHtml(bodyObj.html_difference, schoolUrl)
        : { documents: [], detailUrl: "" };

    let ledgerStatus: "new" | "reviewed" | "flagged" = "new";
    if (schema.hiddenSampleReviews) {
      try {
        const [stRow] = await db
          .select({ verdict: schema.hiddenSampleReviews.verdict })
          .from(schema.hiddenSampleReviews)
          .where(
            and(
              eq(schema.hiddenSampleReviews.refKind, "check_ledger_status"),
              eq(schema.hiddenSampleReviews.refId, detailId)
            )
          )
          .limit(1);
        if (stRow?.verdict === "reviewed" || stRow?.verdict === "flagged" || stRow?.verdict === "new") {
          ledgerStatus = stRow.verdict;
        }
      } catch {}
    }

    const isDuplicateLedger =
      classifyLedgerCategory(ledgerRow.cl.outcome, ledgerRow.cl.outcomeDetail, logDetail) === "duplicate";
    const linkedIds = Array.isArray(ledgerRow.cl.linkedChangeIds) ? ledgerRow.cl.linkedChangeIds : [];
    const todayDetailIst = getTodayIstDateString();
    let duplicateReason = "";
    let duplicateMatch:
      | {
          matchedChangeId: number | null;
          matchedTitle: string;
          matchedNumber: string;
          matchedLocation: string;
          matchedDetectedAt: string;
          similarity: number;
        }
      | undefined;
    if (isDuplicateLedger) {
      let matchedTarget:
        | {
            id?: number;
            rfpTitle: string;
            rfpId: string;
            changeType?: string;
            needsReview?: boolean;
            dueDateParsed?: string;
            detectedAt?: Date | string;
          }
        | undefined;
      if (linkedIds.length > 0 && "rfpTitle" in schema.rfpChanges) {
        try {
          const [m] = await db
            .select({
              id: schema.rfpChanges.id,
              rfpTitle: schema.rfpChanges.rfpTitle,
              rfpId: schema.rfpChanges.rfpId,
              changeType: schema.rfpChanges.changeType,
              needsReview: schema.rfpChanges.needsReview,
              dueDateParsed: schema.rfpChanges.dueDateParsed,
              detectedAt: schema.rfpChanges.detectedAt,
            })
            .from(schema.rfpChanges)
            .where(eq(schema.rfpChanges.id, linkedIds[0]))
            .limit(1);
          if (m) matchedTarget = m;
        } catch {}
      }
      const targetName = matchedTarget?.rfpTitle || rfpTitle || matchedTarget?.rfpId || rfpId;
      const targetNum = matchedTarget?.rfpId || rfpId;
      const matchedLoc = matchedTarget?.changeType
        ? describeMatchedChangeLocation(matchedTarget, todayDetailIst, DEFAULT_VISIBLE_CHANGE_TYPES)
        : "Filtered-Out Records / Archive";
      const matchedDet =
        matchedTarget?.detectedAt instanceof Date
          ? matchedTarget.detectedAt.toISOString()
          : matchedTarget?.detectedAt
            ? String(matchedTarget.detectedAt)
            : "";
      duplicateReason = targetName
        ? `Duplicate of "${targetName}"${targetNum && targetNum !== targetName ? ` (${targetNum})` : ""} — currently in ${matchedLoc}`
        : `Duplicate check — matching RFP listing already tracked (${matchedLoc})`;
      duplicateMatch = {
        matchedChangeId: matchedTarget?.id ?? linkedIds[0] ?? null,
        matchedTitle: targetName || "",
        matchedNumber: targetNum || "",
        matchedLocation: matchedLoc,
        matchedDetectedAt: matchedDet,
        similarity: 1,
      };
    }

    const changeTypeGuess = isDuplicateLedger
      ? "duplicate"
      : ledgerRow.cl.outcomeDetail.includes("not_relevant")
        ? "not_relevant"
        : ledgerRow.cl.outcomeDetail.includes("noise") || ledgerRow.cl.outcome === "filtered_noise"
          ? "filtered_noise"
          : "other";
    const cleanLogDetail = logDetail && /^saved\s+\d+/i.test(logDetail.trim()) ? "" : logDetail;
    const explicitReason = isDuplicateLedger
      ? duplicateReason
      : cleanLogDetail || ledgerRow.cl.outcomeDetail || ledgerRow.cl.outcome;

    const detail = {
      id: ledgerRow.cl.id,
      schoolName,
      schoolUrl,
      pagecrawlLink,
      sourceKey: "pagecrawl",
      agencyName: schoolName,
      postedDate: "",
      rfpStatus: "",
      sourceNotice: formatCaptureLabel(ledgerRow.cl.sourcePath),
      assigneeName: "",
      detectedAt: diff.detected_at,
      changeType: changeTypeGuess,
      rfpTitle,
      rfpId,
      dueDate,
      oldValue: diff.removed_lines.join(" | ").slice(0, 400),
      newValue: [...diff.added_lines, ...diff.edited_lines.map((e) => `${e.old} -> ${e.new}`)].join(" | ").slice(0, 400),
      summary: explicitReason,
      confidence: 0,
      needsReview: true,
      isImportant: false,
      tags: isDuplicateLedger ? ["duplicate"] : [],
      ...(duplicateMatch ? { duplicateMatch } : {}),
      linksUnavailable: extractedLinks.documents.length === 0 && !extractedLinks.detailUrl,
      detailUrl: extractedLinks.detailUrl,
      documents: extractedLinks.documents,
      rfpDetails: {
        agency: schoolName,
        full_text: diff.full_contents || diff.context || "",
      },
      reviewStatus: ledgerStatus,
      adminCorrected: ledgerRow.cl.adminPreserved,
      notes: "",
      rawDiff: {
        ...diff,
        markdown_difference: typeof bodyObj?.markdown_difference === "string" ? bodyObj.markdown_difference : "",
      },
      aiSummary: parsedWebhook?.aiSummary ?? "",
      aiPriorityScore: parsedWebhook?.aiPriorityScore ?? null,
      filterReason: deriveFilterReason({
        explicitReason,
        changeType: changeTypeGuess,
        userTrainedNotRelevant: ledgerRow.cl.outcomeDetail === "user_marked_not_relevant",
        dueDate,
        needsReview: true,
      }),
      updateHistory: [],
    };

    return NextResponse.json({
      detail: stripBlockedFields(detail, authCheck.policy, authCheck.effectiveRole),
    });
  }

  const windowKey = sp.get("window") || "24h";
  const categoryFilter = sp.get("category")?.trim() || "all";
  const q = sp.get("q")?.trim().toLowerCase() || "";
  const pageNum = Math.max(1, Number(sp.get("page") || "1") || 1);
  const limit = Math.min(25, Math.max(1, Number(sp.get("limit") || "25") || 25));

  const windowStart = getWindowStart(windowKey);
  const allowedIds = await getAllowedConnectionIds(authCheck.user, null, authCheck.policy);
  const schoolScope = connectionScopeCondition(schema.schools.connectionId, allowedIds);
  const changeScope = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const db = getDb();
  const todayIst = getTodayIstDateString();

  // 1. Check Ledger items (all checks evaluated in window)
  const ledgerConds = [
    or(isNull(schema.checkLedger.schoolId), eq(schema.schools.isTest, false)),
  ];
  if (schoolScope) ledgerConds.push(schoolScope);
  if (windowStart) ledgerConds.push(gte(schema.checkLedger.updatedAt, windowStart));

  // 2. Hidden / non-new / past-due rfp_changes items in window
  const rcConds = [
    or(isNull(schema.rfpChanges.schoolId), eq(schema.schools.isTest, false)),
    or(
      inArray(schema.rfpChanges.changeType, ["not_relevant", "filtered_noise"]),
      sql`${schema.rfpChanges.dueDateParsed} IS NOT NULL AND ${schema.rfpChanges.dueDateParsed} <> '' AND ${schema.rfpChanges.dueDateParsed} < ${todayIst}`,
      and(
        eq(schema.rfpChanges.needsReview, false),
        notInArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES])
      )
    ),
  ];
  if (changeScope) rcConds.push(changeScope);
  if (windowStart) rcConds.push(gte(schema.rfpChanges.createdAt, windowStart));

  const attemptConds = [];
  if (allowedIds !== null) {
    if (allowedIds.length > 0) {
      attemptConds.push(or(isNull(schema.webhookAttempts.connectionId), inArray(schema.webhookAttempts.connectionId, allowedIds)));
    } else {
      attemptConds.push(isNull(schema.webhookAttempts.connectionId));
    }
  }
  if (windowStart) attemptConds.push(gte(schema.webhookAttempts.attemptedAt, windowStart));

  const hasProcessingLogFull = Boolean(
    schema.processingLog &&
      "processedAt" in schema.processingLog &&
      schema.processingLog.processedAt
  );
  const plConds = hasProcessingLogFull
    ? [
        eq(schema.schools.isTest, false),
        inArray(schema.processingLog.outcome, ["filtered_noise", "baseline"]),
      ]
    : [];
  if (hasProcessingLogFull && schoolScope) plConds.push(schoolScope);
  if (hasProcessingLogFull && windowStart) {
    plConds.push(gte(schema.processingLog.processedAt, windowStart));
  }

  const hasPossibleDuplicates = Boolean(schema.possibleDuplicates);
  const dupConds = hasPossibleDuplicates
    ? [eq(schema.possibleDuplicates.status, "pending")]
    : [];
  if (hasPossibleDuplicates && windowStart) {
    dupConds.push(gte(schema.possibleDuplicates.createdAt, windowStart));
  }

  const INDEX_ROW_CAP = 5000;
  const [ledgerRows, rcRows, attemptRows, undoCountRows, plExtraRows, dupPairs] = await Promise.all([
    db
      .select({
        id: schema.checkLedger.id,
        schoolId: schema.checkLedger.schoolId,
        schoolName: sql<string>`COALESCE(${schema.schools.name}, 'Page #' || ${schema.checkLedger.pageId})`,
        schoolUrl: sql<string>`COALESCE(${schema.schools.pageUrl}, '')`,
        pagecrawlLink: sql<string>`COALESCE(${schema.schools.pagecrawlLink}, '')`,
        sourcePath: schema.checkLedger.sourcePath,
        pageId: schema.checkLedger.pageId,
        checkId: schema.checkLedger.checkId,
        receivedAt: schema.checkLedger.receivedAt,
        updatedAt: schema.checkLedger.updatedAt,
        outcome: schema.checkLedger.outcome,
        outcomeDetail: schema.checkLedger.outcomeDetail,
        linkedChangeIds: schema.checkLedger.linkedChangeIds,
        adminPreserved: schema.checkLedger.adminPreserved,
        webhookEventId: schema.checkLedger.webhookEventId,
      })
      .from(schema.checkLedger)
      .leftJoin(schema.schools, eq(schema.checkLedger.schoolId, schema.schools.id))
      .where(and(...ledgerConds))
      .orderBy(desc(schema.checkLedger.updatedAt))
      .limit(INDEX_ROW_CAP),
    db
      .select({
        id: schema.rfpChanges.id,
        schoolId: schema.rfpChanges.schoolId,
        schoolName: sql<string>`COALESCE(${schema.schools.name}, ${schema.rfpChanges.agencyName}, 'Direct Source')`,
        schoolUrl: sql<string>`COALESCE(${schema.schools.pageUrl}, '')`,
        pagecrawlLink: sql<string>`COALESCE(${schema.schools.pagecrawlLink}, '')`,
        sourceKey: schema.rfpChanges.sourceKey,
        changeType: schema.rfpChanges.changeType,
        rfpId: schema.rfpChanges.rfpId,
        rfpTitle: schema.rfpChanges.rfpTitle,
        dueDate: schema.rfpChanges.dueDate,
        dueDateParsed: schema.rfpChanges.dueDateParsed,
        oldValue: schema.rfpChanges.oldValue,
        newValue: schema.rfpChanges.newValue,
        summary: schema.rfpChanges.summary,
        reviewStatus: schema.rfpChanges.reviewStatus,
        adminCorrected: schema.rfpChanges.adminCorrected,
        createdAt: schema.rfpChanges.createdAt,
        detectedAt: schema.rfpChanges.detectedAt,
      })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(and(...rcConds))
      .orderBy(desc(schema.rfpChanges.createdAt))
      .limit(INDEX_ROW_CAP),
    db
      .select({
        id: schema.webhookAttempts.id,
        attemptedAt: schema.webhookAttempts.attemptedAt,
        route: schema.webhookAttempts.route,
        result: schema.webhookAttempts.result,
        httpStatus: schema.webhookAttempts.httpStatus,
        reason: schema.webhookAttempts.reason,
      })
      .from(schema.webhookAttempts)
      .where(attemptConds.length > 0 ? and(...attemptConds) : undefined)
      .orderBy(desc(schema.webhookAttempts.attemptedAt))
      .limit(INDEX_ROW_CAP),
    Promise.resolve(
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.rfpChanges)
        .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
        .where(
          and(
            or(isNull(schema.rfpChanges.schoolId), eq(schema.schools.isTest, false)),
            eq(schema.rfpChanges.changeType, "not_relevant"),
            sql`${schema.rfpChanges.rawDiff} ? '_undoSnapshot'`,
            changeScope ?? sql`true`
          )
        )
    ).catch(() => [{ count: 0 }]),
    hasProcessingLogFull
      ? db
          .select({
            id: schema.processingLog.id,
            schoolId: schema.processingLog.schoolId,
            schoolName: schema.schools.name,
            schoolUrl: schema.schools.pageUrl,
            pagecrawlLink: schema.schools.pagecrawlLink,
            webhookEventId: schema.processingLog.webhookEventId,
            processedAt: schema.processingLog.processedAt,
            outcome: schema.processingLog.outcome,
            details: schema.processingLog.details,
          })
          .from(schema.processingLog)
          .innerJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
          .where(and(...plConds))
          .orderBy(desc(schema.processingLog.processedAt))
          .limit(INDEX_ROW_CAP)
          .catch(() => [])
      : Promise.resolve([]),
    hasPossibleDuplicates
      ? db
          .select()
          .from(schema.possibleDuplicates)
          .where(and(...dupConds))
          .orderBy(desc(schema.possibleDuplicates.createdAt))
          .limit(INDEX_ROW_CAP)
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  const undoableDismissCount = Number(
    (undoCountRows[0] as { count?: unknown } | undefined)?.count ?? 0
  ) || 0;

  const ledgerStatusMap = new Map<number, "new" | "reviewed" | "flagged">();
  const ledgerIdsForStatus = ledgerRows.map((r) => r.id);
  if (schema.hiddenSampleReviews && ledgerIdsForStatus.length > 0) {
    try {
      const stRows = await db
        .select({
          refId: schema.hiddenSampleReviews.refId,
          verdict: schema.hiddenSampleReviews.verdict,
        })
        .from(schema.hiddenSampleReviews)
        .where(
          and(
            eq(schema.hiddenSampleReviews.refKind, "check_ledger_status"),
            inArray(schema.hiddenSampleReviews.refId, ledgerIdsForStatus)
          )
        );
      for (const s of stRows) {
        if (s.verdict === "new" || s.verdict === "reviewed" || s.verdict === "flagged") {
          ledgerStatusMap.set(s.refId, s.verdict);
        }
      }
    } catch {}
  }

  const eventIds = ledgerRows.map((r) => r.webhookEventId).filter((id): id is number => id != null);
  const logDetailsByEventId = new Map<number, string>();
  if (eventIds.length > 0) {
    const baseLogQuery = db
      .select({
        webhookEventId: schema.processingLog.webhookEventId,
        details: schema.processingLog.details,
      })
      .from(schema.processingLog)
      .where(inArray(schema.processingLog.webhookEventId, eventIds));
    const logRows = await (
      "id" in schema.processingLog && schema.processingLog.id
        ? baseLogQuery.orderBy(desc(schema.processingLog.id))
        : baseLogQuery
    );
    for (const lr of logRows) {
      if (lr.webhookEventId && lr.details && !logDetailsByEventId.has(lr.webhookEventId)) {
        logDetailsByEventId.set(lr.webhookEventId, lr.details);
      }
    }
  }

  const dupLinkedChangeIds = Array.from(
    new Set(
      ledgerRows
        .filter((lr) => {
          const ld = lr.webhookEventId ? logDetailsByEventId.get(lr.webhookEventId) ?? "" : "";
          return classifyLedgerCategory(lr.outcome, lr.outcomeDetail, ld) === "duplicate";
        })
        .flatMap((lr) => (Array.isArray(lr.linkedChangeIds) ? lr.linkedChangeIds : []))
        .filter((cid): cid is number => Number.isInteger(cid) && cid > 0)
    )
  );
  const dupTargetByChangeId = new Map<
    number,
    {
      id: number;
      rfpTitle: string;
      rfpId: string;
      agencyName: string;
      changeType: string;
      needsReview: boolean;
      dueDateParsed: string;
      detectedAt: Date;
    }
  >();
  if (dupLinkedChangeIds.length > 0 && "rfpTitle" in schema.rfpChanges) {
    try {
      const targetRows = await db
        .select({
          id: schema.rfpChanges.id,
          rfpTitle: schema.rfpChanges.rfpTitle,
          rfpId: schema.rfpChanges.rfpId,
          agencyName: schema.rfpChanges.agencyName,
          changeType: schema.rfpChanges.changeType,
          needsReview: schema.rfpChanges.needsReview,
          dueDateParsed: schema.rfpChanges.dueDateParsed,
          detectedAt: schema.rfpChanges.detectedAt,
        })
        .from(schema.rfpChanges)
        .where(inArray(schema.rfpChanges.id, dupLinkedChangeIds));
      for (const tr of targetRows) {
        dupTargetByChangeId.set(tr.id, tr);
      }
    } catch {}
  }

  const acceptedWebhooks = attemptRows.filter((a) => a.result === "accepted").length;
  const rejectedAttempts = attemptRows.filter((a) => a.result !== "accepted");

  const items: FilteredReportItem[] = [];
  const linkedIdsSeenInChanges = new Set<number>(rcRows.map((r) => r.id));

  let savedChecks = 0;
  for (const lr of ledgerRows) {
    const linked = Array.isArray(lr.linkedChangeIds) ? lr.linkedChangeIds : [];
    const saved = lr.outcome === "analysed" && lr.outcomeDetail === "rfp_changes_saved" && linked.length > 0;
    if (saved) {
      savedChecks++;
      continue;
    }
    if (linked.some((cid) => linkedIdsSeenInChanges.has(cid))) {
      continue;
    }
    if (lr.outcome === "pending") continue;

    const rawLogDetail = lr.webhookEventId ? logDetailsByEventId.get(lr.webhookEventId) ?? "" : "";
    const category = classifyLedgerCategory(lr.outcome, lr.outcomeDetail, rawLogDetail);
    const cleanLogDetail =
      rawLogDetail && /^saved\s+\d+/i.test(rawLogDetail.trim()) ? "" : rawLogDetail;
    const matchedTarget = linked.length > 0 ? dupTargetByChangeId.get(linked[0]) : undefined;
    const matchedLocation = matchedTarget
      ? describeMatchedChangeLocation(matchedTarget, todayIst, DEFAULT_VISIBLE_CHANGE_TYPES)
      : undefined;
    const matchedDetectedAt =
      matchedTarget?.detectedAt instanceof Date
        ? matchedTarget.detectedAt.toISOString()
        : matchedTarget?.detectedAt
          ? String(matchedTarget.detectedAt)
          : undefined;
    const duplicateOfInfo: DuplicateMatchInfo | undefined =
      category === "duplicate" && matchedTarget && (matchedTarget.rfpTitle || matchedTarget.rfpId)
        ? {
            pairId: lr.id,
            rfpTitle: matchedTarget.rfpTitle ?? "",
            rfpNumber: matchedTarget.rfpId ?? "",
            schoolName: matchedTarget.agencyName || lr.schoolName || "",
            sourceKey: "pagecrawl",
            similarity: 1,
            matchedChangeId: matchedTarget.id,
            matchedLocation,
            matchedDetectedAt,
          }
        : undefined;
    const isUserTrainedNotRel =
      lr.outcomeDetail === "user_marked_not_relevant" || Boolean(lr.adminPreserved && category === "not_relevant");
    const reason =
      category === "duplicate"
        ? matchedTarget?.rfpTitle || matchedTarget?.rfpId
          ? `Duplicate of "${matchedTarget.rfpTitle || matchedTarget.rfpId}"${matchedTarget.rfpId && matchedTarget.rfpId !== matchedTarget.rfpTitle ? ` (${matchedTarget.rfpId})` : ""}${matchedLocation ? ` — currently in ${matchedLocation}` : " — already tracked"}`
          : cleanLogDetail && !cleanLogDetail.toLowerCase().startsWith("deduplicated against")
            ? cleanLogDetail
            : "Duplicate check — matching RFP listing already tracked"
        : lr.outcomeDetail === "user_marked_not_relevant"
          ? "User marked Not New RFP (saved for AI learning)"
          : cleanLogDetail || lr.outcomeDetail || lr.outcome;
    const fallbackParsedBody = (lr as { parsedBody?: Record<string, unknown> | null }).parsedBody;
    const fallbackMdDiff = (lr as { markdownDiff?: string | null }).markdownDiff;
    const { diffSummary, diffLines } = fallbackMdDiff
      ? buildDiffSummaryFromMarkdown(fallbackMdDiff)
      : extractDiffLinesFromWebhookBody(fallbackParsedBody);

    items.push({
      uid: `ledger:${lr.id}`,
      refKind: "check_ledger",
      refId: lr.id,
      schoolId: lr.schoolId,
      schoolName: lr.schoolName,
      schoolUrl: lr.schoolUrl,
      pagecrawlLink: lr.pagecrawlLink,
      sourceKey: "pagecrawl",
      sourcePath: lr.sourcePath,
      captureLabel: formatCaptureLabel(lr.sourcePath),
      pageId: lr.pageId,
      checkId: lr.checkId,
      timestamp: (lr.updatedAt || lr.receivedAt).toISOString(),
      category,
      reason,
      ...(duplicateOfInfo ? { duplicateOf: duplicateOfInfo } : {}),
      diffLines: diffLines || "(no diff text stored)",
      diffSummary,
      rfpId: matchedTarget?.rfpId ?? "",
      rfpTitle: matchedTarget?.rfpTitle ?? "",
      dueDate: "",
      hasProcurementSignal: QUICK_SIGNAL_RE.test(diffLines),
      canRestore: Boolean(lr.webhookEventId && category !== "no_content_change"),
      userTrainedNotRelevant: isUserTrainedNotRel,
      reviewStatus: ledgerStatusMap.get(lr.id) ?? "new",
    });
  }

  for (const r of rcRows) {
    const isNoiseOrNotRel = r.changeType === "not_relevant" || r.changeType === "filtered_noise";
    const isPastDueOnly =
      !isNoiseOrNotRel &&
      Boolean(r.dueDateParsed && r.dueDateParsed < todayIst);

    const category: FilteredCategory =
      r.changeType === "not_relevant"
        ? "not_relevant"
        : r.changeType === "filtered_noise"
          ? "filtered_noise"
          : isPastDueOnly
            ? "past_due"
            : "non_new_rfp";

    const reason =
      category === "past_due"
        ? `Hidden by Past Due filter (due ${r.dueDate || r.dueDateParsed})`
        : category === "non_new_rfp"
          ? `Hidden from default view (change type: ${r.changeType})`
          : r.summary || r.changeType;

    const fallbackRawDiff = (r as { rawDiff?: unknown }).rawDiff;
    const rawObj = fallbackRawDiff ?? {};
    const { diffSummary, diffLines } = buildDiffSummaryFromRaw(rawObj, r.oldValue, r.newValue);
    items.push({
      uid: `change:${r.id}`,
      refKind: "rfp_change",
      refId: r.id,
      schoolId: r.schoolId,
      schoolName: r.schoolName,
      schoolUrl: r.schoolUrl,
      pagecrawlLink: r.pagecrawlLink,
      sourceKey: r.sourceKey || "pagecrawl",
      sourcePath: r.sourceKey || "pagecrawl",
      captureLabel: r.sourceKey && r.sourceKey !== "pagecrawl" ? r.sourceKey.toUpperCase() : "PageCrawl",
      pageId: "",
      checkId: "",
      timestamp: (r.createdAt || r.detectedAt).toISOString(),
      category,
      reason,
      diffLines: diffLines || "(no changed lines stored)",
      diffSummary,
      rfpId: r.rfpId,
      rfpTitle: r.rfpTitle,
      dueDate: r.dueDate,
      hasProcurementSignal: QUICK_SIGNAL_RE.test(`${r.rfpTitle} ${r.rfpId} ${diffLines}`),
      canRestore: true,
      userTrainedNotRelevant: Boolean(r.adminCorrected && r.changeType === "not_relevant"),
      reviewStatus:
        (r as { reviewStatus?: string }).reviewStatus === "reviewed" ||
        (r as { reviewStatus?: string }).reviewStatus === "flagged"
          ? ((r as { reviewStatus?: string }).reviewStatus as "reviewed" | "flagged")
          : "new",
    });
  }

  for (const a of rejectedAttempts) {
    items.push({
      uid: `attempt:${a.id}`,
      refKind: "webhook_attempt",
      refId: a.id,
      schoolId: null,
      schoolName: "PageCrawl Webhook Request",
      schoolUrl: "",
      pagecrawlLink: "",
      sourceKey: "pagecrawl",
      sourcePath: a.route,
      captureLabel: formatCaptureLabel(a.route),
      pageId: "",
      checkId: "",
      timestamp: a.attemptedAt.toISOString(),
      category: "rejected_webhook",
      reason: `HTTP ${a.httpStatus} (${a.result}): ${a.reason || "Rejected before payload storage"}`,
      diffLines: "(Payload not stored because webhook signature/validation failed)",
      rfpId: "",
      rfpTitle: "",
      dueDate: "",
      hasProcurementSignal: false,
      canRestore: false,
    });
  }

  // Fallback processing_log rows not already represented in checkLedger
  const ledgerEventIds = new Set(eventIds);
  if (plExtraRows.length > 0) {
    const plVerdicts = new Map<number, string>();
    const plStatusMap = new Map<number, "new" | "reviewed" | "flagged">();
    if (schema.hiddenSampleReviews) {
      try {
        const plIds = plExtraRows.map((p) => p.id);
        const rows = await db
          .select()
          .from(schema.hiddenSampleReviews)
          .where(inArray(schema.hiddenSampleReviews.refId, plIds));
        for (const v of rows) {
          if (v.refKind === "processing_log_status") {
            if (v.verdict === "new" || v.verdict === "reviewed" || v.verdict === "flagged") {
              plStatusMap.set(v.refId, v.verdict);
            }
          } else if (v.refKind === "processing_log") {
            plVerdicts.set(v.refId, v.verdict);
          }
        }
      } catch {}
    }

    for (const p of plExtraRows) {
      if (p.webhookEventId != null && ledgerEventIds.has(p.webhookEventId)) {
        continue;
      }
      const fallbackMd = (p as { markdownDiff?: string | null }).markdownDiff ?? "";
      const { diffSummary, diffLines } = fallbackMd
        ? buildDiffSummaryFromMarkdown(fallbackMd)
        : { diffSummary: undefined, diffLines: "" };
      const cat: FilteredCategory = p.outcome === "baseline" ? "baseline" : "filtered_noise";
      const verdict = plVerdicts.get(p.id) ?? null;
      items.push({
        uid: `log:${p.id}`,
        refKind: "processing_log",
        refId: p.id,
        schoolId: p.schoolId,
        schoolName: p.schoolName || "Unknown School",
        schoolUrl: p.schoolUrl || "",
        pagecrawlLink: p.pagecrawlLink || "",
        sourceKey: "pagecrawl",
        sourcePath: "processing_log",
        captureLabel: "Filtered Log",
        pageId: "",
        checkId: "",
        timestamp: (p.processedAt instanceof Date ? p.processedAt : new Date(p.processedAt)).toISOString(),
        category: cat,
        reason: p.details || p.outcome,
        diffLines: diffLines || "(no diff text stored)",
        diffSummary,
        rfpId: "",
        rfpTitle: "",
        dueDate: "",
        hasProcurementSignal: QUICK_SIGNAL_RE.test(diffLines),
        canRestore: true,
        userTrainedNotRelevant: verdict === "correct_hide",
        reviewStatus: plStatusMap.get(p.id) ?? "new",
      });
    }
  }

  // Pending duplicate pairs surfaced directly in the unified filtered list with what they duplicate with
  if (dupPairs.length > 0) {
    const dupRfpIds = Array.from(new Set(dupPairs.flatMap((p) => [p.rfpIdA, p.rfpIdB])));
    const [dupRfpRows, dupLatestChanges] = await Promise.all([
      db.select().from(schema.rfps).where(inArray(schema.rfps.id, dupRfpIds)),
      db
        .select({
          id: schema.rfpChanges.id,
          rfpRowId: schema.rfpChanges.rfpRowId,
          reviewStatus: schema.rfpChanges.reviewStatus,
          changeType: schema.rfpChanges.changeType,
          needsReview: schema.rfpChanges.needsReview,
          dueDateParsed: schema.rfpChanges.dueDateParsed,
          detectedAt: schema.rfpChanges.detectedAt,
        })
        .from(schema.rfpChanges)
        .where(inArray(schema.rfpChanges.rfpRowId, dupRfpIds))
        .orderBy(desc(schema.rfpChanges.detectedAt), desc(schema.rfpChanges.id)),
    ]);

    const dupSchoolIds = Array.from(
      new Set(dupRfpRows.map((r) => r.schoolId).filter((id): id is number => id != null))
    );
    const dupSchoolRows =
      dupSchoolIds.length > 0
        ? await db
            .select({
              id: schema.schools.id,
              name: schema.schools.name,
              pageUrl: schema.schools.pageUrl,
              pagecrawlLink: schema.schools.pagecrawlLink,
            })
            .from(schema.schools)
            .where(inArray(schema.schools.id, dupSchoolIds))
        : [];

    const rfpMap = new Map(dupRfpRows.map((r) => [r.id, r]));
    const dupSchoolMap = new Map(dupSchoolRows.map((s) => [s.id, s]));
    const latestByRfp = new Map<
      number,
      {
        id: number;
        reviewStatus: string;
        changeType: string;
        needsReview: boolean;
        dueDateParsed: string;
        detectedAt: string;
      }
    >();
    for (const ch of dupLatestChanges) {
      if (ch.rfpRowId && !latestByRfp.has(ch.rfpRowId)) {
        latestByRfp.set(ch.rfpRowId, {
          id: ch.id,
          reviewStatus: ch.reviewStatus,
          changeType: ch.changeType,
          needsReview: ch.needsReview,
          dueDateParsed: ch.dueDateParsed,
          detectedAt: ch.detectedAt instanceof Date ? ch.detectedAt.toISOString() : String(ch.detectedAt),
        });
      }
    }
    const allowedSet = allowedIds ? new Set(allowedIds) : null;

    for (const p of dupPairs) {
      const a = rfpMap.get(p.rfpIdA);
      const b = rfpMap.get(p.rfpIdB);
      if (!a || !b) continue;
      if (
        allowedSet &&
        !(
          (a.connectionId != null && allowedSet.has(a.connectionId)) ||
          (b.connectionId != null && allowedSet.has(b.connectionId)) ||
          (a.connectionId == null && b.connectionId == null)
        )
      ) {
        continue;
      }
      const schoolA = a.schoolId ? dupSchoolMap.get(a.schoolId) : undefined;
      const schoolB = b.schoolId ? dupSchoolMap.get(b.schoolId) : undefined;
      const changeB = latestByRfp.get(b.id);
      const changeA = latestByRfp.get(a.id);
      const matchedLocA = changeA
        ? describeMatchedChangeLocation(changeA, todayIst, DEFAULT_VISIBLE_CHANGE_TYPES)
        : "Tracked RFPs Archive";
      const primaryTitle = a.title || a.rfpNumber || "Existing RFP";
      const pct = Math.round(p.similarity * 100);
      const reasonText = `Duplicate of "${primaryTitle}"${a.rfpNumber ? ` (${a.rfpNumber})` : ""} — ${pct}% match (${p.reason}) · currently in ${matchedLocA}`;

      items.push({
        uid: `duplicate:${p.id}`,
        refKind: "possible_duplicate",
        refId: p.id,
        inspectChangeId: changeB?.id ?? changeA?.id ?? null,
        schoolId: b.schoolId,
        schoolName: schoolB?.name ?? b.agency ?? schoolA?.name ?? a.agency ?? "Unknown School",
        schoolUrl: schoolB?.pageUrl || b.sourcePageUrl || b.detailUrl || "",
        pagecrawlLink: schoolB?.pagecrawlLink ?? "",
        sourceKey: b.sourceKey || "pagecrawl",
        sourcePath: b.sourceKey || "pagecrawl",
        captureLabel: "Duplicate Check",
        pageId: "",
        checkId: "",
        timestamp: (p.createdAt instanceof Date ? p.createdAt : new Date(p.createdAt)).toISOString(),
        category: "duplicate",
        reason: reasonText,
        duplicateOf: {
          pairId: p.id,
          rfpTitle: a.title,
          rfpNumber: a.rfpNumber,
          schoolName: schoolA?.name ?? a.agency ?? "",
          sourceKey: a.sourceKey,
          similarity: p.similarity,
          matchedChangeId: changeA?.id ?? null,
          matchedLocation: matchedLocA,
          matchedDetectedAt: changeA?.detectedAt,
        },
        diffLines: b.description || b.title || "(duplicate RFP record)",
        rfpId: b.rfpNumber,
        rfpTitle: b.title,
        dueDate: b.dueDate,
        hasProcurementSignal: QUICK_SIGNAL_RE.test(`${b.title} ${b.rfpNumber}`),
        canRestore: true,
        reviewStatus:
          changeB?.reviewStatus === "reviewed" || changeB?.reviewStatus === "flagged"
            ? changeB.reviewStatus
            : "new",
      });
    }
  }

  const summary = {
    totalChecked: ledgerRows.length + rejectedAttempts.length,
    acceptedWebhooks,
    rejectedWebhooks: rejectedAttempts.length,
    savedChecks,
    filteredOutCount: items.filter((i) =>
      ["not_relevant", "filtered_noise", "no_content_change", "unreadable_content", "baseline"].includes(i.category)
    ).length,
    pastDueHiddenCount: items.filter((i) => i.category === "past_due").length,
    nonNewRfpCount: items.filter((i) => i.category === "non_new_rfp").length,
    duplicateCount: items.filter((i) => i.category === "duplicate").length,
  };

  let filtered = items;
  if (categoryFilter === "filtered_out") {
    filtered = filtered.filter((i) =>
      ["not_relevant", "filtered_noise", "no_content_change", "unreadable_content", "baseline"].includes(i.category)
    );
  } else if (categoryFilter !== "all") {
    filtered = filtered.filter((i) => i.category === categoryFilter);
  }

  if (q) {
    filtered = filtered.filter(
      (i) =>
        i.schoolName.toLowerCase().includes(q) ||
        i.schoolUrl.toLowerCase().includes(q) ||
        i.reason.toLowerCase().includes(q) ||
        i.rfpTitle.toLowerCase().includes(q) ||
        i.rfpId.toLowerCase().includes(q) ||
        i.diffLines.toLowerCase().includes(q)
    );
  }

  filtered.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(pageNum, totalPages);
  const paged = filtered.slice((safePage - 1) * limit, safePage * limit);

  // Hydrate markdown/raw diffs ONLY for the <= 25 items on the active page
  const ledgerByUid = new Map(ledgerRows.map((r) => [`ledger:${r.id}`, r]));
  const plByUid = new Map(plExtraRows.map((p) => [`log:${p.id}`, p]));
  const pageWebhookIds = Array.from(
    new Set(
      paged
        .flatMap((it) => {
          if (it.refKind === "check_ledger") {
            const row = ledgerByUid.get(it.uid);
            return row?.webhookEventId && !(row as { parsedBody?: unknown }).parsedBody
              ? [row.webhookEventId]
              : [];
          }
          if (it.refKind === "processing_log") {
            const row = plByUid.get(it.uid);
            return row?.webhookEventId ? [row.webhookEventId] : [];
          }
          return [];
        })
    )
  );
  const pageRcIds = paged
    .filter((it) => it.refKind === "rfp_change")
    .map((it) => it.refId);

  const [hydratedEvents, hydratedRcs] = await Promise.all([
    pageWebhookIds.length > 0 && "id" in schema.webhookEvents
      ? Promise.resolve(
          db
            .select({
              id: schema.webhookEvents.id,
              pageName: sql<string>`COALESCE(${schema.webhookEvents.parsedBody}->'page'->>'name', '')`,
              pageUrl: sql<string>`COALESCE(${schema.webhookEvents.parsedBody}->'page'->>'url', '')`,
              pageLink: sql<string>`COALESCE(${schema.webhookEvents.parsedBody}->'page'->>'link', '')`,
              markdownDiff: sql<string>`LEFT(COALESCE(${schema.webhookEvents.parsedBody}->>'markdown_difference', ${schema.webhookEvents.parsedBody}->>'human_difference', ''), 2500)`,
            })
            .from(schema.webhookEvents)
            .where(inArray(schema.webhookEvents.id, pageWebhookIds))
        ).catch(() => [])
      : Promise.resolve([]),
    pageRcIds.length > 0 && "rawDiff" in schema.rfpChanges
      ? Promise.resolve(
          db
            .select({
              id: schema.rfpChanges.id,
              rawAdded: sql<unknown>`${schema.rfpChanges.rawDiff}->'added_lines'`,
              rawEdited: sql<unknown>`${schema.rfpChanges.rawDiff}->'edited_lines'`,
              rawRemoved: sql<unknown>`${schema.rfpChanges.rawDiff}->'removed_lines'`,
            })
            .from(schema.rfpChanges)
            .where(inArray(schema.rfpChanges.id, pageRcIds))
        ).catch(() => [])
      : Promise.resolve([]),
  ]);

  const hydratedEventMap = new Map(hydratedEvents.map((e) => [e.id, e]));
  const hydratedRcMap = new Map(hydratedRcs.map((r) => [r.id, r]));
  for (const it of paged) {
    if (it.refKind === "check_ledger") {
      const row = ledgerByUid.get(it.uid);
      const ev = row?.webhookEventId ? hydratedEventMap.get(row.webhookEventId) : undefined;
      if (ev) {
        if (!it.schoolId && ev.pageName) it.schoolName = ev.pageName;
        if (!it.schoolUrl && ev.pageUrl) it.schoolUrl = ev.pageUrl;
        if (!it.pagecrawlLink && ev.pageLink) it.pagecrawlLink = ev.pageLink;
        if (ev.markdownDiff && !it.diffSummary) {
          const parsed = buildDiffSummaryFromMarkdown(ev.markdownDiff);
          it.diffSummary = parsed.diffSummary;
          if (parsed.diffLines) it.diffLines = parsed.diffLines;
          it.hasProcurementSignal = QUICK_SIGNAL_RE.test(it.diffLines);
        }
      }
    } else if (it.refKind === "processing_log") {
      const row = plByUid.get(it.uid);
      const ev = row?.webhookEventId ? hydratedEventMap.get(row.webhookEventId) : undefined;
      if (ev?.markdownDiff && !it.diffSummary) {
        const parsed = buildDiffSummaryFromMarkdown(ev.markdownDiff);
        it.diffSummary = parsed.diffSummary;
        if (parsed.diffLines) it.diffLines = parsed.diffLines;
        it.hasProcurementSignal = QUICK_SIGNAL_RE.test(it.diffLines);
      }
    } else if (it.refKind === "rfp_change") {
      const rcExtra = hydratedRcMap.get(it.refId);
      if (rcExtra && !it.diffSummary) {
        const parsed = buildDiffSummaryFromRaw({
          added_lines: rcExtra.rawAdded,
          edited_lines: rcExtra.rawEdited,
          removed_lines: rcExtra.rawRemoved,
        });
        if (parsed.diffSummary) {
          it.diffSummary = parsed.diffSummary;
          it.diffLines = parsed.diffLines || it.diffLines;
          it.hasProcurementSignal = QUICK_SIGNAL_RE.test(`${it.rfpTitle} ${it.rfpId} ${it.diffLines}`);
        }
      }
    }
  }

  return NextResponse.json({
    items: paged,
    summary,
    undoableDismissCount,
    total,
    page: safePage,
    limit,
    totalPages,
    window: windowKey,
  });
}

const postSchema = z.object({
  action: z.enum(["mark_new_rfp", "mark_not_new_rfp", "restore", "set_status"]),
  refKind: z.enum(["rfp_change", "check_ledger"]),
  id: z.number().int().positive(),
  reviewStatus: z.enum(["new", "reviewed", "flagged"]).optional(),
});

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const requiredAction =
    parsed.data.action === "restore"
      ? "restore"
      : parsed.data.action === "mark_new_rfp"
        ? "confirm"
        : parsed.data.action === "mark_not_new_rfp"
          ? "dismiss"
          : undefined;
  const authCheck = await requireMemberOrAdminApi(
    req,
    requiredAction ? { action: requiredAction } : undefined
  );
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const { action, refKind, id } = parsed.data;
  if (action === "set_status") {
    const nextStatus = parsed.data.reviewStatus;
    if (!nextStatus) {
      return NextResponse.json({ error: "reviewStatus is required" }, { status: 400 });
    }
    if (refKind === "rfp_change") {
      const [updated] = await db
        .update(schema.rfpChanges)
        .set({ reviewStatus: nextStatus, updatedAt: new Date() })
        .where(eq(schema.rfpChanges.id, id))
        .returning({ id: schema.rfpChanges.id });
      if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
      return NextResponse.json({ ok: true, action, changeId: id, reviewStatus: nextStatus });
    }

    const [ledgerRow] = await db
      .select({
        cl: schema.checkLedger,
        schoolName: schema.schools.name,
      })
      .from(schema.checkLedger)
      .leftJoin(schema.schools, eq(schema.checkLedger.schoolId, schema.schools.id))
      .where(eq(schema.checkLedger.id, id))
      .limit(1);
    if (!ledgerRow) return NextResponse.json({ error: "Not found" }, { status: 404 });

    if (schema.hiddenSampleReviews) {
      await db
        .insert(schema.hiddenSampleReviews)
        .values({
          refKind: "check_ledger_status",
          refId: id,
          schoolName: ledgerRow.schoolName ?? "",
          reason: ledgerRow.cl.outcomeDetail || ledgerRow.cl.outcome,
          changedLines: "",
          verdict: nextStatus,
          reviewedBy: authCheck.user.userId,
        })
        .onConflictDoUpdate({
          target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
          set: { verdict: nextStatus, reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
        });
    }
    const linkedIds = Array.isArray(ledgerRow.cl.linkedChangeIds) ? ledgerRow.cl.linkedChangeIds : [];
    if (linkedIds.length > 0) {
      await db
        .update(schema.rfpChanges)
        .set({ reviewStatus: nextStatus, updatedAt: new Date() })
        .where(inArray(schema.rfpChanges.id, linkedIds));
    }
    return NextResponse.json({ ok: true, action, ledgerId: id, reviewStatus: nextStatus });
  }

  const { recordLabelledExample } = await import("@/lib/dataset/labelledDataset");

  if (refKind === "rfp_change") {
    const [row] = await db
      .select({
        rc: schema.rfpChanges,
        schoolName: schema.schools.name,
      })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(eq(schema.rfpChanges.id, id))
      .limit(1);
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const schoolName = row.schoolName ?? row.rc.agencyName ?? "Unknown School";
    const diff = (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff;

    if (action === "mark_new_rfp") {
      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "new_rfp",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: true,
          adminCorrected: true,
          needsReclassify: false,
          summary: row.rc.summary || "Confirmed as New RFP from Filtered Reports.",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, id));

      await recordLabelledExample({
        source: "filtered_report_feedback",
        schoolName,
        diff,
        isRfpChange: true,
        changeType: "new_rfp",
        rfpTitle: row.rc.rfpTitle,
        rfpNumber: row.rc.rfpId,
        dueDate: row.rc.dueDate,
      });

      const { triggerAssignmentForChangesDetailed } = await import("@/lib/sheets/assignTrigger");
      const assignmentInfo = await triggerAssignmentForChangesDetailed([id], {
        respectStartFrom: false,
        preferredUserId: authCheck.user.userId,
        flushNow: true,
      }).catch(() => null);

      return NextResponse.json({ ok: true, action, changeId: id, assignmentInfo });
    }

    if (action === "mark_not_new_rfp") {
      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "not_relevant",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: false,
          adminCorrected: true,
          needsReclassify: false,
          summary: "Marked Not New RFP from Filtered Reports (AI trained).",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, id));

      const { withdrawAssignmentForChange } = await import("@/lib/sheets/assign");
      await withdrawAssignmentForChange(id, "Marked Not New RFP from Filtered Reports").catch(() => {});

      await recordLabelledExample({
        source: "filtered_report_feedback",
        schoolName,
        diff,
        isRfpChange: false,
        changeType: "not_relevant",
        rfpTitle: row.rc.rfpTitle,
        rfpNumber: row.rc.rfpId,
        dueDate: row.rc.dueDate,
      });

      return NextResponse.json({ ok: true, action, changeId: id });
    }

    // restore fallback
    await db
      .update(schema.rfpChanges)
      .set({
        changeType: "other",
        needsReview: true,
        adminCorrected: true,
        summary: "Restored from Filtered Reports for human review.",
        updatedAt: new Date(),
      })
      .where(eq(schema.rfpChanges.id, id));

    await recordLabelledExample({
      source: "restored_hidden",
      schoolName,
      diff,
      isRfpChange: true,
      changeType: "other",
      rfpTitle: row.rc.rfpTitle,
      rfpNumber: row.rc.rfpId,
      dueDate: row.rc.dueDate,
    });

    return NextResponse.json({ ok: true, action, restoredChangeId: id });
  }

  // refKind === "check_ledger"
  const [ledgerRow] = await db
    .select({
      cl: schema.checkLedger,
      schoolName: schema.schools.name,
      parsedBody: schema.webhookEvents.parsedBody,
      receivedAt: schema.webhookEvents.receivedAt,
    })
    .from(schema.checkLedger)
    .leftJoin(schema.schools, eq(schema.checkLedger.schoolId, schema.schools.id))
    .leftJoin(schema.webhookEvents, eq(schema.checkLedger.webhookEventId, schema.webhookEvents.id))
    .where(eq(schema.checkLedger.id, id))
    .limit(1);

  if (!ledgerRow) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const parsedPayload = ledgerRow.parsedBody
    ? parsePageCrawlWebhookPayload(ledgerRow.parsedBody)
    : null;
  const schoolName = ledgerRow.schoolName ?? parsedPayload?.diff.school_name ?? `Page #${ledgerRow.cl.pageId}`;
  const diff: NormalizedDiff = parsedPayload?.diff ?? {
    page_id: ledgerRow.cl.pageId,
    school_name: schoolName,
    page_url: "",
    pagecrawl_link: "",
    added_lines: [],
    removed_lines: [],
    edited_lines: [],
    labels: [],
    detected_at: (ledgerRow.receivedAt ?? new Date()).toISOString(),
  };

  if (action === "mark_not_new_rfp") {
    await db
      .update(schema.checkLedger)
      .set({
        outcome: "analysed",
        outcomeDetail: "user_marked_not_relevant",
        adminPreserved: true,
        updatedAt: new Date(),
      })
      .where(eq(schema.checkLedger.id, ledgerRow.cl.id));

    await recordLabelledExample({
      source: "filtered_report_feedback",
      schoolName,
      diff,
      isRfpChange: false,
      changeType: "not_relevant",
    });

    return NextResponse.json({ ok: true, action, ledgerId: ledgerRow.cl.id });
  }

  // Derive best title/ID/due date from diff
  const [
    { extractStructuredListingIfCertain, RFP_NUMBER_SIGNAL_REGEX, DATE_SIGNAL_REGEX },
    { classifyEducationLevel },
  ] = await Promise.all([
    import("@/lib/pipeline/classifier"),
    import("@/lib/sources/educationFilter"),
  ]);
  const structured = extractStructuredListingIfCertain(diff)?.[0];
  const allDiffText = [
    ...diff.added_lines,
    ...diff.edited_lines.map((e) => e.new),
    ...diff.removed_lines,
  ].join(" ");
  const fallbackTitle =
    structured?.rfp_title ||
    diff.added_lines[0] ||
    diff.edited_lines[0]?.new ||
    diff.removed_lines[0] ||
    schoolName;
  const fallbackNumber =
    structured?.rfp_id ||
    allDiffText.match(RFP_NUMBER_SIGNAL_REGEX)?.[0]?.trim() ||
    "";
  const fallbackDueDate =
    structured?.due_date ||
    allDiffText.match(DATE_SIGNAL_REGEX)?.[0]?.trim() ||
    "";
  const fallbackDueParsed = parseDueDateToIso(fallbackDueDate) ?? "";

  const isDirectNewRfp = action === "mark_new_rfp";
  const existingLinked = Array.isArray(ledgerRow.cl.linkedChangeIds) ? ledgerRow.cl.linkedChangeIds : [];
  let targetChangeId: number | null = existingLinked[0] ?? null;

  if (targetChangeId) {
    await db
      .update(schema.rfpChanges)
      .set({
        changeType: isDirectNewRfp ? "new_rfp" : "other",
        needsReview: !isDirectNewRfp,
        reviewStatus: isDirectNewRfp ? "reviewed" : "new",
        isImportant: isDirectNewRfp,
        adminCorrected: true,
        needsReclassify: false,
        summary: isDirectNewRfp
          ? "Confirmed as New RFP from Filtered Reports."
          : "Restored from Filtered Reports for human review.",
        updatedAt: new Date(),
      })
      .where(eq(schema.rfpChanges.id, targetChangeId));
  } else {
    const changeKey = `restored:ledger:${ledgerRow.cl.id}`;
    const [inserted] = await db
      .insert(schema.rfpChanges)
      .values({
        connectionId: ledgerRow.cl.connectionId,
        changeKey,
        schoolId: ledgerRow.cl.schoolId,
        sourceKey: "pagecrawl",
        agencyName: schoolName,
        isEducation: true,
        educationLevel: classifyEducationLevel({ agency: schoolName, title: fallbackTitle }),
        detectedAt: new Date(diff.detected_at),
        changeType: isDirectNewRfp ? "new_rfp" : "other",
        rfpTitle: fallbackTitle.slice(0, 180),
        rfpId: fallbackNumber.slice(0, 80),
        dueDate: fallbackDueDate.slice(0, 80),
        dueDateParsed: fallbackDueParsed,
        summary: isDirectNewRfp
          ? "Confirmed as New RFP from Filtered Reports."
          : "Restored from Filtered Reports for human review.",
        confidence: isDirectNewRfp ? 0.95 : 0.5,
        classifierModel: isDirectNewRfp ? "user_confirmed" : "manual_restore",
        pipelineVersion: isDirectNewRfp ? "user_confirmed" : "manual_restore",
        needsReview: !isDirectNewRfp,
        reviewStatus: isDirectNewRfp ? "reviewed" : "new",
        isImportant: isDirectNewRfp,
        adminCorrected: true,
        rawDiff: diff as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
      .returning({ id: schema.rfpChanges.id });

    targetChangeId = inserted?.id ?? null;
  }

  if (targetChangeId) {
    await db
      .update(schema.checkLedger)
      .set({
        outcome: "analysed",
        outcomeDetail: isDirectNewRfp ? "rfp_changes_saved" : "restored_to_needs_review",
        linkedChangeIds: [targetChangeId],
        adminPreserved: true,
        updatedAt: new Date(),
      })
      .where(eq(schema.checkLedger.id, ledgerRow.cl.id));

    await recordLabelledExample({
      source: isDirectNewRfp ? "filtered_report_feedback" : "restored_hidden",
      schoolName,
      diff,
      isRfpChange: true,
      changeType: isDirectNewRfp ? "new_rfp" : "other",
      rfpTitle: fallbackTitle.slice(0, 180),
      rfpNumber: fallbackNumber.slice(0, 80),
      dueDate: fallbackDueDate.slice(0, 80),
    });

    if (isDirectNewRfp) {
      const { triggerAssignmentForChangesDetailed } = await import("@/lib/sheets/assignTrigger");
      const assignmentInfo = await triggerAssignmentForChangesDetailed([targetChangeId], {
        respectStartFrom: false,
        preferredUserId: authCheck.user.userId,
        flushNow: true,
      }).catch(() => null);

      return NextResponse.json({
        ok: true,
        action,
        changeId: targetChangeId,
        assignmentInfo,
      });
    }
  }

  return NextResponse.json({ ok: true, action, restoredChangeId: targetChangeId });
}
