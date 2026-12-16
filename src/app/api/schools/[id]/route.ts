import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { DEFAULT_VISIBLE_CHANGE_TYPES } from "@/config/classifier";
import { formatUpdateSummaryLine } from "@/lib/pipeline/updateLabels";
import {
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireSessionApi,
} from "@/lib/api-auth";
import { lookupUserAssigneeName } from "@/lib/sheets/resolveAssignee";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireSessionApi();
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const schoolId = Number(id);
  if (!Number.isInteger(schoolId) || schoolId <= 0) {
    return NextResponse.json({ error: "Invalid school ID" }, { status: 400 });
  }

  const sp = req.nextUrl.searchParams;
  const showOtherChanges = sp.get("showOtherChanges") === "true";
  const pageSize = 25;
  const changesPage = Math.max(1, Number(sp.get("changesPage") || "1") || 1);
  const listingsPage = Math.max(1, Number(sp.get("listingsPage") || "1") || 1);

  const [allowedIds, memberScope] = await Promise.all([
    getAllowedConnectionIds(authCheck.user),
    authCheck.user.role === "member"
      ? lookupUserAssigneeName(authCheck.user)
      : Promise.resolve({ assigneeName: null, hasAssigneesConfigured: false }),
  ]);
  const scopeCond = connectionScopeCondition(schema.schools.connectionId, allowedIds);
  const whereCond = scopeCond
    ? and(eq(schema.schools.id, schoolId), scopeCond)
    : eq(schema.schools.id, schoolId);

  const memberAssigneeCond =
    authCheck.user.role === "member" && memberScope.hasAssigneesConfigured
      ? memberScope.assigneeName
        ? sql`(${schema.rfpChanges.needsReview} = true OR EXISTS (
            SELECT 1 FROM rfp_assignments ra
            WHERE (ra.rfp_change_id = ${schema.rfpChanges.id}
              OR (${schema.rfpChanges.rfpRowId} IS NOT NULL AND ra.rfp_row_id = ${schema.rfpChanges.rfpRowId}))
              AND ra.status NOT IN ('withdrawn', 'reassigned')
              AND lower(ra.assignee_name) = lower(${memberScope.assigneeName})
          ))`
        : sql`${schema.rfpChanges.needsReview} = true`
      : undefined;

  const baseChangeWhere = showOtherChanges
    ? and(eq(schema.rfpChanges.schoolId, schoolId), sql`${schema.rfpChanges.changeType} != 'not_relevant'`)
    : and(
        eq(schema.rfpChanges.schoolId, schoolId),
        sql`(${schema.rfpChanges.changeType} IN (${sql.join(
          DEFAULT_VISIBLE_CHANGE_TYPES.map((t) => sql`${t}`),
          sql`, `
        )}) OR ${schema.rfpChanges.needsReview} = true)`
      );

  const changeWhere = memberAssigneeCond ? and(baseChangeWhere, memberAssigneeCond) : baseChangeWhere;

  const db = getDb();
  const [[school], rawChanges, [changesCountRow], currentListings, [listingsCountRow]] = await Promise.all([
    db
      .select({
        id: schema.schools.id,
        name: schema.schools.name,
        pageUrl: schema.schools.pageUrl,
        pagecrawlLink: schema.schools.pagecrawlLink,
        status: schema.schools.status,
        labels: schema.schools.labels,
      })
      .from(schema.schools)
      .where(whereCond)
      .limit(1),
    db
      .select({
        id: schema.rfpChanges.id,
        detectedAt: schema.rfpChanges.detectedAt,
        changeType: schema.rfpChanges.changeType,
        oldValue: schema.rfpChanges.oldValue,
        newValue: schema.rfpChanges.newValue,
        dueDate: schema.rfpChanges.dueDate,
        rfpTitle: schema.rfpChanges.rfpTitle,
        rfpId: schema.rfpChanges.rfpId,
        summary: schema.rfpChanges.summary,
        reviewStatus: schema.rfpChanges.reviewStatus,
        confidence: schema.rfpChanges.confidence,
        needsReview: schema.rfpChanges.needsReview,
        sourceNotice: schema.rfpChanges.sourceNotice,
      })
      .from(schema.rfpChanges)
      .where(changeWhere)
      .orderBy(desc(schema.rfpChanges.detectedAt))
      .limit(pageSize)
      .offset((changesPage - 1) * pageSize),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.rfpChanges)
      .where(changeWhere),
    db
      .select({
        id: schema.rfps.id,
        rfpNumber: schema.rfps.rfpNumber,
        title: schema.rfps.title,
        dueDate: schema.rfps.dueDate,
        status: schema.rfps.status,
        isBaseline: schema.rfps.isBaseline,
        detailUrl: schema.rfps.detailUrl,
        documents: schema.rfps.documents,
        firstSeenAt: schema.rfps.firstSeenAt,
        lastSeenAt: schema.rfps.lastSeenAt,
      })
      .from(schema.rfps)
      .where(eq(schema.rfps.schoolId, schoolId))
      .orderBy(schema.rfps.isBaseline, desc(schema.rfps.lastSeenAt))
      .limit(pageSize)
      .offset((listingsPage - 1) * pageSize),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.rfps)
      .where(eq(schema.rfps.schoolId, schoolId)),
  ]);

  if (!school) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const changes = rawChanges.map((c) => ({
    ...c,
    updateOneLiner: formatUpdateSummaryLine(c),
  }));

  const changesTotal = changesCountRow?.count ?? 0;
  const listingsTotal = listingsCountRow?.count ?? 0;

  return NextResponse.json({
    school,
    changes,
    currentListings,
    changesPagination: {
      page: changesPage,
      limit: pageSize,
      total: changesTotal,
      totalPages: Math.max(1, Math.ceil(changesTotal / pageSize)),
    },
    listingsPagination: {
      page: listingsPage,
      limit: pageSize,
      total: listingsTotal,
      totalPages: Math.max(1, Math.ceil(listingsTotal / pageSize)),
    },
  });
}
