import "dotenv/config";
import { eq } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import {
  finalizeCheckLedgerOutcome,
  recordPayloadInCheckLedger,
  upsertCheckLedgerBeforeAnalysis,
} from "@/lib/pagecrawl/checkLedger";
import { parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";

function parseArg(name: string): string | undefined {
  const eqFlag = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eqFlag) return eqFlag.slice(`--${name}=`.length);
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return undefined;
}

export async function runHistoryImportForConnection(opts: {
  connectionId?: number;
  apiKey?: string;
  workspaceId?: string;
  limit?: number;
  sinceDate?: Date;
}) {
  const client = new PageCrawlClient({
    apiKey: opts.apiKey,
    workspaceId: opts.workspaceId,
  });
  if (!client.isConfigured) {
    console.warn("[import:history] PAGECRAWL_API_KEY not set; skipping.");
    return { pagesChecked: 0, checksSeen: 0, checksProcessed: 0, skippedExisting: 0, skippedOldOrInitial: 0 };
  }

  const db = getDb();
  const pages = await client.listPages();
  const okPages = opts.limit ? pages.slice(0, opts.limit) : pages;
  const sinceMs = (opts.sinceDate ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)).getTime();

  let checksSeen = 0;
  let checksProcessed = 0;
  let skippedExisting = 0;
  let skippedOldOrInitial = 0;

  for (let i = 0; i < okPages.length; i++) {
    const page = okPages[i];
    if (i > 0 && i % 25 === 0) {
      console.log(
        `[import:history] Progress: ${i}/${okPages.length} pages (processed=${checksProcessed}, skippedExisting=${skippedExisting})`
      );
    }

    let history: Awaited<ReturnType<typeof client.getPageHistory>> = [];
    try {
      history = await client.getPageHistory(page.id, 10);
    } catch (err) {
      console.warn(`[import:history] Skipping page ${page.id} (${page.name}): ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    for (const chk of history) {
      if (!chk.id) continue;
      checksSeen++;

      if (chk.status === "initial") {
        skippedOldOrInitial++;
        continue;
      }

      const chkMs = chk.changed_at ? Date.parse(chk.changed_at) : NaN;
      if (!Number.isNaN(chkMs) && chkMs < sinceMs) {
        skippedOldOrInitial++;
        continue;
      }

      const dedupeKey = opts.connectionId
        ? `conn:${opts.connectionId}:pc:${page.id}:${chk.id}`
        : `pc:${page.id}:${chk.id}`;

      const [existing] = await db
        .select({ id: schema.webhookEvents.id })
        .from(schema.webhookEvents)
        .where(eq(schema.webhookEvents.dedupeKey, dedupeKey))
        .limit(1);

      if (existing) {
        skippedExisting++;
        continue;
      }

      const md = await client.getCheckDiffMarkdown(page.id, chk.id).catch(() => "");
      const parsedMd = parseMarkdownDiffLines(md);
      if (
        parsedMd.added_lines.length === 0 &&
        parsedMd.removed_lines.length === 0 &&
        parsedMd.edited_lines.length === 0
      ) {
        await upsertCheckLedgerBeforeAnalysis({
          connectionId: opts.connectionId ?? 1,
          pageId: page.id,
          checkId: chk.id,
          sourcePath: "history",
          hasDiff: false,
          diffSize: 0,
          contentsSize: 0,
          rawPagecrawlStatus: String(chk.status || ""),
        });
        await finalizeCheckLedgerOutcome({
          connectionId: opts.connectionId ?? 1,
          pageId: page.id,
          checkId: chk.id,
          outcome: "no_content_change",
          outcomeDetail: "empty_diff_in_history",
        });
        continue;
      }

      const syntheticPayload = {
        id: chk.id,
        title: page.name,
        changed_at: chk.changed_at,
        status: chk.status || "ok",
        event_type: "change_detected",
        markdown_difference: md,
        ai_summary: chk.ai_summary ?? "",
        ai_priority_score: chk.ai_priority_score ?? null,
        page: {
          id: page.id,
          name: page.name,
          url: page.url,
          link: page.link,
          tags: page.labels,
        },
      };

      const [inserted] = await db
        .insert(schema.webhookEvents)
        .values({
          ...(opts.connectionId ? { connectionId: opts.connectionId } : {}),
          headers: { "x-history-backfill": "true" },
          rawBody: JSON.stringify(syntheticPayload),
          parsedBody: syntheticPayload,
          dedupeKey,
          processStatus: "pending",
        })
        .onConflictDoNothing({ target: schema.webhookEvents.dedupeKey })
        .returning({ id: schema.webhookEvents.id });

      if (inserted) {
        await recordPayloadInCheckLedger({
          connectionId: opts.connectionId ?? 1,
          parsedBody: syntheticPayload,
          sourcePath: "history",
          webhookEventId: inserted.id,
        });
        await processWebhookEvent(inserted.id);
        checksProcessed++;
      }
    }
  }

  return { pagesChecked: okPages.length, checksSeen, checksProcessed, skippedExisting, skippedOldOrInitial };
}

if (require.main === module) {
  const limitRaw = parseArg("limit");
  const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : undefined;
  const sinceRaw = parseArg("since");
  const sinceDate = sinceRaw ? new Date(sinceRaw) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  (async () => {
    const db = getDb();
    const conns = await db
      .select()
      .from(schema.pagecrawlConnections)
      .where(eq(schema.pagecrawlConnections.isActive, true));

    if (conns.length === 0) {
      const res = await runHistoryImportForConnection({ limit, sinceDate });
      console.log("[import:history] Summary:", res);
    } else {
      for (const conn of conns) {
        const apiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : "";
        const res = await runHistoryImportForConnection({
          connectionId: conn.id,
          apiKey,
          workspaceId: conn.workspaceId || undefined,
          limit,
          sinceDate,
        });
        console.log(`[import:history] Connection #${conn.id} (${conn.name}):`, res);
      }
    }
    await getPool().end();
  })().catch((err) => {
    console.error("[import:history] Failed:", err);
    process.exit(1);
  });
}
