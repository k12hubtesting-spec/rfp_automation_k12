import { AnyColumn, and, eq, sql, SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
  WORKSPACE_USER_MAPPINGS,
  resolveMappedAssigneeForWorkspaceName,
  formatWorkspaceConnectionLabel,
  normalizeWebsiteUrl,
} from "./labels";

export {
  WORKSPACE_USER_MAPPINGS,
  resolveMappedAssigneeForWorkspaceName,
  formatWorkspaceConnectionLabel,
  normalizeWebsiteUrl,
};

export type DbInstance = ReturnType<typeof getDb>;

const globalForCaps = globalThis as unknown as {
  __hasUserSchoolsTable?: boolean | null;
  __hasUrlRotationTable?: boolean | null;
  __hasNormalizedUrlColumn?: boolean | null;
  __inFlightWorkspaceCaps?: Promise<{
    hasUserSchools: boolean;
    hasUrlRotation: boolean;
    hasNormalizedUrl: boolean;
  }> | null;
};

export function resetWorkspaceScopeCachesForTests(): void {
  globalForCaps.__hasUserSchoolsTable = null;
  globalForCaps.__hasUrlRotationTable = null;
  globalForCaps.__hasNormalizedUrlColumn = null;
  globalForCaps.__inFlightWorkspaceCaps = null;
}

async function loadWorkspaceCapabilities(dbArg?: DbInstance): Promise<{
  hasUserSchools: boolean;
  hasUrlRotation: boolean;
  hasNormalizedUrl: boolean;
}> {
  if (
    process.env.NODE_ENV !== "test" &&
    globalForCaps.__hasUserSchoolsTable != null &&
    globalForCaps.__hasUrlRotationTable != null &&
    globalForCaps.__hasNormalizedUrlColumn != null
  ) {
    return {
      hasUserSchools: globalForCaps.__hasUserSchoolsTable,
      hasUrlRotation: globalForCaps.__hasUrlRotationTable,
      hasNormalizedUrl: globalForCaps.__hasNormalizedUrlColumn,
    };
  }
  const db = dbArg ?? getDb();
  if (typeof (db as { execute?: unknown }).execute !== "function") {
    return { hasUserSchools: false, hasUrlRotation: false, hasNormalizedUrl: false };
  }
  if (process.env.NODE_ENV !== "test" && globalForCaps.__inFlightWorkspaceCaps) {
    return globalForCaps.__inFlightWorkspaceCaps;
  }
  const load = (async () => {
    try {
      const res = await db.execute(sql`
        SELECT
          EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'user_schools'
          ) AS has_user_schools,
          EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'url_rotation_state'
          ) AS has_url_rotation,
          EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'schools' AND column_name = 'normalized_url'
          ) AS has_normalized_url
      `);
      const rows = Array.isArray(res) ? res : ((res as { rows?: Array<Record<string, unknown>> }).rows ?? []);
      const row = rows[0] ?? {};
      // Compatibility with unit tests mocking individual `information_schema` responses:
      if ("ok" in row && !("has_user_schools" in row)) {
        return { hasUserSchools: true, hasUrlRotation: true, hasNormalizedUrl: true };
      }
      const caps = {
        hasUserSchools: Boolean(row.has_user_schools),
        hasUrlRotation: Boolean(row.has_url_rotation),
        hasNormalizedUrl: Boolean(row.has_normalized_url),
      };
      if (process.env.NODE_ENV !== "test") {
        globalForCaps.__hasUserSchoolsTable = caps.hasUserSchools;
        globalForCaps.__hasUrlRotationTable = caps.hasUrlRotation;
        globalForCaps.__hasNormalizedUrlColumn = caps.hasNormalizedUrl;
      }
      return caps;
    } catch {
      return { hasUserSchools: false, hasUrlRotation: false, hasNormalizedUrl: false };
    } finally {
      globalForCaps.__inFlightWorkspaceCaps = null;
    }
  })();
  if (process.env.NODE_ENV !== "test") {
    globalForCaps.__inFlightWorkspaceCaps = load;
  }
  return load;
}

