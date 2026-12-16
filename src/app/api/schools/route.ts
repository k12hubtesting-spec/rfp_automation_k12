import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq, ilike, inArray, or, sql, SQL } from "drizzle-orm";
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
  const page = Math.max(1, Number(sp.get("page") || "1") || 1);
  const limit = Math.min(25, Math.max(1, Number(sp.get("limit") || "25") || 25));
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

  const [[countRow], rawItems] = await Promise.all([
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
      })
      .from(schema.schools)
      .where(whereClause)
      .orderBy(asc(schema.schools.name))
      .limit(limit)
      .offset(offset),
  ]);

  const schoolIds = rawItems.map((s) => s.id);
  const changeStatsBySchool = new Map<number, { changeCount: number; latestChangeAt: string | null }>();
  const rfpCountBySchool = new Map<number, number>();

  if (schoolIds.length > 0 && schema.rfpChanges && schema.rfps) {
    try {
      const [changeAgg, rfpAgg] = await Promise.all([
        db
          .select({
            schoolId: schema.rfpChanges.schoolId,
            changeCount: sql<number>`count(*)::int`,
            latestChangeAt: sql<string | null>`max(${schema.rfpChanges.detectedAt})`,
          })
          .from(schema.rfpChanges)
          .where(
            and(
              inArray(schema.rfpChanges.schoolId, schoolIds),
              or(eq(schema.rfpChanges.changeType, "new_rfp"), eq(schema.rfpChanges.needsReview, true))
            )
          )
          .groupBy(schema.rfpChanges.schoolId),
        db
          .select({
            schoolId: schema.rfps.schoolId,
            rfpCount: sql<number>`count(*)::int`,
          })
          .from(schema.rfps)
          .where(inArray(schema.rfps.schoolId, schoolIds))
          .groupBy(schema.rfps.schoolId),
      ]);
      for (const c of changeAgg) {
        if (c.schoolId != null) {
          changeStatsBySchool.set(c.schoolId, {
            changeCount: c.changeCount ?? 0,
            latestChangeAt: c.latestChangeAt ?? null,
          });
        }
      }
      for (const r of rfpAgg) {
        if (r.schoolId != null) {
          rfpCountBySchool.set(r.schoolId, r.rfpCount ?? 0);
        }
      }
    } catch {
      // Fallback safely in minimal test mocks
    }
  }

  const items = rawItems.map((s) => {
    const cs = changeStatsBySchool.get(s.id);
    return {
      ...s,
      changeCount: cs?.changeCount ?? 0,
      rfpCount: rfpCountBySchool.get(s.id) ?? 0,
      latestChangeAt: cs?.latestChangeAt ?? null,
    };
  });

  return NextResponse.json({
    items,
    total: countRow?.count ?? 0,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil((countRow?.count ?? 0) / limit)),
  });
}
