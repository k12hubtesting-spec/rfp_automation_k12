import { after, NextRequest, NextResponse } from "next/server";
import { and, desc, eq, gt, ilike, isNull, or, sql, SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireMemberOrAdminApi } from "@/lib/api-auth";
import { stripBlockedFields } from "@/lib/accessPolicy";
import { trimRawDiffContext, trimRfpDetailsText } from "@/lib/pagecrawl/trimDiffContext";
import { parsePageCrawlWebhookPayload } from "@/lib/pagecrawl/parsePayload";
import {
  finalizeSoftDeleteDismissedRef,
  promoteDismissedRefToNewRfp,
} from "@/lib/dismissed/actions";
import {
  detectDismissedRecordsTable,
  DismissRefKind,
  softDeleteExpiredDismissedRecords,
} from "@/lib/dismissed/service";

export const dynamic = "force-dynamic";

let lastDismissedExpirySweepAt = 0;
const DISMISSED_EXPIRY_SWEEP_INTERVAL_MS = 5 * 60_000;

const SOURCE_LABELS: Record<string, string> = {
  new_rfps: "New RFPs",
  manual_review: "Manual Review",
  filtered_records: "Filtered-Out Records",
};

function computeDaysRemaining(expiresAt: Date, now: Date): number {
  const diffMs = expiresAt.getTime() - now.getTime();
  if (diffMs <= 0) return 0;
  return Math.max(1, Math.ceil(diffMs / 86_400_000));
}

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const hasTable = await detectDismissedRecordsTable(db);
  if (!hasTable || !("dismissedRecords" in schema) || !schema.dismissedRecords) {
    return NextResponse.json({
      items: [],
      total: 0,
      page: 1,
      limit: 25,
      totalPages: 1,
      sourceCounts: { all: 0, new_rfps: 0, manual_review: 0, filtered_records: 0 },
      users: [],
    });
  }

  const now = new Date();
  const isMemberRestricted =
    authCheck.effectiveRole === "member" || authCheck.user.role === "member";
  const sp = req.nextUrl.searchParams;
  const detailId = Number(sp.get("detailId") || "0");

  // Trigger non-blocking expiry cleanup at most once every 5 minutes on list reads;
  // reads already enforce `expires_at > now`, so UI results remain strictly fresh.
  if (
    !(Number.isInteger(detailId) && detailId > 0) &&
    Date.now() - lastDismissedExpirySweepAt > DISMISSED_EXPIRY_SWEEP_INTERVAL_MS
  ) {
    lastDismissedExpirySweepAt = Date.now();
    try {
      after(async () => {
        await softDeleteExpiredDismissedRecords(new Date()).catch(() => 0);
      });
    } catch {
      // Outside Next.js request scope (unit tests)
    }
  }

  if (Number.isInteger(detailId) && detailId > 0) {
    const conds: SQL[] = [
      eq(schema.dismissedRecords.id, detailId),
      eq(schema.dismissedRecords.status, "pending"),
      isNull(schema.dismissedRecords.deletedAt),
      gt(schema.dismissedRecords.expiresAt, now),
    ];
    if (isMemberRestricted) {
      conds.push(eq(schema.dismissedRecords.dismissedByUserId, authCheck.user.userId));
    }

    const [rec] = await db
      .select()
      .from(schema.dismissedRecords)
      .where(and(...conds))
      .limit(1);

    if (!rec) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const sectionLabel = SOURCE_LABELS[rec.sourceSection] ?? "Dismissed";
    const filterReason = `Dismissed from ${sectionLabel}${rec.dismissedByEmail ? ` by ${rec.dismissedByEmail}` : ""} — auto-deletes in ${computeDaysRemaining(new Date(rec.expiresAt), now)} day(s) unless marked New RFP`;

    if (rec.refKind === "rfp_change") {
      const [row] = await db
        .select({
          change: schema.rfpChanges,
          school: {
            id: schema.schools.id,
            name: schema.schools.name,
            pageUrl: schema.schools.pageUrl,
            pagecrawlLink: schema.schools.pagecrawlLink,
            labels: schema.schools.labels,
          },
          rfp: {
            id: schema.rfps.id,
            detailUrl: schema.rfps.detailUrl,
            documents: schema.rfps.documents,
            linksFound: schema.rfps.linksFound,
            status: schema.rfps.status,
            agency: schema.rfps.agency,
            postedDate: schema.rfps.postedDate,
            sourceNotice: schema.rfps.sourceNotice,
            sourcePageUrl: schema.rfps.sourcePageUrl,
          },
        })
        .from(schema.rfpChanges)
        .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
        .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
        .where(eq(schema.rfpChanges.id, rec.refId))
        .limit(1);

      if (row) {
        const detail = stripBlockedFields(
          {
            ...row.change,
            rfpDetails: trimRfpDetailsText(row.change.rfpDetails),
            rawDiff: trimRawDiffContext(row.change.rawDiff),
            schoolName: row.school?.name ?? row.change.agencyName ?? rec.schoolName,
            schoolUrl: row.school?.pageUrl || row.rfp?.sourcePageUrl || rec.schoolUrl,
            pagecrawlLink: row.school?.pagecrawlLink || rec.pagecrawlLink,
            schoolLabels: row.school?.labels ?? [],
            detailUrl: row.rfp?.detailUrl ?? "",
            documents: row.rfp?.documents ?? [],
            linksFound: row.rfp?.linksFound ?? false,
            rfpStatus: row.rfp?.status ?? "",
            agencyName: row.change.agencyName || row.rfp?.agency || row.school?.name || rec.schoolName,
            postedDate: row.change.postedDate || row.rfp?.postedDate || "",
            sourceNotice: row.change.sourceNotice || row.rfp?.sourceNotice || "",
            assigneeName: "",
            filterReason,
            updateHistory: [],
          },
          authCheck.policy,
          authCheck.effectiveRole
        );
        return NextResponse.json({ detail });
      }
    }

    // Fallback or check_ledger / processing_log detail view
    let parsedBody: Record<string, unknown> | null = null;
    if (rec.refKind === "check_ledger") {
      const [cl] = await db
        .select({ parsedBody: schema.webhookEvents.parsedBody })
        .from(schema.checkLedger)
        .leftJoin(schema.webhookEvents, eq(schema.checkLedger.webhookEventId, schema.webhookEvents.id))
        .where(eq(schema.checkLedger.id, rec.refId))
        .limit(1);
      parsedBody = (cl?.parsedBody as Record<string, unknown> | null) ?? null;
    } else if (rec.refKind === "processing_log") {
      const [pl] = await db
        .select({ parsedBody: schema.webhookEvents.parsedBody })
        .from(schema.processingLog)
        .leftJoin(schema.webhookEvents, eq(schema.processingLog.webhookEventId, schema.webhookEvents.id))
        .where(eq(schema.processingLog.id, rec.refId))
        .limit(1);
      parsedBody = (pl?.parsedBody as Record<string, unknown> | null) ?? null;
    }

    const parsed = parsedBody ? parsePageCrawlWebhookPayload(parsedBody) : null;
    const addedLines = parsed?.diff.added_lines?.length
      ? parsed.diff.added_lines
      : rec.diffLines
          .split("\n")
          .filter((l) => l.startsWith("+ "))
          .map((l) => l.slice(2));
    const removedLines = parsed?.diff.removed_lines?.length
      ? parsed.diff.removed_lines
      : rec.diffLines
          .split("\n")
          .filter((l) => l.startsWith("- "))
          .map((l) => l.slice(2));

    const detail = stripBlockedFields(
      {
        id: rec.id,
        schoolId: rec.schoolId,
        schoolName: rec.schoolName || "Direct Source",
        schoolUrl: rec.schoolUrl || parsed?.diff.page_url || "",
        pagecrawlLink: rec.pagecrawlLink || parsed?.diff.pagecrawl_link || "",
        schoolLabels: parsed?.diff.labels ?? [],
        sourceKey: rec.sourceKey || "pagecrawl",
        detectedAt: rec.dismissedAt.toISOString(),
        changeType: "not_relevant",
        rfpTitle: rec.rfpTitle || rec.schoolName,
        rfpId: rec.rfpId,
        dueDate: rec.dueDate,
        oldValue: "",
        newValue: "",
        summary: rec.summary || filterReason,
        rfpDetails: "",
        aiSummary: "",
        aiPriorityScore: null,
        confidence: 0,
        needsReview: false,
        reviewStatus: "reviewed" as const,
        notes: "",
        isImportant: false,
        isEducation: true,
        educationLevel: "k12",
        tags: [],
        detailUrl: "",
        documents: [],
        linksFound: false,
        rawDiff: {
          added_lines: addedLines,
          removed_lines: removedLines,
          edited_lines: parsed?.diff.edited_lines ?? [],
        },
        agencyName: rec.schoolName,
        postedDate: "",
        sourceNotice: "",
        assigneeName: "",
        filterReason,
        updateHistory: [],
      },
      authCheck.policy,
      authCheck.effectiveRole
    );
    return NextResponse.json({ detail });
  }

  const source = (sp.get("source") || "all").trim();
  const q = (sp.get("q") || "").trim();
  const requestedUserId = Number(sp.get("userId") || "0");
  const rawPage = Number(sp.get("page") || "1");
  const rawLimit = Number(sp.get("limit") || "25");
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, Math.floor(rawLimit))) : 25;
  const offset = (page - 1) * limit;

  const baseConds: SQL[] = [
    eq(schema.dismissedRecords.status, "pending"),
    isNull(schema.dismissedRecords.deletedAt),
    gt(schema.dismissedRecords.expiresAt, now),
  ];

  if (isMemberRestricted) {
    baseConds.push(eq(schema.dismissedRecords.dismissedByUserId, authCheck.user.userId));
  } else if (Number.isInteger(requestedUserId) && requestedUserId > 0) {
    baseConds.push(eq(schema.dismissedRecords.dismissedByUserId, requestedUserId));
  }

  const filterConds: SQL[] = [...baseConds];
  if (source !== "all" && ["new_rfps", "manual_review", "filtered_records"].includes(source)) {
    filterConds.push(eq(schema.dismissedRecords.sourceSection, source));
  }
  if (q) {
    const pattern = `%${q}%`;
    const searchCond = or(
      ilike(schema.dismissedRecords.schoolName, pattern),
      ilike(schema.dismissedRecords.rfpTitle, pattern),
      ilike(schema.dismissedRecords.rfpId, pattern),
      ilike(schema.dismissedRecords.summary, pattern),
      ilike(schema.dismissedRecords.diffLines, pattern)
    );
    if (searchCond) filterConds.push(searchCond);
  }

  const baseWhere = and(...baseConds)!;
  const listWhere = and(...filterConds)!;

  const [countRows, sourceCountRows, rawItems, distinctUsers] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.dismissedRecords)
      .where(listWhere),
    db
      .select({
        sourceSection: schema.dismissedRecords.sourceSection,
        count: sql<number>`count(*)::int`,
      })
      .from(schema.dismissedRecords)
      .where(baseWhere)
      .groupBy(schema.dismissedRecords.sourceSection),
    db
      .select()
      .from(schema.dismissedRecords)
      .where(listWhere)
      .orderBy(desc(schema.dismissedRecords.dismissedAt), desc(schema.dismissedRecords.id))
      .limit(limit)
      .offset(offset),
    isMemberRestricted
      ? Promise.resolve([])
      : db
          .select({
            userId: schema.dismissedRecords.dismissedByUserId,
            email: schema.dismissedRecords.dismissedByEmail,
            count: sql<number>`count(*)::int`,
          })
          .from(schema.dismissedRecords)
          .where(
            and(
              eq(schema.dismissedRecords.status, "pending"),
              isNull(schema.dismissedRecords.deletedAt),
              gt(schema.dismissedRecords.expiresAt, now)
            )
          )
          .groupBy(
            schema.dismissedRecords.dismissedByUserId,
            schema.dismissedRecords.dismissedByEmail
          ),
  ]);

  const sourceCounts = {
    all: 0,
    new_rfps: 0,
    manual_review: 0,
    filtered_records: 0,
  };
  for (const r of sourceCountRows) {
    const cnt = Number(r.count ?? 0);
    sourceCounts.all += cnt;
    if (r.sourceSection === "new_rfps") sourceCounts.new_rfps = cnt;
    else if (r.sourceSection === "manual_review") sourceCounts.manual_review = cnt;
    else if (r.sourceSection === "filtered_records") sourceCounts.filtered_records = cnt;
  }

  const total = Number(countRows[0]?.count ?? 0);
  const items = rawItems.map((r) => ({
    id: r.id,
    refKind: r.refKind,
    refId: r.refId,
    sourceSection: r.sourceSection,
    schoolId: r.schoolId,
    schoolName: r.schoolName || "Direct Source",
    schoolUrl: r.schoolUrl,
    pagecrawlLink: r.pagecrawlLink,
    sourceKey: r.sourceKey || "pagecrawl",
    rfpTitle: r.rfpTitle,
    rfpId: r.rfpId,
    dueDate: r.dueDate,
    summary: r.summary,
    diffLines: r.diffLines,
    dismissedByUserId: r.dismissedByUserId,
    dismissedByEmail: r.dismissedByEmail,
    dismissedAt: r.dismissedAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    daysRemaining: computeDaysRemaining(r.expiresAt, now),
    isOwn: r.dismissedByUserId === authCheck.user.userId,
  }));

  return NextResponse.json({
    items,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    sourceCounts,
    users: distinctUsers
      .filter((u) => u.userId != null)
      .map((u) => ({ userId: u.userId!, email: u.email, count: u.count })),
  });
}