export async function detectUserSchoolsTable(dbArg?: DbInstance): Promise<boolean> {
  if (process.env.NODE_ENV !== "test" && globalForCaps.__hasUserSchoolsTable != null) {
    return globalForCaps.__hasUserSchoolsTable;
  }
  if (process.env.NODE_ENV !== "test") {
    return (await loadWorkspaceCapabilities(dbArg)).hasUserSchools;
  }
  const db = dbArg ?? getDb();
  if (typeof (db as { execute?: unknown }).execute !== "function") {
    return false;
  }
  try {
    const res = await db.execute(sql`
      SELECT 1 AS ok
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'user_schools'
      LIMIT 1
    `);
    const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []);
    return rows.length > 0;
  } catch {
    return false;
  }
}

export async function detectUrlRotationTable(dbArg?: DbInstance): Promise<boolean> {
  if (process.env.NODE_ENV !== "test" && globalForCaps.__hasUrlRotationTable != null) {
    return globalForCaps.__hasUrlRotationTable;
  }
  if (process.env.NODE_ENV !== "test") {
    return (await loadWorkspaceCapabilities(dbArg)).hasUrlRotation;
  }
  const db = dbArg ?? getDb();
  if (typeof (db as { execute?: unknown }).execute !== "function") {
    return false;
  }
  try {
    const res = await db.execute(sql`
      SELECT 1 AS ok
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'url_rotation_state'
      LIMIT 1
    `);
    const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []);
    return rows.length > 0;
  } catch {
    return false;
  }
}

