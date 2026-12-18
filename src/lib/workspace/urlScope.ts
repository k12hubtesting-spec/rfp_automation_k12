import { and, eq, sql, SQL } from "drizzle-orm";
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

let cachedHasUserSchoolsTable: boolean | null = null;
let cachedHasUrlRotationTable: boolean | null = null;
let cachedHasNormalizedUrlColumn: boolean | null = null;

export function resetWorkspaceScopeCachesForTests(): void {
  cachedHasUserSchoolsTable = null;
  cachedHasUrlRotationTable = null;
  cachedHasNormalizedUrlColumn = null;
}

export async function detectUserSchoolsTable(dbArg?: DbInstance): Promise<boolean> {
  if (process.env.NODE_ENV !== "test" && cachedHasUserSchoolsTable !== null) {
    return cachedHasUserSchoolsTable;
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
    const exists = rows.length > 0;
    if (process.env.NODE_ENV !== "test") {
      cachedHasUserSchoolsTable = exists;
    }
    return exists;
  } catch {
    return false;
  }
}

export async function detectUrlRotationTable(dbArg?: DbInstance): Promise<boolean> {
  if (process.env.NODE_ENV !== "test" && cachedHasUrlRotationTable !== null) {
    return cachedHasUrlRotationTable;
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
    const exists = rows.length > 0;
    if (process.env.NODE_ENV !== "test") {
      cachedHasUrlRotationTable = exists;
    }
    return exists;
  } catch {
    return false;
  }
}

export async function detectNormalizedUrlColumn(dbArg?: DbInstance): Promise<boolean> {
  if (process.env.NODE_ENV !== "test" && cachedHasNormalizedUrlColumn !== null) {
    return cachedHasNormalizedUrlColumn;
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
    const exists = rows.length > 0;
    if (process.env.NODE_ENV !== "test") {
      cachedHasNormalizedUrlColumn = exists;
    }
    return exists;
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
