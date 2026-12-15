import "dotenv/config";
import { eq, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";

export interface ImportPagesSummary {
  connectionId: number;
  connectionName: string;
  pagesReturned: number;
  newlyAdded: number;
  updated: number;
  errors: number;
}

export async function importPagesForConnection(
  conn: typeof schema.pagecrawlConnections.$inferSelect
): Promise<ImportPagesSummary> {
  const apiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : "";
  const client = new PageCrawlClient({
    apiKey,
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
    };
  }

  console.log(`[import:pages] Fetching tracked pages for connection #${conn.id} (${conn.name})...`);
  const pages = await client.listPages();

  const db = getDb();
  let newlyAdded = 0;
  let updated = 0;
  let errorCount = 0;

  const BATCH_SIZE = 200;
  for (let i = 0; i < pages.length; i += BATCH_SIZE) {
    const batch = pages.slice(i, i + BATCH_SIZE);
    for (const p of batch) {
      if (!p.id) continue;
      const [row] = await db
        .insert(schema.schools)
        .values({
          connectionId: conn.id,
          name: p.name,
          pageUrl: p.url,
          pagecrawlPageId: p.id,
          pagecrawlLink: p.link,
          labels: p.labels,
          status: p.status,
          isTest: false,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [schema.schools.connectionId, schema.schools.pagecrawlPageId],
          set: {
            name: p.name,
            pageUrl: p.url,
            pagecrawlLink: p.link,
            labels: p.labels,
            status: p.status,
            isTest: false,
            updatedAt: new Date(),
          },
        })
        .returning({
          id: schema.schools.id,
          inserted: sql<boolean>`(xmax = 0)`,
        });

      if (row.inserted) newlyAdded++;
      else updated++;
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
