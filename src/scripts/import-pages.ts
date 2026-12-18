import "dotenv/config";
import { and, eq, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import {
  detectUserSchoolsTable,
  normalizeWebsiteUrl,
} from "@/lib/workspace/urlScope";

export interface ImportPagesSummary {
  connectionId: number;
  connectionName: string;
  pagesReturned: number;
  newlyAdded: number;
  updated: number;
  errors: number;
  importedSchoolIds?: number[];
}

export async function importPagesForConnection(
  conn: typeof schema.pagecrawlConnections.$inferSelect,
  options?: { injectedClient?: PageCrawlClient }
): Promise<ImportPagesSummary> {
  const decryptedKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : "";
  const client =
    options?.injectedClient ??
    new PageCrawlClient({
      apiKey: decryptedKey || undefined,
      workspaceId: conn.workspaceId || undefined,
    });

  if (!client.isConfigured) {
    console.warn(`[import:pages] Connection #${conn.id} (${conn.name}) has no API key; skipping.`);
    return {
      connectionId: conn.id,
      connectionName: conn.name,
      pagesReturned: 0,
      newlyAdded: 0,
      updated: 0,
      errors: 0,
      importedSchoolIds: [],
    };
  }

  console.log(`[import:pages] Fetching tracked pages for connection #${conn.id} (${conn.name})...`);
  const pages = await client.listPages();

  const db = getDb();
  let newlyAdded = 0;
  let updated = 0;
  const errorCount = 0;
  const importedSchoolIds: number[] = [];

  // Deduplicate by pagecrawlPageId so batch ON CONFLICT DO UPDATE never hits the same row twice
  const uniqueByPageId = new Map<string, (typeof pages)[number]>();
  for (const p of pages) {
    if (p.id) uniqueByPageId.set(p.id, p);
  }
  const dedupedPages = Array.from(uniqueByPageId.values());

  const BATCH_SIZE = 200;
  for (let i = 0; i < dedupedPages.length; i += BATCH_SIZE) {
    const batch = dedupedPages.slice(i, i + BATCH_SIZE);
    const values = batch.map((p) => ({
      connectionId: conn.id,
      name: p.name,
      pageUrl: p.url,
      normalizedUrl: normalizeWebsiteUrl(p.url),
      pagecrawlPageId: p.id,
      pagecrawlLink: p.link,
      labels: p.labels,
      status: p.status,
      isTest: false,
      updatedAt: new Date(),
    }));

    const rows = await db
      .insert(schema.schools)
      .values(values)
      .onConflictDoUpdate({
        target: [schema.schools.connectionId, schema.schools.pagecrawlPageId],
        set: {
          name: sql`excluded.name`,
          pageUrl: sql`excluded.page_url`,
          normalizedUrl: sql`excluded.normalized_url`,
          pagecrawlLink: sql`excluded.pagecrawl_link`,
          labels: sql`excluded.labels`,
          status: sql`excluded.status`,
          isTest: false,
          updatedAt: new Date(),
        },
      })
      .returning({
        id: schema.schools.id,
        inserted: sql<boolean>`(xmax = 0)`,
      });

    for (const row of rows) {
      importedSchoolIds.push(row.id);
      if (row.inserted) newlyAdded++;
      else updated++;
    }
  }

  // Allocate all imported school links to the connection's owner + global new users
  if (importedSchoolIds.length > 0 && "userSchools" in schema && schema.userSchools) {
    const hasUserSchools = await detectUserSchoolsTable(db);
    if (hasUserSchools) {
      const targetUserLinks: Array<{ userId: number; schoolId: number; accessSource: string }> = [];
      const targetUsers: Array<{ userId: number; accessSource: string }> = [];

      if (conn.ownerUserId && conn.ownerUserId > 0) {
        targetUsers.push({ userId: conn.ownerUserId, accessSource: "workspace_sync" });
      }
      try {
        const globals = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(and(eq(schema.users.autoAssociateAllSchools, true), eq(schema.users.isActive, true)));
        for (const g of globals) {
          if (!targetUsers.some((t) => t.userId === g.id)) {
            targetUsers.push({ userId: g.id, accessSource: "global_default" });
          }
        }
      } catch {
        // pre-0030 safety
      }

      for (const u of targetUsers) {
        for (const sid of importedSchoolIds) {
          targetUserLinks.push({
            userId: u.userId,
            schoolId: sid,
            accessSource: u.accessSource,
          });
        }
      }

      const LINK_BATCH = 500;
      for (let i = 0; i < targetUserLinks.length; i += LINK_BATCH) {
        await db
          .insert(schema.userSchools)
          .values(targetUserLinks.slice(i, i + LINK_BATCH))
          .onConflictDoNothing({
            target: [schema.userSchools.userId, schema.userSchools.schoolId],
          });
      }

      // Reconcile stale workspace_sync entries on this connection so removed/moved pages do not linger in My Schools
      if (conn.ownerUserId && conn.ownerUserId > 0) {
        await db.execute(sql`
          DELETE FROM user_schools
          WHERE user_id = ${conn.ownerUserId}
            AND access_source = 'workspace_sync'
            AND school_id IN (
              SELECT id FROM schools WHERE connection_id = ${conn.id}
            )
            AND school_id NOT IN (${sql.join(
              importedSchoolIds.map((id) => sql`${id}`),
              sql`, `
            )})
        `);
      }
    }
  }

  await db
    .update(schema.pagecrawlConnections)
    .set({ lastImportAt: new Date() })
    .where(eq(schema.pagecrawlConnections.id, conn.id));

  console.log(
    `[import:pages] Connection #${conn.id} (${conn.name}): pages returned=${pages.length}, newly added=${newlyAdded}, updated=${updated}, errors=${errorCount}`
  );

  return {
    connectionId: conn.id,
    connectionName: conn.name,
    pagesReturned: pages.length,
    newlyAdded,
    updated,
    errors: errorCount,
    importedSchoolIds,
  };
}

async function importAllConnections() {
  const db = getDb();
  const conns = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.isActive, true));

  if (conns.length === 0) {
    console.warn("[import:pages] No active pagecrawl_connections found.");
    await getPool().end();
    return;
  }

  for (const conn of conns) {
    await importPagesForConnection(conn);
  }
  await getPool().end();
}

if (require.main === module) {
  importAllConnections().catch((err) => {
    console.error("[import:pages] Failed:", err);
    process.exit(1);
  });
}
