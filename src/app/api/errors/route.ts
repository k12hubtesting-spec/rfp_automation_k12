import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ilike, inArray, or, sql, SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import {
  dedupSchoolUrlKeySql,
  detectNormalizedUrlColumn,
  detectUserSchoolsTable,
  memberUserSchoolCondition,
} from "@/lib/workspace/urlScope";

const ATTENTION_STATES = ["unreadable", "stale", "no_data"];

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const requestedOwnerId = sp.get("ownerId") ? Number(sp.get("ownerId")) : null;
  const db = getDb();
  const isMemberRestricted = authCheck.effectiveRole === "member" || authCheck.user.role === "member";
  const [hasUserSchools, hasNormalizedUrl] = await Promise.all([
    isMemberRestricted ? detectUserSchoolsTable(db) : Promise.resolve(false),
    typeof (db as { execute?: unknown }).execute === "function"
      ? detectNormalizedUrlColumn(db)
      : Promise.resolve(false),
  ]);
  const allowedIds =
    isMemberRestricted && hasUserSchools
      ? null
      : await getAllowedConnectionIds(authCheck.user, requestedOwnerId, authCheck.policy);
  const scopeCond =
    isMemberRestricted && hasUserSchools
      ? memberUserSchoolCondition(schema.schools.id, authCheck.user.userId)
      : connectionScopeCondition(schema.schools.connectionId, allowedIds);

  const stateFilter = (sp.get("state") || sp.get("status") || "").trim();
  const q = sp.get("q")?.trim();
  const page = Math.max(1, Number(sp.get("page") || "1") || 1);
  const limit = Math.min(25, Math.max(1, Number(sp.get("limit") || "25") || 25));
  const offset = (page - 1) * limit;

  const conditions: SQL[] = [
    eq(schema.schools.isTest, false),
    inArray(schema.schools.contentState, ATTENTION_STATES),
  ];
  if (scopeCond) conditions.push(scopeCond);
  if (stateFilter && ATTENTION_STATES.includes(stateFilter)) {
    conditions.push(eq(schema.schools.contentState, stateFilter));
  }
  if (q) {
    const cond = or(
      ilike(schema.schools.name, `%${q}%`),
      ilike(schema.schools.pageUrl, `%${q}%`),
      ilike(schema.schools.contentStateReason, `%${q}%`)
    );
    if (cond) conditions.push(cond);
  }

  const whereClause = and(...conditions)!;

  const baseScopeCond = scopeCond
    ? and(
        eq(schema.schools.isTest, false),
        inArray(schema.schools.contentState, ATTENTION_STATES),
        scopeCond
      )!
    : and(
        eq(schema.schools.isTest, false),
        inArray(schema.schools.contentState, ATTENTION_STATES)
      )!;

  let total = 0;
  let statusCounts: Array<{ status: string; count: number }> = [];
  let items: Array<Record<string, unknown>> = [];

  if (hasNormalizedUrl) {
    const urlKeyExpr = dedupSchoolUrlKeySql();
    const [statusRes, itemsRes] = await Promise.all([
      db.execute(sql`
        SELECT status, COUNT(*)::int AS count
        FROM (
          SELECT DISTINCT ON (${urlKeyExpr})
            schools.content_state AS status
          FROM schools
          WHERE ${baseScopeCond}
          ORDER BY (${urlKeyExpr}), schools.updated_at DESC, schools.id DESC
        ) dedup
        GROUP BY status
        ORDER BY count DESC
      `),
      db.execute(sql`
        SELECT
          dedup.id,
          dedup.id AS "schoolId",
          dedup.name AS "schoolName",
          dedup.page_url AS "schoolUrl",
          dedup.pagecrawl_link AS "pagecrawlLink",
          dedup.content_state AS status,
          dedup.content_state_reason AS "errorMessage",
          dedup.created_at AS "firstSeen",
          COALESCE(dedup.last_content_seen_at, dedup.updated_at) AS "lastSeen",
          NULL AS "resolvedAt",
          COUNT(*) OVER()::int AS "totalCount"
        FROM (
          SELECT DISTINCT ON (${urlKeyExpr})
            schools.id,
            schools.name,
            schools.page_url,
            schools.pagecrawl_link,
            schools.content_state,
            schools.content_state_reason,
            schools.created_at,
            schools.last_content_seen_at,
            schools.updated_at
          FROM schools
          WHERE ${whereClause}
          ORDER BY (${urlKeyExpr}), schools.updated_at DESC, schools.id DESC
        ) dedup
        ORDER BY dedup.updated_at DESC, dedup.id DESC
        LIMIT ${limit}
        OFFSET ${offset}
      `),
    ]);
    const sRows = Array.isArray(statusRes) ? statusRes : ((statusRes as { rows?: Array<Record<string, unknown>> }).rows ?? []);
    const iRows = Array.isArray(itemsRes) ? itemsRes : ((itemsRes as { rows?: Array<Record<string, unknown>> }).rows ?? []);
    if (iRows.length > 0) {
      total = Number(iRows[0]?.totalCount ?? iRows.length);
    } else if (offset > 0) {
      const countRes = await db.execute(sql`
        SELECT COUNT(DISTINCT ${urlKeyExpr})::int AS count
        FROM schools
        WHERE ${whereClause}
      `);
      const cRows = Array.isArray(countRes) ? countRes : ((countRes as { rows?: Array<Record<string, unknown>> }).rows ?? []);
      total = Number(cRows[0]?.count ?? 0);
    }
    statusCounts = sRows as Array<{ status: string; count: number }>;
    items = iRows.map(({ totalCount: _tc, ...rest }) => rest);
  } else {
    const [[countRow], rawStatusCounts, rawItems] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.schools)
        .where(whereClause),
      db
        .select({
          status: schema.schools.contentState,
          count: sql<number>`count(*)::int`,
        })
        .from(schema.schools)
        .where(baseScopeCond)
        .groupBy(schema.schools.contentState)
        .orderBy(desc(sql`count(*)`)),
      db
        .select({
          id: schema.schools.id,
          schoolId: schema.schools.id,
          schoolName: schema.schools.name,
          schoolUrl: schema.schools.pageUrl,
          pagecrawlLink: schema.schools.pagecrawlLink,
          status: schema.schools.contentState,
          errorMessage: schema.schools.contentStateReason,
          firstSeen: schema.schools.createdAt,
          lastSeen: sql<Date>`COALESCE(${schema.schools.lastContentSeenAt}, ${schema.schools.updatedAt})`,
          resolvedAt: sql<Date | null>`NULL`,
        })
        .from(schema.schools)
        .where(whereClause)
        .orderBy(desc(schema.schools.updatedAt), desc(schema.schools.id))
        .limit(limit)
        .offset(offset),
    ]);
    total = countRow?.count ?? 0;
    statusCounts = rawStatusCounts;
    items = rawItems;
  }

  return NextResponse.json({
    items,
    total,
    statusCounts,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  });
}
