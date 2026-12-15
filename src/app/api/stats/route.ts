import { NextRequest, NextResponse } from "next/server";
import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { DEFAULT_VISIBLE_CHANGE_TYPES, SHOWN_UPDATE_CHANGE_TYPES } from "@/config/classifier";
import {
  connectionOrSharedScopeCondition,
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { lookupUserAssigneeName } from "@/lib/sheets/resolveAssignee";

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
  const educationOnly = sp.get("educationOnly") === "true";
  const showOtherChanges = sp.get("showOtherChanges") === "true";
  const hidePastDue = sp.get("hidePastDue") !== "false";
  const includeHidden = (authCheck.policy.teamWideAccess || authCheck.effectiveRole === "admin") && sp.get("includeHidden") === "true";

  const isMemberRestricted = authCheck.effectiveRole === "member" || authCheck.user.role === "member";
  let effectiveAssignee = requestedAssignee && requestedAssignee.toLowerCase() !== "all" ? requestedAssignee : "";
  if (isMemberRestricted) {
    const resolved = await lookupUserAssigneeName(authCheck.user);
    effectiveAssignee =
      resolved.assigneeName ?? (resolved.hasAssigneesConfigured ? "__unassigned_none__" : "");
  }

  const allowedIds = await getAllowedConnectionIds(authCheck.user, requestedOwnerId, authCheck.policy);
  const changeScope = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const schoolScope = connectionScopeCondition(schema.schools.connectionId, allowedIds);

  const db = getDb();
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

  const [
    [todayRow],
    [updatedTodayRow],
    [newRfpsRow],
    [closingSoonRow],
    [needsReviewRow],
    [errorsRow],
  ] = await Promise.all([
    db
      .select({ count: sql<number>`COUNT(DISTINCT ${groupKeySql})::int` })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(
        and(
          ...visibleChangeConds,
          eq(schema.rfpChanges.changeType, "new_rfp"),
          eq(schema.rfpChanges.needsReview, false),
          gte(schema.rfpChanges.detectedAt, startOfToday)
        )
      ),
    db
      .select({ count: sql<number>`COUNT(DISTINCT ${groupKeySql})::int` })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(
        and(
          ...visibleChangeConds,
          inArray(schema.rfpChanges.changeType, [...SHOWN_UPDATE_CHANGE_TYPES]),
          eq(schema.rfpChanges.needsReview, false),
          gte(schema.rfpChanges.detectedAt, startOfToday)
        )
      ),
    db
      .select({ count: sql<number>`COUNT(DISTINCT ${groupKeySql})::int` })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(
        and(
          ...visibleChangeConds,
          eq(schema.rfpChanges.changeType, "new_rfp"),
          gte(schema.rfpChanges.detectedAt, sevenDaysAgo)
        )
      ),
    db
      .select({ count: sql<number>`COUNT(DISTINCT ${groupKeySql})::int` })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(
        and(
          ...visibleChangeConds,
          inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]),
          eq(schema.rfpChanges.needsReview, false),
          sql`${schema.rfpChanges.dueDateParsed} >= ${todayIso} AND ${schema.rfpChanges.dueDateParsed} <= ${sevenDaysAheadIso}`
        )
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(and(...baseChangeConds, eq(schema.rfpChanges.needsReview, true))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.schools)
      .where(and(...errConds)),
  ]);

  return NextResponse.json({
    changesToday: todayRow?.count ?? 0,
    updatedToday: updatedTodayRow?.count ?? 0,
    newRfpsThisWeek: newRfpsRow?.count ?? 0,
    closingSoon: closingSoonRow?.count ?? 0,
    needsReviewCount: needsReviewRow?.count ?? 0,
    errorPagesCount: errorsRow?.count ?? 0,
  });
}
