import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq, ilike, or, sql, SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
  connectionScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const requestedOwnerId = sp.get("ownerId") ? Number(sp.get("ownerId")) : null;
  const allowedIds = await getAllowedConnectionIds(authCheck.user, requestedOwnerId);
  const scopeCond = connectionScopeCondition(schema.schools.connectionId, allowedIds);

  const q = sp.get("q")?.trim();
  const contentState = (sp.get("contentState") || sp.get("status") || "").trim();
  const page = Math.max(1, Number(sp.get("page") || "1"));
  const limit = Math.min(100, Math.max(1, Number(sp.get("limit") || "25")));
  const offset = (page - 1) * limit;

  const conditions: SQL[] = [eq(schema.schools.isTest, false)];
  if (scopeCond) conditions.push(scopeCond);
  if (q) {
    const cond = or(
      ilike(schema.schools.name, `%${q}%`),
      ilike(schema.schools.pageUrl, `%${q}%`)
    );
    if (cond) conditions.push(cond);
  }
  if (contentState) {
    conditions.push(eq(schema.schools.contentState, contentState));
  }

  const whereClause = and(...conditions);
  const db = getDb();

  const [[countRow], items] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.schools)
      .where(whereClause),
    db
      .select({
        id: schema.schools.id,
        name: schema.schools.name,
        pageUrl: schema.schools.pageUrl,
        pagecrawlPageId: schema.schools.pagecrawlPageId,
        pagecrawlLink: schema.schools.pagecrawlLink,
        labels: schema.schools.labels,
        contentState: schema.schools.contentState,
        contentStateReason: schema.schools.contentStateReason,
        lastContentSeenAt: schema.schools.lastContentSeenAt,
        changeCount: sql<number>`(SELECT count(*)::int FROM rfp_changes WHERE rfp_changes.school_id = schools.id AND (rfp_changes.change_type = 'new_rfp' OR rfp_changes.needs_review = true))`,
        rfpCount: sql<number>`(SELECT count(*)::int FROM rfps WHERE rfps.school_id = schools.id)`,
        latestChangeAt: sql<string | null>`(SELECT max(detected_at) FROM rfp_changes WHERE rfp_changes.school_id = schools.id AND (rfp_changes.change_type = 'new_rfp' OR rfp_changes.needs_review = true))`,
      })
      .from(schema.schools)
      .where(whereClause)
      .orderBy(asc(schema.schools.name))
      .limit(limit)
      .offset(offset),
  ]);

  return NextResponse.json({
    items,
    total: countRow?.count ?? 0,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil((countRow?.count ?? 0) / limit)),
  });
}
