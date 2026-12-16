import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ilike, inArray, or, sql, SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";

const ATTENTION_STATES = ["unreadable", "stale", "no_data"];

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const requestedOwnerId = sp.get("ownerId") ? Number(sp.get("ownerId")) : null;
  const allowedIds = await getAllowedConnectionIds(authCheck.user, requestedOwnerId);
  const scopeCond = connectionScopeCondition(schema.schools.connectionId, allowedIds);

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

  const whereClause = and(...conditions);
  const db = getDb();

  const baseScopeCond = scopeCond
    ? and(
        eq(schema.schools.isTest, false),
        inArray(schema.schools.contentState, ATTENTION_STATES),
        scopeCond
      )
    : and(
        eq(schema.schools.isTest, false),
        inArray(schema.schools.contentState, ATTENTION_STATES)
      );

  const [[countRow], statusCounts, items] = await Promise.all([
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

  return NextResponse.json({
    items,
    total: countRow?.count ?? 0,
    statusCounts,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil((countRow?.count ?? 0) / limit)),
  });
}
