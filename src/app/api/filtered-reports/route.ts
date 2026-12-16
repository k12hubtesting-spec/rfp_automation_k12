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
import { deriveFilterReason } from "@/lib/pipeline/filterReason";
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
  | "not_relevant"
  | "filtered_noise"
  | "no_content_change"
  | "unreadable_content"
  | "baseline"
  | "past_due"
  | "non_new_rfp"
  | "rejected_webhook";

export interface FilteredReportItem {
  uid: string;
  refKind: "check_ledger" | "rfp_change" | "webhook_attempt";
  refId: number;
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

function classifyLedgerCategory(outcome: string, outcomeDetail: string): FilteredCategory {
  const detail = outcomeDetail.toLowerCase();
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
      const [logRow] = await db
        .select({ details: schema.processingLog.details })
        .from(schema.processingLog)
        .where(eq(schema.processingLog.webhookEventId, ledgerRow.cl.webhookEventId))
        .limit(1);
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

    const changeTypeGuess = ledgerRow.cl.outcomeDetail.includes("not_relevant")
      ? "not_relevant"
      : ledgerRow.cl.outcomeDetail.includes("noise") || ledgerRow.cl.outcome === "filtered_noise"
        ? "filtered_noise"
        : "other";
    const explicitReason = logDetail || ledgerRow.cl.outcomeDetail || ledgerRow.cl.outcome;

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
      tags: [],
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
      and(
        eq(schema.rfpChanges.needsReview, false),
        or(
          notInArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]),
          and(
            inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]),
            sql`${schema.rfpChanges.dueDateParsed} IS NOT NULL AND ${schema.rfpChanges.dueDateParsed} <> '' AND ${schema.rfpChanges.dueDateParsed} < ${todayIst}`
          )
        )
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

  const rowCap = Math.min(400, Math.max(120, pageNum * limit * 4));
  const [ledgerRows, rcRows, attemptRows, undoCountRows] = await Promise.all([
    db
      .select({
        id: schema.checkLedger.id,
        schoolId: schema.checkLedger.schoolId,
        schoolName: sql<string>`COALESCE(${schema.schools.name}, ${schema.webhookEvents.parsedBody}->'page'->>'name', 'Page #' || ${schema.checkLedger.pageId})`,
        schoolUrl: sql<string>`COALESCE(${schema.schools.pageUrl}, ${schema.webhookEvents.parsedBody}->'page'->>'url', '')`,
        pagecrawlLink: sql<string>`COALESCE(${schema.schools.pagecrawlLink}, ${schema.webhookEvents.parsedBody}->'page'->>'link', '')`,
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
        markdownDiff: sql<string>`LEFT(COALESCE(${schema.webhookEvents.parsedBody}->>'markdown_difference', ${schema.webhookEvents.parsedBody}->>'human_difference', ''), 2500)`,
      })
      .from(schema.checkLedger)
      .leftJoin(schema.schools, eq(schema.checkLedger.schoolId, schema.schools.id))
      .leftJoin(schema.webhookEvents, eq(schema.checkLedger.webhookEventId, schema.webhookEvents.id))
      .where(and(...ledgerConds))
      .orderBy(desc(schema.checkLedger.updatedAt))
      .limit(rowCap),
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
        rawAdded: sql<unknown>`${schema.rfpChanges.rawDiff}->'added_lines'`,
        rawEdited: sql<unknown>`${schema.rfpChanges.rawDiff}->'edited_lines'`,
        rawRemoved: sql<unknown>`${schema.rfpChanges.rawDiff}->'removed_lines'`,
        createdAt: schema.rfpChanges.createdAt,
        detectedAt: schema.rfpChanges.detectedAt,
      })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(and(...rcConds))
      .orderBy(desc(schema.rfpChanges.createdAt))
      .limit(rowCap),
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
      .limit(Math.min(300, rowCap)),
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
    const logRows = await db
      .select({
        webhookEventId: schema.processingLog.webhookEventId,
        details: schema.processingLog.details,
      })
      .from(schema.processingLog)
      .where(inArray(schema.processingLog.webhookEventId, eventIds));
    for (const lr of logRows) {
      if (lr.webhookEventId && lr.details) {
        logDetailsByEventId.set(lr.webhookEventId, lr.details);
      }
    }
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

    const category = classifyLedgerCategory(lr.outcome, lr.outcomeDetail);
    const logDetail = lr.webhookEventId ? logDetailsByEventId.get(lr.webhookEventId) : undefined;
    const isUserTrainedNotRel =
      lr.outcomeDetail === "user_marked_not_relevant" || Boolean(lr.adminPreserved && category === "not_relevant");
    const reason =
      lr.outcomeDetail === "user_marked_not_relevant"
        ? "User marked Not New RFP (saved for AI learning)"
        : logDetail || lr.outcomeDetail || lr.outcome;
    const fallbackParsedBody = (lr as { parsedBody?: Record<string, unknown> | null }).parsedBody;
    const { diffSummary, diffLines } = lr.markdownDiff
      ? buildDiffSummaryFromMarkdown(lr.markdownDiff)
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
      diffLines: diffLines || "(no diff text stored)",
      diffSummary,
      rfpId: "",
      rfpTitle: "",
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
      (DEFAULT_VISIBLE_CHANGE_TYPES as readonly string[]).includes(r.changeType) &&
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
    const rawObj = fallbackRawDiff ?? {
      added_lines: r.rawAdded,
      edited_lines: r.rawEdited,
      removed_lines: r.rawRemoved,
    };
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
