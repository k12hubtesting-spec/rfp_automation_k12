import { NextRequest, NextResponse } from "next/server";
import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { DEFAULT_VISIBLE_CHANGE_TYPES, SHOWN_UPDATE_CHANGE_TYPES } from "@/config/classifier";
import {
  connectionOrSharedScopeCondition,
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { lookupUserAssigneeName } from "@/lib/sheets/resolveAssignee";
import {
  dedupSchoolUrlKeySql,
  detectNormalizedUrlColumn,
  detectUserSchoolsTable,
  memberUserSchoolCondition,
} from "@/lib/workspace/urlScope";

const RFP_VISIBLE_CHANGE_TYPES = [
  "new_rfp",
  "due_date_changed",
  "status_changed",
  "addendum",
  "closed_or_awarded",
  "removed",
];

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const requestedOwnerId = sp.get("ownerId") ? Number(sp.get("ownerId")) : null;
  const requestedAssignee = sp.get("assignee")?.trim();
  const educationOnly = sp.get("educationOnly") !== "false";
  const showOtherChanges = sp.get("showOtherChanges") === "true";
  const hidePastDue = sp.get("hidePastDue") !== "false";
  const includeHidden = (authCheck.policy.teamWideAccess || authCheck.effectiveRole === "admin") && sp.get("includeHidden") === "true";

  const db = getDb();
  const isMemberRestricted = authCheck.effectiveRole === "member" || authCheck.user.role === "member";
  const [resolvedAssignee, allowedIds, hasUserSchools, hasNormalizedUrl] = await Promise.all([
    isMemberRestricted ? lookupUserAssigneeName(authCheck.user) : Promise.resolve(null),
    getAllowedConnectionIds(authCheck.user, requestedOwnerId, authCheck.policy),
    isMemberRestricted && authCheck.user.userId != null
      ? detectUserSchoolsTable(db)
      : Promise.resolve(false),
    typeof (db as { execute?: unknown }).execute === "function"
      ? detectNormalizedUrlColumn(db)
      : Promise.resolve(false),
  ]);
  let effectiveAssignee = requestedAssignee && requestedAssignee.toLowerCase() !== "all" ? requestedAssignee : "";
  if (isMemberRestricted && resolvedAssignee) {
    effectiveAssignee =
      resolvedAssignee.assigneeName ?? (resolvedAssignee.hasAssigneesConfigured ? "__unassigned_none__" : "");
  }
  const changeScope = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const schoolScope =
    hasUserSchools && authCheck.user.userId != null
      ? memberUserSchoolCondition(schema.schools.id, authCheck.user.userId)
      : connectionScopeCondition(schema.schools.connectionId, allowedIds);
  const now = new Date();
  const todayIst = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const startOfToday = new Date(`${todayIst}T00:00:00+05:30`);

  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const todayIso = todayIst;
  const sevenDaysAheadIso = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
    .toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

  const notTestCond = or(isNull(schema.rfpChanges.schoolId), eq(schema.schools.isTest, false));
  const baseChangeConds = notTestCond ? [notTestCond] : [];
  if (changeScope) baseChangeConds.push(changeScope);
  if (educationOnly) baseChangeConds.push(eq(schema.rfpChanges.isEducation, true));
  if (!includeHidden) {
    if (showOtherChanges) {
      const rfpOnlyCond = or(
        inArray(schema.rfpChanges.changeType, RFP_VISIBLE_CHANGE_TYPES),
        eq(schema.rfpChanges.needsReview, true)
      );
      if (rfpOnlyCond) baseChangeConds.push(rfpOnlyCond);
    } else {
      const defaultOnlyCond = or(
        inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]),
        eq(schema.rfpChanges.needsReview, true)
      );
      if (defaultOnlyCond) baseChangeConds.push(defaultOnlyCond);
    }
  }

  const groupKeySql = sql<string>`(COALESCE('school:' || ${schema.rfpChanges.schoolId}::text, 'agency:' || lower(COALESCE(NULLIF(${schema.rfpChanges.agencyName}, ''), 'unknown'))) || '|' || to_char(${schema.rfpChanges.detectedAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'))`;

  const notPastDueCond = hidePastDue
    ? or(
      isNull(schema.rfpChanges.dueDateParsed),
      eq(schema.rfpChanges.dueDateParsed, ""),
      gte(schema.rfpChanges.dueDateParsed, todayIso)
    )
    : undefined;
  const visibleChangeConds = notPastDueCond ? [...baseChangeConds, notPastDueCond] : [...baseChangeConds];
  if (effectiveAssignee) {
    visibleChangeConds.push(
      sql`EXISTS (
        SELECT 1 FROM rfp_assignments ra
        WHERE (ra.rfp_change_id = ${schema.rfpChanges.id}
          OR (${schema.rfpChanges.rfpRowId} IS NOT NULL AND ra.rfp_row_id = ${schema.rfpChanges.rfpRowId}))
          AND ra.status NOT IN ('withdrawn', 'reassigned')
          AND lower(ra.assignee_name) = lower(${effectiveAssignee})
      )`
    );
  }

  const errConds = [
    eq(schema.schools.isTest, false),
    inArray(schema.schools.contentState, ["unreadable", "stale", "no_data"]),
  ];
  if (schoolScope) errConds.push(schoolScope);

  const errCountExpr = hasNormalizedUrl
    ? sql<number>`COUNT(DISTINCT ${dedupSchoolUrlKeySql()})::int`
    : sql<number>`count(*)::int`;

  const visibleSql =
    visibleChangeConds.length > 0 ? and(...visibleChangeConds) : sql`true`;

  // Bound rfp_changes scan cleanly to rows that can actually contribute to today/7d/closing-soon metrics
  const windowBoundCond = or(
    gte(schema.rfpChanges.detectedAt, sevenDaysAgo),
    and(
      gte(schema.rfpChanges.dueDateParsed, todayIso),
      lte(schema.rfpChanges.dueDateParsed, sevenDaysAheadIso)
    )
  );
  const statsWhereConds = windowBoundCond ? [...baseChangeConds, windowBoundCond] : baseChangeConds;

  const [[changeAggRow], [errorsRow]] = await Promise.all([
    db
      .select({
        changesToday: sql<number>`COUNT(DISTINCT CASE WHEN ${visibleSql} AND ${schema.rfpChanges.changeType} = 'new_rfp' AND ${schema.rfpChanges.needsReview} = false AND ${schema.rfpChanges.detectedAt} >= ${startOfToday} THEN ${groupKeySql} END)::int`,
        updatedToday: sql<number>`COUNT(DISTINCT CASE WHEN ${visibleSql} AND ${inArray(schema.rfpChanges.changeType, [...SHOWN_UPDATE_CHANGE_TYPES])} AND ${schema.rfpChanges.needsReview} = false AND ${schema.rfpChanges.detectedAt} >= ${startOfToday} THEN ${groupKeySql} END)::int`,
        newRfpsThisWeek: sql<number>`COUNT(DISTINCT CASE WHEN ${visibleSql} AND ${schema.rfpChanges.changeType} = 'new_rfp' AND ${schema.rfpChanges.detectedAt} >= ${sevenDaysAgo} THEN ${groupKeySql} END)::int`,
        closingSoon: sql<number>`COUNT(DISTINCT CASE WHEN ${visibleSql} AND ${inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES])} AND ${schema.rfpChanges.needsReview} = false AND ${schema.rfpChanges.dueDateParsed} >= ${todayIso} AND ${schema.rfpChanges.dueDateParsed} <= ${sevenDaysAheadIso} THEN ${groupKeySql} END)::int`,
        needsReviewCount: sql<number>`COUNT(*) FILTER (WHERE ${visibleSql} AND ${schema.rfpChanges.needsReview} = true AND ${schema.rfpChanges.detectedAt} >= ${startOfToday})::int`,
      })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(and(...statsWhereConds)),
    db
      .select({ count: errCountExpr })
      .from(schema.schools)
      .where(and(...errConds)),
  ]);

  return NextResponse.json({
    changesToday: changeAggRow?.changesToday ?? 0,
    updatedToday: changeAggRow?.updatedToday ?? 0,
    newRfpsThisWeek: changeAggRow?.newRfpsThisWeek ?? 0,
    closingSoon: changeAggRow?.closingSoon ?? 0,
    needsReviewCount: changeAggRow?.needsReviewCount ?? 0,
    errorPagesCount: errorsRow?.count ?? 0,
  });
}
