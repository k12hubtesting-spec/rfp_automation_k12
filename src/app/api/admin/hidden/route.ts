import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ilike, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { DEFAULT_VISIBLE_CHANGE_TYPES } from "@/config/classifier";
import {
  connectionOrSharedScopeCondition,
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { stripBlockedFields } from "@/lib/accessPolicy";
import { getTodayIstDateString, parseDueDateToIso } from "@/lib/dateUtils";
import { buildDiffSummaryFromMarkdown, buildDiffSummaryFromRaw } from "@/lib/pagecrawl/diffPreview";
import { parsePageCrawlWebhookPayload } from "@/lib/pagecrawl/parsePayload";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { hasRfpSignals } from "@/lib/pipeline/classifier";
import { deriveFilterReason } from "@/lib/pipeline/filterReason";
import { recordLabelledExample } from "@/lib/dataset/labelledDataset";
import {
  buildDiffPreviewLines,
  recordDismissedItem,
  resolveDismissedItemByRef,
} from "@/lib/dismissed/service";

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const detailKind = sp.get("refKind")?.trim();
  const detailId = Number(sp.get("id") || "0");
  const allowedIds = await getAllowedConnectionIds(authCheck.user, null, authCheck.policy);
  const db = getDb();

  if (detailKind === "processing_log" && Number.isInteger(detailId) && detailId > 0) {
    const schoolScope = connectionScopeCondition(schema.schools.connectionId, allowedIds);
    const [logRow] = await db
      .select({
        pl: schema.processingLog,
        schoolName: schema.schools.name,
        schoolUrl: schema.schools.pageUrl,
        schoolPageId: schema.schools.pagecrawlPageId,
        pagecrawlLink: schema.schools.pagecrawlLink,
        parsedBody: schema.webhookEvents.parsedBody,
        receivedAt: schema.webhookEvents.receivedAt,
      })
      .from(schema.processingLog)
      .leftJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
      .leftJoin(schema.webhookEvents, eq(schema.processingLog.webhookEventId, schema.webhookEvents.id))
      .where(
        schoolScope
          ? and(eq(schema.processingLog.id, detailId), schoolScope)
          : eq(schema.processingLog.id, detailId)
      )
      .limit(1);

    if (!logRow) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    let reviewStatus: "new" | "reviewed" | "flagged" = "new";
    if (schema.hiddenSampleReviews) {
      try {
        const [stRow] = await db
          .select({ verdict: schema.hiddenSampleReviews.verdict })
          .from(schema.hiddenSampleReviews)
          .where(
            and(
              eq(schema.hiddenSampleReviews.refKind, "processing_log_status"),
              eq(schema.hiddenSampleReviews.refId, detailId)
            )
          )
          .limit(1);
        if (stRow?.verdict === "reviewed" || stRow?.verdict === "flagged" || stRow?.verdict === "new") {
          reviewStatus = stRow.verdict;
        }
      } catch {}
    }

    const bodyObj = (logRow.parsedBody ?? null) as Record<string, unknown> | null;
    const parsedWebhook = bodyObj ? parsePageCrawlWebhookPayload(bodyObj) : null;
    const diff = parsedWebhook?.diff ?? {
      page_id: logRow.schoolPageId || "",
      school_name: logRow.schoolName ?? `Page #${logRow.schoolPageId || logRow.pl.id}`,
      page_url: logRow.schoolUrl ?? "",
      pagecrawl_link: logRow.pagecrawlLink ?? "",
      added_lines: [],
      removed_lines: [],
      edited_lines: [],
      labels: [],
      detected_at: (logRow.receivedAt ?? logRow.pl.processedAt ?? new Date()).toISOString(),
    };
    const schoolName = logRow.schoolName ?? diff.school_name;
    const schoolUrl = logRow.schoolUrl || diff.page_url || "";
    const pagecrawlLink = logRow.pagecrawlLink || diff.pagecrawl_link || "";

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

    const changeTypeGuess = logRow.pl.outcome === "filtered_noise" ? "filtered_noise" : "other";
    const explicitReason = logRow.pl.details || logRow.pl.outcome;

    const detail = {
      id: logRow.pl.id,
      schoolName,
      schoolUrl,
      pagecrawlLink,
      sourceKey: "pagecrawl",
      agencyName: schoolName,
      postedDate: "",
      rfpStatus: "",
      sourceNotice: "Hidden processing log",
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
        full_text: parsedWebhook?.diff.full_contents || parsedWebhook?.diff.context || "",
      },
      reviewStatus,
      adminCorrected: false,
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
        hiddenByAdmin: true,
        dueDate,
        needsReview: true,
      }),
      updateHistory: [],
    };

    return NextResponse.json({
      detail: stripBlockedFields(detail, authCheck.policy, authCheck.effectiveRole),
    });
  }

  const reasonFilter = sp.get("reason")?.trim() || "";
  const schoolFilter = sp.get("school")?.trim() || "";
  const isSample = sp.get("sample") === "20";
  const pageNum = Math.max(1, Number(sp.get("page") || "1") || 1);
  const limit = Math.min(25, Math.max(1, Number(sp.get("limit") || "25") || 25));
  const todayIst = getTodayIstDateString();

  const changeScope = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const schoolScope = connectionScopeCondition(schema.schools.connectionId, allowedIds);
  const pastDueCond = and(
    inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]),
    eq(schema.rfpChanges.needsReview, false),
    sql`${schema.rfpChanges.dueDateParsed} IS NOT NULL AND ${schema.rfpChanges.dueDateParsed} <> '' AND ${schema.rfpChanges.dueDateParsed} < ${todayIst}`
  );

  // Hidden rows from rfp_changes (not_relevant, filtered_noise, non-new_rfp, and past-due hidden items)
  const rcConds = [
    or(isNull(schema.rfpChanges.schoolId), eq(schema.schools.isTest, false)),
    or(
      inArray(schema.rfpChanges.changeType, ["not_relevant", "filtered_noise"]),
      and(
        eq(schema.rfpChanges.needsReview, false),
        notInArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES])
      ),
      pastDueCond
    ),
  ];
  if (changeScope) rcConds.push(changeScope);
  if (schoolFilter) {
    const qLike = `%${schoolFilter}%`;
    rcConds.push(
      or(
        ilike(schema.schools.name, qLike),
        ilike(schema.rfpChanges.agencyName, qLike),
        ilike(schema.rfpChanges.rfpTitle, qLike),
        ilike(schema.rfpChanges.rfpId, qLike)
      )
    );
  }

  let skipRc = false;
  let skipPl = false;
  let plOutcomes: Array<"filtered_noise" | "baseline"> = ["filtered_noise", "baseline"];

  if (reasonFilter === "past_due") {
    rcConds.push(pastDueCond!);
    skipPl = true;
  } else if (reasonFilter === "not_relevant") {
    rcConds.push(eq(schema.rfpChanges.changeType, "not_relevant"));
    skipPl = true;
  } else if (reasonFilter === "filtered_noise") {
    rcConds.push(eq(schema.rfpChanges.changeType, "filtered_noise"));
    plOutcomes = ["filtered_noise"];
  } else if (reasonFilter === "non_new_rfp") {
    rcConds.push(
      and(
        eq(schema.rfpChanges.needsReview, false),
        notInArray(schema.rfpChanges.changeType, [
          "not_relevant",
          "filtered_noise",
          ...DEFAULT_VISIBLE_CHANGE_TYPES,
        ])
      )!
    );
    skipPl = true;
  } else if (reasonFilter === "baseline") {
    skipRc = true;
    plOutcomes = ["baseline"];
  } else if (reasonFilter) {
    const rLike = `%${reasonFilter}%`;
    rcConds.push(
      or(ilike(schema.rfpChanges.changeType, rLike), ilike(schema.rfpChanges.summary, rLike))
    );
  }

  const plConds = [
    eq(schema.schools.isTest, false),
    inArray(schema.processingLog.outcome, plOutcomes),
  ];
  if (schoolScope) plConds.push(schoolScope);
  if (schoolFilter) plConds.push(ilike(schema.schools.name, `%${schoolFilter}%`));
  if (
    reasonFilter &&
    !["filtered_noise", "baseline"].includes(reasonFilter) &&
    !skipPl
  ) {
    plConds.push(
      or(
        ilike(schema.processingLog.outcome, `%${reasonFilter}%`),
        ilike(schema.processingLog.details, `%${reasonFilter}%`)
      )!
    );
  }

  const fetchWindow = isSample ? 12 : pageNum * limit;

  const [rcRows, plRows, rcCountRes, plCountRes, verdicts] = await Promise.all([
    skipRc
      ? Promise.resolve([])
      : db
          .select({
            id: schema.rfpChanges.id,
            schoolId: schema.rfpChanges.schoolId,
            schoolName: sql<string>`COALESCE(${schema.schools.name}, ${schema.rfpChanges.agencyName}, 'Direct Source')`,
            schoolUrl: sql<string>`COALESCE(${schema.schools.pageUrl}, '')`,
            pagecrawlLink: sql<string>`COALESCE(${schema.schools.pagecrawlLink}, '')`,
            sourceKey: schema.rfpChanges.sourceKey,
            detectedAt: schema.rfpChanges.detectedAt,
            changeType: schema.rfpChanges.changeType,
            rfpId: schema.rfpChanges.rfpId,
            rfpTitle: schema.rfpChanges.rfpTitle,
            dueDate: schema.rfpChanges.dueDate,
            dueDateParsed: schema.rfpChanges.dueDateParsed,
            summary: schema.rfpChanges.summary,
            oldValue: schema.rfpChanges.oldValue,
            newValue: schema.rfpChanges.newValue,
            rawDiff: schema.rfpChanges.rawDiff,
            reviewStatus: schema.rfpChanges.reviewStatus,
            adminCorrected: schema.rfpChanges.adminCorrected,
          })
          .from(schema.rfpChanges)
          .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
          .where(and(...rcConds))
          .orderBy(isSample ? sql`RANDOM()` : desc(schema.rfpChanges.detectedAt))
          .limit(fetchWindow),
    skipPl
      ? Promise.resolve([])
      : db
          .select({
            id: schema.processingLog.id,
            schoolId: schema.processingLog.schoolId,
            schoolName: schema.schools.name,
            schoolUrl: schema.schools.pageUrl,
            pagecrawlLink: schema.schools.pagecrawlLink,
            processedAt: schema.processingLog.processedAt,
            outcome: schema.processingLog.outcome,
            details: schema.processingLog.details,
            markdownDiff: sql<string>`LEFT(COALESCE(${schema.webhookEvents.parsedBody}->>'markdown_difference', ${schema.webhookEvents.parsedBody}->>'human_difference', ''), 2500)`,
          })
          .from(schema.processingLog)
          .innerJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
          .leftJoin(schema.webhookEvents, eq(schema.processingLog.webhookEventId, schema.webhookEvents.id))
          .where(and(...plConds))
          .orderBy(isSample ? sql`RANDOM()` : desc(schema.processingLog.processedAt))
          .limit(isSample ? 10 : fetchWindow),
    skipRc || isSample
      ? Promise.resolve([{ count: 0 }])
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(schema.rfpChanges)
          .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
          .where(and(...rcConds)),
    skipPl || isSample
      ? Promise.resolve([{ count: 0 }])
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(schema.processingLog)
          .innerJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
          .where(and(...plConds)),
    db.select().from(schema.hiddenSampleReviews),
  ]);

  const verdictMap = new Map<string, string>();
  const plStatusMap = new Map<number, "new" | "reviewed" | "flagged">();
  for (const v of verdicts) {
    if (v.refKind === "processing_log_status") {
      if (v.verdict === "new" || v.verdict === "reviewed" || v.verdict === "flagged") {
        plStatusMap.set(v.refId, v.verdict);
      }
    } else {
      verdictMap.set(`${v.refKind}:${v.refId}`, v.verdict);
    }
  }

  const allSorted = [
    ...rcRows.map((r) => {
      const { diffSummary, diffLines } = buildDiffSummaryFromRaw(r.rawDiff, r.oldValue, r.newValue);
      const isNoiseOrNotRel = r.changeType === "not_relevant" || r.changeType === "filtered_noise";
      const isPastDueOnly =
        !isNoiseOrNotRel &&
        (DEFAULT_VISIBLE_CHANGE_TYPES as readonly string[]).includes(r.changeType) &&
        Boolean(r.dueDateParsed && r.dueDateParsed < todayIst);
      const isNonNewRfp = !isNoiseOrNotRel && !isPastDueOnly;
      const reasonCategory = isPastDueOnly
        ? "past_due"
        : isNonNewRfp
          ? "non_new_rfp"
          : r.changeType;
      const reason = isPastDueOnly
        ? `Hidden by Past Due filter (due ${r.dueDate || r.dueDateParsed})`
        : isNonNewRfp
          ? `Hidden from default view (change type: ${r.changeType})`
          : r.summary || r.changeType;
      return {
        refKind: "rfp_change" as const,
        id: r.id,
        schoolId: r.schoolId,
        schoolUrl: r.schoolUrl ?? "",
        pagecrawlLink: r.pagecrawlLink ?? "",
        sourceKey: r.sourceKey || "pagecrawl",
        rfpId: r.rfpId,
        rfpTitle: r.rfpTitle,
        dueDate: r.dueDate,
        school: r.schoolName,
        time: r.detectedAt instanceof Date ? r.detectedAt.toISOString() : String(r.detectedAt),
        reason,
        reasonCategory,
        changedLines: diffLines || "(no changed lines stored)",
        diffSummary,
        hasProcurementSignal: hasRfpSignals(`${r.rfpTitle} ${r.rfpId} ${diffLines}`),
        verdict: verdictMap.get(`rfp_change:${r.id}`) ?? null,
        reviewStatus:
          r.reviewStatus === "reviewed" || r.reviewStatus === "flagged"
            ? r.reviewStatus
            : ("new" as const),
        userTrainedNotRelevant: Boolean(r.adminCorrected && r.changeType === "not_relevant"),
      };
    }),
    ...plRows.map((p) => {
      const { diffSummary, diffLines } = buildDiffSummaryFromMarkdown(p.markdownDiff ?? "");
      const reason = p.details || p.outcome;
      return {
        refKind: "processing_log" as const,
        id: p.id,
        schoolId: p.schoolId,
        schoolUrl: p.schoolUrl ?? "",
        pagecrawlLink: p.pagecrawlLink ?? "",
        sourceKey: "pagecrawl",
        rfpId: "",
        rfpTitle: "",
        dueDate: "",
        school: p.schoolName,
        time: p.processedAt instanceof Date ? p.processedAt.toISOString() : String(p.processedAt),
        reason,
        reasonCategory: p.outcome,
        changedLines: diffLines || "(no changed lines stored)",
        diffSummary,
        hasProcurementSignal: hasRfpSignals(diffLines),
        verdict: verdictMap.get(`processing_log:${p.id}`) ?? null,
        reviewStatus: plStatusMap.get(p.id) ?? ("new" as const),
        userTrainedNotRelevant: verdictMap.get(`processing_log:${p.id}`) === "correct_hide",
      };
    }),
  ].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  if (isSample) {
    const sampleItems = allSorted.slice(0, 20);
    return NextResponse.json({
      items: sampleItems,
      total: sampleItems.length,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
  }

  const total = Number(rcCountRes[0]?.count ?? 0) + Number(plCountRes[0]?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(pageNum, totalPages);
  const paged = allSorted.slice((safePage - 1) * limit, safePage * limit);

  return NextResponse.json({
    items: paged,
    total,
    page: safePage,
    limit,
    totalPages,
  });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("restore"),
    refKind: z.enum(["rfp_change", "processing_log"]),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("mark_new_rfp"),
    refKind: z.enum(["rfp_change", "processing_log"]),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("mark_not_new_rfp"),
    refKind: z.enum(["rfp_change", "processing_log"]),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("set_status"),
    refKind: z.enum(["rfp_change", "processing_log"]),
    id: z.number().int().positive(),
    reviewStatus: z.enum(["new", "reviewed", "flagged"]),
  }),
  z.object({
    action: z.literal("verdict"),
    refKind: z.enum(["rfp_change", "processing_log"]),
    id: z.number().int().positive(),
    verdict: z.enum(["correct_hide", "wrongly_hidden"]),
  }),
]);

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
          : parsed.data.action === "verdict"
            ? parsed.data.verdict === "wrongly_hidden"
              ? "restore"
              : "dismiss"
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
    if (refKind === "rfp_change") {
      const [updated] = await db
        .update(schema.rfpChanges)
        .set({ reviewStatus: nextStatus, updatedAt: new Date() })
        .where(eq(schema.rfpChanges.id, id))
        .returning({ id: schema.rfpChanges.id });
      if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
      return NextResponse.json({ ok: true, action, changeId: id, reviewStatus: nextStatus });
    }

    const [log] = await db
      .select({
        pl: schema.processingLog,
        schoolName: schema.schools.name,
      })
      .from(schema.processingLog)
      .leftJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
      .where(eq(schema.processingLog.id, id))
      .limit(1);
    if (!log) return NextResponse.json({ error: "Not found" }, { status: 404 });

    await db
      .insert(schema.hiddenSampleReviews)
      .values({
        refKind: "processing_log_status",
        refId: id,
        schoolName: log.schoolName ?? "",
        reason: log.pl.details || log.pl.outcome,
        changedLines: "",
        verdict: nextStatus,
        reviewedBy: authCheck.user.userId,
      })
      .onConflictDoUpdate({
        target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
        set: { verdict: nextStatus, reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
      });
    return NextResponse.json({ ok: true, action, logId: id, reviewStatus: nextStatus });
  }

  if (action === "mark_new_rfp" || action === "mark_not_new_rfp") {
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
            summary: row.rc.summary || "Confirmed as New RFP from Hidden Items.",
            updatedAt: new Date(),
          })
          .where(eq(schema.rfpChanges.id, id));

        if (row.rc.rfpRowId && schema.rfps) {
          await Promise.resolve(
            db
              .update(schema.rfps)
              .set({ status: "open", lastSeenAt: new Date() })
              .where(
                and(
                  eq(schema.rfps.id, row.rc.rfpRowId),
                  inArray(schema.rfps.status, ["closed", "awarded", "cancelled", "canceled"])
                )
              )
          ).catch(() => {});
        }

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

      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "not_relevant",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: false,
          adminCorrected: true,
          needsReclassify: false,
          summary: "Marked Not New RFP from Hidden Items (AI trained).",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, id));

      await recordDismissedItem(
        {
          refKind: "rfp_change",
          refId: id,
          dismissedByUserId: authCheck.user.userId,
          dismissedByEmail: authCheck.user.email,
          sourceSection: "filtered_records",
          connectionId: row.rc.connectionId ?? null,
          schoolId: row.rc.schoolId ?? null,
          schoolName,
          sourceKey: row.rc.sourceKey || "pagecrawl",
          rfpTitle: row.rc.rfpTitle || "",
          rfpId: row.rc.rfpId || "",
          dueDate: row.rc.dueDate || "",
          summary: row.rc.summary || "",
          diffLines: buildDiffPreviewLines(row.rc.rawDiff, row.rc.oldValue, row.rc.newValue),
          previousChangeType: row.rc.changeType,
          previousNeedsReview: row.rc.needsReview,
          previousReviewStatus: row.rc.reviewStatus || "new",
          previousIsImportant: Boolean(row.rc.isImportant),
        },
        db
      ).catch(() => {});

      const { withdrawAssignmentForChange } = await import("@/lib/sheets/assign");
      await withdrawAssignmentForChange(id, "Marked Not New RFP from Hidden Items").catch(() => {});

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

    // refKind === "processing_log"
    const [log] = await db
      .select({
        pl: schema.processingLog,
        schoolName: schema.schools.name,
        schoolUrl: schema.schools.pageUrl,
        pagecrawlLink: schema.schools.pagecrawlLink,
        schoolPageId: schema.schools.pagecrawlPageId,
        connectionId: schema.schools.connectionId,
        parsedBody: schema.webhookEvents.parsedBody,
        receivedAt: schema.webhookEvents.receivedAt,
      })
      .from(schema.processingLog)
      .leftJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
      .leftJoin(schema.webhookEvents, eq(schema.processingLog.webhookEventId, schema.webhookEvents.id))
      .where(eq(schema.processingLog.id, id))
      .limit(1);
    if (!log) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const parsedPayload = log.parsedBody ? parsePageCrawlWebhookPayload(log.parsedBody) : null;
    const schoolName = log.schoolName ?? parsedPayload?.diff.school_name ?? `Page #${log.schoolPageId || log.pl.id}`;
    const diff: NormalizedDiff = parsedPayload?.diff ?? {
      page_id: log.schoolPageId || "",
      school_name: schoolName,
      page_url: "",
      pagecrawl_link: "",
      added_lines: [],
      removed_lines: [],
      edited_lines: [],
      labels: [],
      detected_at: (log.receivedAt ?? log.pl.processedAt ?? new Date()).toISOString(),
    };

    if (action === "mark_not_new_rfp") {
      await Promise.all([
        db
          .insert(schema.hiddenSampleReviews)
          .values({
            refKind: "processing_log",
            refId: id,
            schoolName,
            reason: log.pl.details || log.pl.outcome,
            changedLines: "",
            verdict: "correct_hide",
            reviewedBy: authCheck.user.userId,
          })
          .onConflictDoUpdate({
            target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
            set: { verdict: "correct_hide", reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
          }),
        db
          .insert(schema.hiddenSampleReviews)
          .values({
            refKind: "processing_log_status",
            refId: id,
            schoolName,
            reason: log.pl.details || log.pl.outcome,
            changedLines: "",
            verdict: "reviewed",
            reviewedBy: authCheck.user.userId,
          })
          .onConflictDoUpdate({
            target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
            set: { verdict: "reviewed", reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
          }),
        recordLabelledExample({
          source: "filtered_report_feedback",
          schoolName,
          diff,
          isRfpChange: false,
          changeType: "not_relevant",
        }),
        recordDismissedItem(
          {
            refKind: "processing_log",
            refId: id,
            dismissedByUserId: authCheck.user.userId,
            dismissedByEmail: authCheck.user.email,
            sourceSection: "filtered_records",
            connectionId: log.connectionId ?? null,
            schoolId: log.pl.schoolId ?? null,
            schoolName,
            schoolUrl: log.schoolUrl || diff.page_url || "",
            pagecrawlLink: log.pagecrawlLink || diff.pagecrawl_link || "",
            sourceKey: "pagecrawl",
            rfpTitle: diff.added_lines[0] || diff.edited_lines[0]?.new || schoolName,
            summary: log.pl.details || log.pl.outcome,
            diffLines: buildDiffPreviewLines(diff),
            previousChangeType: "not_relevant",
            previousNeedsReview: false,
          },
          db
        ).catch(() => {}),
      ]);

      return NextResponse.json({ ok: true, action, logId: id, movedToDismissed: true });
    }

    // mark_new_rfp on processing_log -> promote to rfp_changes + assign to clicking user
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
      structured?.rfp_id || allDiffText.match(RFP_NUMBER_SIGNAL_REGEX)?.[0]?.trim() || "";
    const fallbackDueDate =
      structured?.due_date || allDiffText.match(DATE_SIGNAL_REGEX)?.[0]?.trim() || "";
    const fallbackDueParsed = parseDueDateToIso(fallbackDueDate) ?? "";

    const changeKey = `restored:log:${id}`;
    const [existingChange] = await db
      .select({ id: schema.rfpChanges.id })
      .from(schema.rfpChanges)
      .where(eq(schema.rfpChanges.changeKey, changeKey))
      .limit(1);

    let targetChangeId: number | null = existingChange?.id ?? null;
    if (targetChangeId) {
      const [updatedRc] = await Promise.resolve(
        db
          .update(schema.rfpChanges)
          .set({
            changeType: "new_rfp",
            needsReview: false,
            reviewStatus: "reviewed",
            isImportant: true,
            adminCorrected: true,
            needsReclassify: false,
            summary: "Confirmed as New RFP from Hidden Items.",
            updatedAt: new Date(),
          })
          .where(eq(schema.rfpChanges.id, targetChangeId))
          .returning({ rfpRowId: schema.rfpChanges.rfpRowId })
      ).catch(() => []);
      if (updatedRc?.rfpRowId && schema.rfps) {
        await Promise.resolve(
          db
            .update(schema.rfps)
            .set({ status: "open", lastSeenAt: new Date() })
            .where(
              and(
                eq(schema.rfps.id, updatedRc.rfpRowId),
                inArray(schema.rfps.status, ["closed", "awarded", "cancelled", "canceled"])
              )
            )
        ).catch(() => {});
      }
    } else {
      const [inserted] = await db
        .insert(schema.rfpChanges)
        .values({
          connectionId: log.connectionId ?? null,
          changeKey,
          schoolId: log.pl.schoolId,
          sourceKey: "pagecrawl",
          agencyName: schoolName,
          isEducation: true,
          educationLevel: classifyEducationLevel({ agency: schoolName, title: fallbackTitle }),
          detectedAt: new Date(diff.detected_at),
          changeType: "new_rfp",
          rfpTitle: fallbackTitle.slice(0, 180),
          rfpId: fallbackNumber.slice(0, 80),
          dueDate: fallbackDueDate.slice(0, 80),
          dueDateParsed: fallbackDueParsed,
          summary: "Confirmed as New RFP from Hidden Items.",
          confidence: 0.95,
          classifierModel: "user_confirmed",
          pipelineVersion: "user_confirmed",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: true,
          adminCorrected: true,
          rawDiff: diff as unknown as Record<string, unknown>,
        })
        .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
        .returning({ id: schema.rfpChanges.id });
      targetChangeId = inserted?.id ?? null;
    }

    await recordLabelledExample({
      source: "filtered_report_feedback",
      schoolName,
      diff,
      isRfpChange: true,
      changeType: "new_rfp",
      rfpTitle: fallbackTitle.slice(0, 180),
      rfpNumber: fallbackNumber.slice(0, 80),
      dueDate: fallbackDueDate.slice(0, 80),
    });

    if (targetChangeId) {
      await resolveDismissedItemByRef(
        {
          refKind: "processing_log",
          refId: id,
          status: "restored",
          resolvedByUserId: authCheck.user.userId,
        },
        db
      ).catch(() => {});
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

    return NextResponse.json({ ok: true, action, logId: id });
  }

  if (action === "restore") {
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

      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "other",
          needsReview: true,
          adminCorrected: true,
          summary: "Restored from Hidden Items for human review.",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, id));

      await recordLabelledExample({
        source: "restored_hidden",
        schoolName: row.schoolName ?? row.rc.agencyName,
        diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
        isRfpChange: true,
        changeType: "other",
        rfpTitle: row.rc.rfpTitle,
        rfpNumber: row.rc.rfpId,
        dueDate: row.rc.dueDate,
      });

      return NextResponse.json({ ok: true, restoredId: id });
    }

    return NextResponse.json({ ok: true, restoredLogId: id });
  }

  // Verdict action (weekly hidden sample)
  const { verdict } = parsed.data;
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

    const { diffLines } = buildDiffSummaryFromRaw(row.rc.rawDiff, row.rc.oldValue, row.rc.newValue);
    await db
      .insert(schema.hiddenSampleReviews)
      .values({
        refKind,
        refId: id,
        schoolName: row.schoolName ?? row.rc.agencyName,
        reason: row.rc.summary || row.rc.changeType,
        changedLines: diffLines.slice(0, 300),
        verdict,
        reviewedBy: authCheck.user.userId,
      })
      .onConflictDoUpdate({
        target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
        set: { verdict, reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
      });

    if (verdict === "wrongly_hidden") {
      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "other",
          needsReview: true,
          adminCorrected: true,
          summary: "Restored from Weekly Hidden Sample (wrongly hidden).",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, id));
    }

    await recordLabelledExample({
      source: verdict === "wrongly_hidden" ? "weekly_sample_wrong_hide" : "weekly_sample_correct_hide",
      schoolName: row.schoolName ?? row.rc.agencyName,
      diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
      isRfpChange: verdict === "wrongly_hidden",
      changeType: verdict === "wrongly_hidden" ? "other" : "not_relevant",
      rfpTitle: row.rc.rfpTitle,
      rfpNumber: row.rc.rfpId,
      dueDate: row.rc.dueDate,
    });
  } else {
    const [log] = await db
      .select({
        pl: schema.processingLog,
        schoolName: schema.schools.name,
      })
      .from(schema.processingLog)
      .leftJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
      .where(eq(schema.processingLog.id, id))
      .limit(1);
    if (!log) return NextResponse.json({ error: "Not found" }, { status: 404 });

    await db
      .insert(schema.hiddenSampleReviews)
      .values({
        refKind,
        refId: id,
        schoolName: log.schoolName ?? "",
        reason: log.pl.details || log.pl.outcome,
        changedLines: "",
        verdict,
        reviewedBy: authCheck.user.userId,
      })
      .onConflictDoUpdate({
        target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
        set: { verdict, reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
      });
  }

  return NextResponse.json({ ok: true, verdict });
}
