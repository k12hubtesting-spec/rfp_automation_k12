import { asc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { decryptSecret, encryptSecret, generateWebhookToken } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { resolveAssigneeNameForUser } from "@/lib/sheets/resolveAssignee";
import { importPagesForConnection } from "@/scripts/import-pages";
import {
  normalizeWebsiteUrl,
  resolveMappedAssigneeForWorkspaceName,
} from "./urlScope";

export interface WorkspaceSyncItemResult {
  workspaceId: string;
  workspaceName: string;
  connectionId: number;
  mappedAssigneeName: string;
  ownerUserId: number;
  ownerEmail: string;
  pagesReturned: number;
  newlyAdded: number;
  updated: number;
}

export interface WorkspaceSyncSummary {
  ok: boolean;
  workspacesFound: number;
  synced: WorkspaceSyncItemResult[];
  skippedWorkspaces: Array<{ id: string; name: string; reason: string }>;
  reconciledLegacyCount: number;
}

/**
 * Fetches all PageCrawl workspaces using the configured API key (or default DB connection key),
 * maps the 6 RFP workspaces (`akshay->vansh`, `daksh->daksh`, `manan->priyansh`,
 * `mehil->vansh`, `pratham->daksh`, `priyansh->priyansh`) to their respective active portal users,
 * creates or updates their `pagecrawl_connections` records (reusing Connection #1 when matching
 * `workspace_id` without altering existing RFPs), imports all school pages, and populates `user_schools`.
 */
export async function syncPageCrawlWorkspaces(options?: {
  injectedListWorkspaces?: () => Promise<Array<{ id: string; name: string }>>;
  injectedClientFactory?: (workspaceId: string) => PageCrawlClient;
  importPages?: boolean;
}): Promise<WorkspaceSyncSummary> {
  const db = getDb();
  const importPages = options?.importPages ?? true;

  const [conns, usersList, assigneesList] = await Promise.all([
    db.select().from(schema.pagecrawlConnections).orderBy(asc(schema.pagecrawlConnections.id)),
    db.select().from(schema.users).orderBy(asc(schema.users.id)),
    db.select().from(schema.assignmentAssignees).orderBy(asc(schema.assignmentAssignees.sortOrder)),
  ]);

  let apiKey = (process.env.PAGECRAWL_API_KEY ?? "").trim();
  let defaultWebhookSecretEnc = "";
  for (const c of conns) {
    if (!apiKey && c.apiKeyEnc) {
      try {
        apiKey = decryptSecret(c.apiKeyEnc);
      } catch {
        // ignore decrypt error
      }
    }
    if (!defaultWebhookSecretEnc && c.webhookSecretEnc) {
      defaultWebhookSecretEnc = c.webhookSecretEnc;
    }
  }
  if (!defaultWebhookSecretEnc && process.env.PAGECRAWL_WEBHOOK_SECRET?.trim()) {
    defaultWebhookSecretEnc = encryptSecret(process.env.PAGECRAWL_WEBHOOK_SECRET.trim());
  }

  const rootClient = new PageCrawlClient({ apiKey: apiKey || undefined });
  if (!options?.injectedListWorkspaces && !rootClient.isConfigured) {
    throw new Error("PAGECRAWL_API_KEY is not configured");
  }

  const rawWorkspaces = options?.injectedListWorkspaces
    ? await options.injectedListWorkspaces()
    : await rootClient.listWorkspaces();

  // Resolve active portal user for each assignee name ("vansh", "daksh", "priyansh")
  const userByAssigneeLower = new Map<string, typeof usersList[number]>();
  for (const u of usersList) {
    if (!u.isActive) continue;
    const assigneeName = resolveAssigneeNameForUser(assigneesList, {
      userId: u.id,
      email: u.email,
      firstName: u.firstName,
    });
    if (assigneeName) {
      userByAssigneeLower.set(assigneeName.toLowerCase(), u);
    }
  }

  // Batch backfill of normalized_url on existing schools missing it
  try {
    const missingNorm = await db
      .select({ id: schema.schools.id, pageUrl: schema.schools.pageUrl })
      .from(schema.schools)
      .where(sql`${schema.schools.normalizedUrl} = '' AND ${schema.schools.pageUrl} <> ''`);
    const pairs = missingNorm
      .map((s) => ({ id: s.id, norm: normalizeWebsiteUrl(s.pageUrl) }))
      .filter((p) => p.norm);
    const BATCH = 400;
    for (let i = 0; i < pairs.length; i += BATCH) {
      const chunk = pairs.slice(i, i + BATCH);
      const valuesSql = sql.join(
        chunk.map((p) => sql`(${p.id}::int, ${p.norm}::text)`),
        sql`, `
      );
      await db.execute(sql`
        UPDATE schools AS s
        SET normalized_url = v.norm
        FROM (VALUES ${valuesSql}) AS v(id, norm)
        WHERE s.id = v.id
      `);
    }
  } catch {
    // non-fatal
  }

  const synced: WorkspaceSyncItemResult[] = [];
  const skippedWorkspaces: Array<{ id: string; name: string; reason: string }> = [];
  const syncedPageIdsByConn = new Map<number, Set<string>>();

  for (const ws of rawWorkspaces) {
    const wsId = String(ws.id ?? "").trim();
    const wsName = String(ws.name ?? "").trim();
    if (!wsId) continue;

    const mappedAssignee = resolveMappedAssigneeForWorkspaceName(wsName);
    if (!mappedAssignee) {
      skippedWorkspaces.push({
        id: wsId,
        name: wsName,
        reason: "No workspace-to-user mapping configured",
      });
      continue;
    }

    const ownerUser = userByAssigneeLower.get(mappedAssignee.toLowerCase());
    if (!ownerUser) {
      skippedWorkspaces.push({
        id: wsId,
        name: wsName,
        reason: `No active user found mapped to assignee "${mappedAssignee}"`,
      });
      continue;
    }

    let conn = conns.find((c) => c.workspaceId.trim() === wsId);
    const encApiKey = apiKey ? encryptSecret(apiKey) : "";

    if (conn) {
      const [updatedConn] = await db
        .update(schema.pagecrawlConnections)
        .set({
          name: wsName,
          ownerUserId: ownerUser.id,
          apiKeyEnc: conn.apiKeyEnc || encApiKey,
          webhookSecretEnc: conn.webhookSecretEnc || defaultWebhookSecretEnc,
          isActive: true,
        })
        .where(eq(schema.pagecrawlConnections.id, conn.id))
        .returning();
      conn = updatedConn ?? conn;
    } else {
      const [createdConn] = await db
        .insert(schema.pagecrawlConnections)
        .values({
          name: wsName,
          ownerUserId: ownerUser.id,
          apiKeyEnc: encApiKey,
          workspaceId: wsId,
          webhookSecretEnc: defaultWebhookSecretEnc,
          webhookToken: generateWebhookToken(),
          isActive: true,
        })
        .returning();
      conn = createdConn;
      conns.push(conn);
    }

    let pagesReturned = 0;
    let newlyAdded = 0;
    let updated = 0;

    if (importPages) {
      const wsClient = options?.injectedClientFactory
        ? options.injectedClientFactory(wsId)
        : new PageCrawlClient({ apiKey: apiKey || undefined, workspaceId: wsId });
      const importRes = await importPagesForConnection(conn, { injectedClient: wsClient });
      pagesReturned = importRes.pagesReturned;
      newlyAdded = importRes.newlyAdded;
      updated = importRes.updated;
      if (importRes.importedSchoolIds) {
        // Reconcile stale user_schools from previous legacy import if Connection #1 previously held
        // pages that aren't in Priyansh's workspace anymore
        const allConnSchools = await db
          .select({ id: schema.schools.id })
          .from(schema.schools)
          .where(eq(schema.schools.connectionId, conn.id));
        const activeSet = new Set(importRes.importedSchoolIds);
        syncedPageIdsByConn.set(conn.id, new Set(importRes.importedSchoolIds.map(String)));
        const staleOnConn = allConnSchools.filter((s) => !activeSet.has(s.id));
        if (staleOnConn.length > 0 && "userSchools" in schema && schema.userSchools) {
          // Only keep active workspace schools linked as workspace_sync for this owner;
          // do NOT touch historical RFPs or delete the legacy school records.
          await db.execute(sql`
            DELETE FROM user_schools
            WHERE user_id = ${ownerUser.id}
              AND access_source = 'workspace_sync'
              AND school_id IN (
                SELECT id FROM schools WHERE connection_id = ${conn.id}
              )
              AND school_id NOT IN (${sql.join(
                importRes.importedSchoolIds.length > 0
                  ? importRes.importedSchoolIds.map((id) => sql`${id}`)
                  : [sql`-1`],
                sql`, `
              )})
          `);
        }
      }
    }

    synced.push({
      workspaceId: wsId,
      workspaceName: wsName,
      connectionId: conn.id,
      mappedAssigneeName: mappedAssignee,
      ownerUserId: ownerUser.id,
      ownerEmail: ownerUser.email,
      pagesReturned,
      newlyAdded,
      updated,
    });
  }

  return {
    ok: true,
    workspacesFound: rawWorkspaces.length,
    synced,
    skippedWorkspaces,
    reconciledLegacyCount: syncedPageIdsByConn.size,
  };
}
