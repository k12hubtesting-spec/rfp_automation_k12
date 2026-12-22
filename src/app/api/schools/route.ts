import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq, ilike, inArray, or, sql, SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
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
  normalizeWebsiteUrl,
} from "@/lib/workspace/urlScope";

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const requestedOwnerId = sp.get("ownerId") ? Number(sp.get("ownerId")) : null;
  const db = getDb();
  const isMemberRestricted = authCheck.effectiveRole === "member" || authCheck.user.role === "member";
  const [hasUserSchools, hasNormalizedUrl, memberScope, rawAllowedIds] = await Promise.all([
    isMemberRestricted ? detectUserSchoolsTable(db) : Promise.resolve(false),
    typeof (db as { execute?: unknown }).execute === "function"
      ? detectNormalizedUrlColumn(db)
      : Promise.resolve(false),
    isMemberRestricted
      ? lookupUserAssigneeName(authCheck.user)
      : Promise.resolve({ assigneeName: null, hasAssigneesConfigured: false }),
    getAllowedConnectionIds(authCheck.user, requestedOwnerId, authCheck.policy),
  ]);

  const allowedIds = isMemberRestricted && hasUserSchools ? null : rawAllowedIds;
  const scopeCond =
    isMemberRestricted && hasUserSchools
      ? memberUserSchoolCondition(schema.schools.id, authCheck.user.userId)
      : connectionScopeCondition(schema.schools.connectionId, allowedIds);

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

  const whereClause = and(...conditions)!;

  type RawSchoolRow = {
    id: number;
    name: string;
    pageUrl: string;
    normalizedUrl?: string;
    pagecrawlPageId: string;
    pagecrawlLink: string | null;
    labels: string[];
    contentState: string;
    contentStateReason: string;
    lastContentSeenAt: Date | null;
    siblingIds?: number[];
  };

  let totalUniqueCount = 0;
  let rawItems: RawSchoolRow[] = [];

  if (hasNormalizedUrl) {
    const urlKeyExpr = dedupSchoolUrlKeySql();
    const itemsRes = await db.execute(sql`
      WITH scoped_schools AS (
        SELECT
          schools.id,
          schools.name,
          schools.page_url,
          schools.normalized_url,
          schools.pagecrawl_page_id,
          schools.pagecrawl_link,
          schools.labels,
          schools.content_state,
          schools.content_state_reason,
          schools.last_content_seen_at,
          (${urlKeyExpr}) AS url_key
        FROM schools
        WHERE ${whereClause}
      ),
      dedup AS (
        SELECT DISTINCT ON (ss.url_key)
          ss.id,
          ss.name,
          ss.page_url,
          ss.normalized_url,
          ss.pagecrawl_page_id,
          ss.pagecrawl_link,
          ss.labels,
          ss.content_state,
          ss.content_state_reason,
          ss.last_content_seen_at,
          ss.url_key
        FROM scoped_schools ss
        ORDER BY ss.url_key, ss.last_content_seen_at DESC NULLS LAST, ss.id ASC
      )
      SELECT
        dedup.id,
        dedup.name,
        dedup.page_url AS "pageUrl",
        dedup.normalized_url AS "normalizedUrl",
        dedup.pagecrawl_page_id AS "pagecrawlPageId",
        dedup.pagecrawl_link AS "pagecrawlLink",
        dedup.labels,
        dedup.content_state AS "contentState",
        dedup.content_state_reason AS "contentStateReason",
        dedup.last_content_seen_at AS "lastContentSeenAt",
        COALESCE(
          (
            SELECT ARRAY_AGG(ss2.id)
            FROM scoped_schools ss2
            WHERE ss2.url_key = dedup.url_key
          ),
          ARRAY[dedup.id]::int[]
        ) AS "siblingIds",
        COUNT(*) OVER()::int AS "totalCount"
      FROM dedup
      ORDER BY dedup.name ASC, dedup.id ASC
      LIMIT ${limit}
      OFFSET ${offset}
    `);
    const itemRows = Array.isArray(itemsRes)
      ? itemsRes
      : ((itemsRes as { rows?: Array<Record<string, unknown>> }).rows ?? []);
    if (itemRows.length > 0) {
      totalUniqueCount = Number(itemRows[0]?.totalCount ?? itemRows.length);
    } else if (offset > 0) {
      const countRes = await db.execute(sql`
        SELECT COUNT(DISTINCT ${urlKeyExpr})::int AS count
        FROM schools
        WHERE ${whereClause}
      `);
      const countRows = Array.isArray(countRes)
        ? countRes
        : ((countRes as { rows?: Array<Record<string, unknown>> }).rows ?? []);
      totalUniqueCount = Number(countRows[0]?.count ?? 0);
    }
    rawItems = itemRows.map(({ totalCount: _tc, ...rest }) => rest) as unknown as RawSchoolRow[];
  } else {
    const [[countRow], fetchedItems] = await Promise.all([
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
    const seenFallbackKeys = new Set<string>();
    rawItems = fetchedItems.filter((item) => {
      const k = normalizeWebsiteUrl(item.pageUrl) || `id:${item.id}`;
      if (seenFallbackKeys.has(k)) return false;
      seenFallbackKeys.add(k);
      return true;
    });
    totalUniqueCount = countRow?.count ?? rawItems.length;
  }

  // Resolve all sibling school IDs sharing normalized_url within authorized scope so counts aggregate cleanly
  const repKeyByRowId = new Map<number, string>();
  const keyToRepId = new Map<string, number>();
  for (const r of rawItems) {
    const k = (r.normalizedUrl && r.normalizedUrl.trim()) || normalizeWebsiteUrl(r.pageUrl) || `id:${r.id}`;
    repKeyByRowId.set(r.id, k);
    keyToRepId.set(k, r.id);
  }

  let siblingSchoolIds = rawItems.map((s) => s.id);
  const siblingToRepId = new Map<number, number>(rawItems.map((s) => [s.id, s.id]));
  const hasInlineSiblingIds = rawItems.some((r) => Array.isArray(r.siblingIds) && r.siblingIds.length > 0);
  if (hasInlineSiblingIds) {
    for (const r of rawItems) {
      for (const sidRaw of r.siblingIds ?? []) {
        const sid = Number(sidRaw);
        if (Number.isInteger(sid) && sid > 0) {
          siblingToRepId.set(sid, r.id);
          if (!siblingSchoolIds.includes(sid)) siblingSchoolIds.push(sid);
        }
      }
      delete r.siblingIds;
    }
  } else if (hasNormalizedUrl && rawItems.length > 0) {
    try {
      const normUrls = Array.from(
        new Set(rawItems.map((r) => r.normalizedUrl?.trim() ?? "").filter(Boolean))
      );
      if (normUrls.length > 0) {
        const siblingConds: SQL[] = [
          eq(schema.schools.isTest, false),
          inArray(schema.schools.normalizedUrl, normUrls),
        ];
        if (scopeCond) siblingConds.push(scopeCond);
        const siblingRows = await db
          .select({
            id: schema.schools.id,
            normalizedUrl: schema.schools.normalizedUrl,
          })
          .from(schema.schools)
          .where(and(...siblingConds));
        for (const sib of siblingRows) {
          const repId = keyToRepId.get(sib.normalizedUrl);
          if (repId != null) {
            siblingToRepId.set(sib.id, repId);
            if (!siblingSchoolIds.includes(sib.id)) {
              siblingSchoolIds.push(sib.id);
            }
          }
        }
      }
    } catch {
      // Keep direct schoolIds on mock DBs
    }
  }

  const schoolIds = siblingSchoolIds;
  const changeStatsBySchool = new Map<number, { changeCount: number; latestChangeAt: string | null }>();
  const rfpCountBySchool = new Map<number, number>();
  const assignedToBySchool = new Map<number, Set<string>>();

  const addAssignedName = (schoolId: number | null | undefined, rawName: string | null | undefined) => {
    const clean = (rawName ?? "").trim();
    if (!clean || schoolId == null) return;
    const repId = siblingToRepId.get(schoolId) ?? schoolId;
    const set = assignedToBySchool.get(repId) ?? new Set<string>();
    set.add(clean);
    assignedToBySchool.set(repId, set);
  };

  const hasAggDeps = Boolean(schoolIds.length > 0 && schema.rfpChanges && schema.rfps);
  const hasAssignDeps = Boolean(
    schoolIds.length > 0 &&
      schema.pagecrawlConnections &&
      schema.assignmentAssignees &&
      schema.rfpAssignments
  );

  if (hasAggDeps || hasAssignDeps) {
    try {
      const changeWhereConds: SQL[] = [];
      const rfpWhereConds: SQL[] = [];
      if (hasAggDeps) {
        const memberChangeFilter =
          isMemberRestricted && memberScope.hasAssigneesConfigured
            ? memberScope.assigneeName
              ? sql`EXISTS (
                  SELECT 1 FROM rfp_assignments ra
                  WHERE (ra.rfp_change_id = ${schema.rfpChanges.id}
                    OR (${schema.rfpChanges.rfpRowId} IS NOT NULL AND ra.rfp_row_id = ${schema.rfpChanges.rfpRowId}))
                    AND ra.status NOT IN ('withdrawn', 'reassigned')
                    AND lower(ra.assignee_name) = lower(${memberScope.assigneeName})
                )`
              : sql`1 = 0`
            : undefined;
        const memberRfpFilter =
          isMemberRestricted && memberScope.hasAssigneesConfigured
            ? memberScope.assigneeName
              ? sql`EXISTS (
                  SELECT 1 FROM rfp_assignments ra
                  WHERE ra.rfp_row_id = ${schema.rfps.id}
                    AND ra.status NOT IN ('withdrawn', 'reassigned')
                    AND lower(ra.assignee_name) = lower(${memberScope.assigneeName})
                )`
              : sql`1 = 0`
            : undefined;

        changeWhereConds.push(
          inArray(schema.rfpChanges.schoolId, schoolIds),
          or(eq(schema.rfpChanges.changeType, "new_rfp"), eq(schema.rfpChanges.needsReview, true))!
        );
        if (memberChangeFilter) changeWhereConds.push(memberChangeFilter);

        rfpWhereConds.push(inArray(schema.rfps.schoolId, schoolIds));
        if (memberRfpFilter) rfpWhereConds.push(memberRfpFilter);
      }

      const assignWhereConds: SQL[] = [];
      if (hasAssignDeps) {
        assignWhereConds.push(
          inArray(schema.rfpAssignments.schoolId, schoolIds),
          sql`${schema.rfpAssignments.status} NOT IN ('withdrawn', 'reassigned')`
        );
        if (isMemberRestricted && memberScope.hasAssigneesConfigured) {
          if (memberScope.assigneeName) {
            assignWhereConds.push(sql`lower(${schema.rfpAssignments.assigneeName}) = lower(${memberScope.assigneeName})`);
          } else {
            assignWhereConds.push(sql`1 = 0`);
          }
        }
      }

      const [changeAgg, rfpAgg, ownerRows, activeAssignRows] = await Promise.all([
        hasAggDeps
          ? Promise.resolve(
              db
                .select({
                  schoolId: schema.rfpChanges.schoolId,
                  changeCount: sql<number>`count(*)::int`,
                  latestChangeAt: sql<string | null>`max(${schema.rfpChanges.detectedAt})`,
                })
                .from(schema.rfpChanges)
                .where(and(...changeWhereConds))
                .groupBy(schema.rfpChanges.schoolId)
            ).catch(() => [])
          : Promise.resolve([]),
        hasAggDeps
          ? Promise.resolve(
              db
                .select({
                  schoolId: schema.rfps.schoolId,
                  rfpCount: sql<number>`count(*)::int`,
                })
                .from(schema.rfps)
                .where(and(...rfpWhereConds))
                .groupBy(schema.rfps.schoolId)
            ).catch(() => [])
          : Promise.resolve([]),
        hasAssignDeps
          ? Promise.resolve(
              db
                .select({
                  schoolId: schema.schools.id,
                  assigneeName: schema.assignmentAssignees.name,
                })
                .from(schema.schools)
                .innerJoin(
                  schema.pagecrawlConnections,
                  eq(schema.schools.connectionId, schema.pagecrawlConnections.id)
                )
                .innerJoin(
                  schema.assignmentAssignees,
                  and(
                    eq(schema.assignmentAssignees.userId, schema.pagecrawlConnections.ownerUserId),
                    eq(schema.assignmentAssignees.isActive, true)
                  )
                )
                .where(inArray(schema.schools.id, schoolIds))
            ).catch(() => [])
          : Promise.resolve([]),
        hasAssignDeps
          ? Promise.resolve(
              db
                .select({
                  schoolId: schema.rfpAssignments.schoolId,
                  assigneeName: schema.rfpAssignments.assigneeName,
                })
                .from(schema.rfpAssignments)
                .where(and(...assignWhereConds))
            ).catch(() => [])
          : Promise.resolve([]),
      ]);

      for (const c of changeAgg) {
        if (c.schoolId != null) {
          const repId = siblingToRepId.get(c.schoolId) ?? c.schoolId;
          const prev = changeStatsBySchool.get(repId);
          const nextLatest =
            prev?.latestChangeAt && c.latestChangeAt
              ? prev.latestChangeAt > c.latestChangeAt
                ? prev.latestChangeAt
                : c.latestChangeAt
              : (c.latestChangeAt ?? prev?.latestChangeAt ?? null);
          changeStatsBySchool.set(repId, {
            changeCount: (prev?.changeCount ?? 0) + (c.changeCount ?? 0),
            latestChangeAt: nextLatest,
          });
        }
      }
      for (const r of rfpAgg) {
        if (r.schoolId != null) {
          const repId = siblingToRepId.get(r.schoolId) ?? r.schoolId;
          rfpCountBySchool.set(repId, (rfpCountBySchool.get(repId) ?? 0) + (r.rfpCount ?? 0));
        }
      }
      for (const row of ownerRows) {
        addAssignedName(row.schoolId, row.assigneeName);
      }
      for (const row of activeAssignRows) {
        addAssignedName(row.schoolId, row.assigneeName);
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
      assignedTo: Array.from(assignedToBySchool.get(s.id) ?? []).sort((a, b) => a.localeCompare(b)),
    };
  });

  return NextResponse.json({
    items,
    total: totalUniqueCount,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(totalUniqueCount / limit)),
  });
}