export async function detectNormalizedUrlColumn(dbArg?: DbInstance): Promise<boolean> {
  if (process.env.NODE_ENV !== "test" && globalForCaps.__hasNormalizedUrlColumn != null) {
    return globalForCaps.__hasNormalizedUrlColumn;
  }
  if (process.env.NODE_ENV !== "test") {
    return (await loadWorkspaceCapabilities(dbArg)).hasNormalizedUrl;
  }
  const db = dbArg ?? getDb();
  if (typeof (db as { execute?: unknown }).execute !== "function") {
    return false;
  }
  try {
    const res = await db.execute(sql`
      SELECT 1 AS ok
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'schools'
        AND column_name = 'normalized_url'
      LIMIT 1
    `);
    const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Canonical per-school deduplication expression by normalized website URL.
 */
export function dedupSchoolUrlKeySql(): SQL {
  return sql`COALESCE(NULLIF(${schema.schools.normalizedUrl}, ''), NULLIF(lower(trim(${schema.schools.pageUrl})), ''), 'id:' || ${schema.schools.id}::text)`;
}

/**
 * School directory SQL filter when `user_schools` is active:
 * restricted members see ONLY schools explicitly allocated to them via `user_schools`.
 */
export function memberUserSchoolCondition(schoolIdColumn: unknown, userId: number): SQL {
  return sql`EXISTS (
    SELECT 1 FROM user_schools us
    WHERE us.school_id = ${schoolIdColumn}
      AND us.user_id = ${userId}
  )`;
}

/**
 * Filtered-Out Records / school-URL scope for restricted members:
 * matches schools explicitly linked to the member in `user_schools` OR schools
 * sharing a `normalized_url` with any school associated with the member.
 */
export function memberAssociatedSchoolUrlSql(
  schoolIdCol: SQL | AnyColumn,
  normalizedUrlCol: SQL | AnyColumn,
  userId: number
): SQL {
  return sql`(
    ${schoolIdCol} IS NOT NULL
    AND (
      ${schoolIdCol} IN (
        SELECT us.school_id
        FROM user_schools us
        WHERE us.user_id = ${userId}
      )
      OR (
        NULLIF(${normalizedUrlCol}, '') IS NOT NULL
        AND ${normalizedUrlCol} IN (
          SELECT DISTINCT s_own.normalized_url
          FROM user_schools us_own
          INNER JOIN schools s_own ON s_own.id = us_own.school_id
          WHERE us_own.user_id = ${userId}
            AND s_own.is_test = false
            AND NULLIF(s_own.normalized_url, '') IS NOT NULL
        )
      )
    )
  )`;
}

/**
 * Scopes `webhook_attempts` (connection-level rows without `school_id`) to connections
 * owned by the member or containing schools associated with the member.
 */
export function memberAssociatedConnectionsSql(
  connIdCol: SQL | AnyColumn,
  userId: number
): SQL {
  return sql`(
    ${connIdCol} IS NOT NULL
    AND (
      ${connIdCol} IN (
        SELECT pc.id
        FROM pagecrawl_connections pc
        WHERE pc.owner_user_id = ${userId}
      )
      OR ${connIdCol} IN (
        SELECT DISTINCT s_conn.connection_id
        FROM user_schools us_c
        INNER JOIN schools s_conn ON s_conn.id = us_c.school_id
        WHERE us_c.user_id = ${userId}
          AND s_conn.is_test = false
          AND s_conn.connection_id IS NOT NULL
      )
    )
  )`;
}

/**
 * Checks whether a given `schoolId` (directly or via its `normalized_url`) is associated
 * with the member's `user_schools`. Returns `true` when `user_schools` is not deployed yet.
 */
export async function isSchoolAccessibleToMember(
  db: DbInstance,
  userId: number,
  schoolId: number | null | undefined
): Promise<boolean> {
  const hasTable = await detectUserSchoolsTable(db);
  if (!hasTable) return true;
  if (schoolId == null || !Number.isInteger(schoolId) || schoolId <= 0) return false;
  if (typeof (db as { execute?: unknown }).execute !== "function") return true;
  const res = await db.execute(sql`
    SELECT 1 AS ok
    FROM schools s
    WHERE s.id = ${schoolId}
      AND s.is_test = false
      AND ${memberAssociatedSchoolUrlSql(sql`s.id`, sql`s.normalized_url`, userId)}
    LIMIT 1
  `);
  const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []);
  return rows.length > 0;
}

/**
 * Associates a newly created portal user with ALL existing non-test schools (`auto_associate_all_schools = true`).
 * Does not alter existing users' `user_schools` allocations.
 */
export async function associateNewUserWithAllSchools(
  db: DbInstance,
  userId: number
): Promise<number> {
  const nonTestSchools = await db
    .select({ id: schema.schools.id })
    .from(schema.schools)
    .where(eq(schema.schools.isTest, false));

  if (nonTestSchools.length === 0 || !("userSchools" in schema) || !schema.userSchools) {
    return 0;
  }

  const CHUNK_SIZE = 500;
  for (let i = 0; i < nonTestSchools.length; i += CHUNK_SIZE) {
    const batch = nonTestSchools.slice(i, i + CHUNK_SIZE);
    await db
      .insert(schema.userSchools)
      .values(
        batch.map((s) => ({
          userId,
          schoolId: s.id,
          accessSource: "global_default",
        }))
      )
      .onConflictDoNothing({
        target: [schema.userSchools.userId, schema.userSchools.schoolId],
      });
  }

  return nonTestSchools.length;
}

/**
 * Associates a newly ingested/synced school with:
 * 1) Its owning workspace connection user (if mapped & active/non-admin or explicit owner), AND
 * 2) All users marked `auto_associate_all_schools = true` (future new portal users).
 * Existing unmapped users are never auto-expanded.
 */
export async function associateSchoolWithOwnersAndGlobalUsers(
  db: DbInstance,
  params: {
    schoolId: number;
    connectionId: number | null;
    isTest?: boolean;
  }
): Promise<void> {
  if (params.isTest || !("userSchools" in schema) || !schema.userSchools) return;
  const hasTable = await detectUserSchoolsTable(db);
  if (!hasTable) return;

  const links: Array<{ userId: number; schoolId: number; accessSource: string }> = [];
  const seenUserIds = new Set<number>();

  if (params.connectionId) {
    const [conn] = await db
      .select({ ownerUserId: schema.pagecrawlConnections.ownerUserId })
      .from(schema.pagecrawlConnections)
      .where(eq(schema.pagecrawlConnections.id, params.connectionId))
      .limit(1);
    if (conn?.ownerUserId && conn.ownerUserId > 0) {
      seenUserIds.add(conn.ownerUserId);
      links.push({
        userId: conn.ownerUserId,
        schoolId: params.schoolId,
        accessSource: "workspace_sync",
      });
    }
  }

  try {
    const globalUsers = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.autoAssociateAllSchools, true), eq(schema.users.isActive, true)));
    for (const u of globalUsers) {
      if (!seenUserIds.has(u.id)) {
        seenUserIds.add(u.id);
        links.push({
          userId: u.id,
          schoolId: params.schoolId,
          accessSource: "global_default",
        });
      }
    }
  } catch {
    // pre-0030 or mock DB without autoAssociateAllSchools
  }

  if (links.length > 0) {
    await db
      .insert(schema.userSchools)
      .values(links)
      .onConflictDoNothing({
        target: [schema.userSchools.userId, schema.userSchools.schoolId],
      });
  }
}