const postSchema = z.object({
  id: z.number().int().positive(),
  action: z.enum(["mark_new_rfp", "soft_delete"]),
});

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const requiredAction = parsed.data.action === "mark_new_rfp" ? "confirm" : "dismiss";
  const authCheck = await requireMemberOrAdminApi(req, { action: requiredAction });
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const hasTable = await detectDismissedRecordsTable(db);
  if (!hasTable || !("dismissedRecords" in schema) || !schema.dismissedRecords) {
    return NextResponse.json({ error: "Dismissed records storage unavailable" }, { status: 503 });
  }

  const isMemberRestricted =
    authCheck.effectiveRole === "member" || authCheck.user.role === "member";

  const conds: SQL[] = [
    eq(schema.dismissedRecords.id, parsed.data.id),
    eq(schema.dismissedRecords.status, "pending"),
    isNull(schema.dismissedRecords.deletedAt),
  ];
  if (isMemberRestricted) {
    conds.push(eq(schema.dismissedRecords.dismissedByUserId, authCheck.user.userId));
  }

  const [rec] = await db
    .select()
    .from(schema.dismissedRecords)
    .where(and(...conds))
    .limit(1);

  if (!rec) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (parsed.data.action === "mark_new_rfp") {
    const promoted = await promoteDismissedRefToNewRfp({
      refKind: rec.refKind as DismissRefKind,
      refId: rec.refId,
      actingUserId: authCheck.user.userId,
      db,
    });
    if (!promoted) {
      return NextResponse.json({ error: "Underlying record not found" }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      action: "mark_new_rfp",
      id: rec.id,
      changeId: promoted.changeId,
      assignmentInfo: promoted.assignmentInfo,
    });
  }

  await finalizeSoftDeleteDismissedRef({
    refKind: rec.refKind as DismissRefKind,
    refId: rec.refId,
    actingUserId: authCheck.user.userId,
    schoolName: rec.schoolName,
    rfpTitle: rec.rfpTitle,
    rfpNumber: rec.rfpId,
    dueDate: rec.dueDate,
    db,
  });

  return NextResponse.json({
    ok: true,
    action: "soft_delete",
    id: rec.id,
  });
}
