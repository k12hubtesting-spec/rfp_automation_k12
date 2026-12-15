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

  const showOtherChanges = req.nextUrl.searchParams.get("showOtherChanges") === "true";

  const allowedIds = await getAllowedConnectionIds(authCheck.user);
  const scopeCond = connectionScopeCondition(schema.schools.connectionId, allowedIds);
  const whereCond = scopeCond
    ? and(eq(schema.schools.id, schoolId), scopeCond)
    : eq(schema.schools.id, schoolId);

  const db = getDb();
  const [school] = await db
    .select()
    .from(schema.schools)
    .where(whereCond)
    .limit(1);

  if (!school) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const memberScope =
    authCheck.user.role === "member"
      ? await lookupUserAssigneeName(authCheck.user)
      : { assigneeName: null, hasAssigneesConfigured: false };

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

  const rawChanges = await db
    .select()
    .from(schema.rfpChanges)
    .where(changeWhere)
    .orderBy(desc(schema.rfpChanges.detectedAt))
    .limit(100);

  const changes = rawChanges.map((c) => ({
    ...c,
    updateOneLiner: formatUpdateSummaryLine(c),
  }));

  const currentListings = await db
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
    .orderBy(schema.rfps.isBaseline, desc(schema.rfps.lastSeenAt));

  return NextResponse.json({ school, changes, currentListings });
}
