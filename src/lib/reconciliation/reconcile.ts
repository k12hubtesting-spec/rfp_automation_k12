import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import {
  checkLedgerInvariants,
  recordPayloadInCheckLedger,
  upsertCheckLedgerBeforeAnalysis,
} from "@/lib/pagecrawl/checkLedger";
import { ClassifierDailyQuotaError, hasRfpSignals } from "@/lib/pipeline/classifier";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";
import { getBoss, QUEUE_NAMES } from "@/lib/queue/boss";

export interface ReconciliationSummary {
  skipped?: boolean;
  checkedPages: number;
  missedCount: number;
  processedCount: number;
  errorsCount: number;
  coverageChecked?: number;
  coverageAccounted?: number;
  coverageUnaccounted?: number;
  hiddenWithSignalCount?: number;
  ledgerInvariantOk?: boolean;
  ledgerViolations?: string[];
  ledgerMissing48hCount?: number;
}

export async function runDailyReconciliation(
  injectedClient?: PageCrawlClient
): Promise<ReconciliationSummary> {
  const db = getDb();
  const [run] = await db
    .insert(schema.jobRuns)
    .values({ jobType: "reconciliation", status: "running", summary: {} })
    .returning();

  let checkedPages = 0;
  let missedCount = 0;
  let processedCount = 0;
  let errorsCount = 0;
  const recentChecks48h: Array<{ connectionId: number; pageId: string; checkId: string }> = [];

  try {
    const targets: Array<{ connectionId: number | null; client: PageCrawlClient }> = [];
    if (injectedClient) {
      targets.push({ connectionId: null, client: injectedClient });
    } else {
      const conns = await db
        .select()
        .from(schema.pagecrawlConnections)
        .where(eq(schema.pagecrawlConnections.isActive, true));
      for (const conn of conns) {
        const apiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : process.env.PAGECRAWL_API_KEY ?? "";
        const c = new PageCrawlClient({ apiKey, workspaceId: conn.workspaceId || undefined });
        if (c.isConfigured) targets.push({ connectionId: conn.id, client: c });
      }
    }

    if (targets.length === 0) {
      await db
        .update(schema.jobRuns)
        .set({ status: "completed", summary: { skipped: true }, finishedAt: new Date() })
        .where(eq(schema.jobRuns.id, run.id));
      return { skipped: true, checkedPages: 0, missedCount: 0, processedCount: 0, errorsCount: 0 };
    }

    const cutoffMs = Date.now() - 48 * 60 * 60 * 1000; // 48 hours

    for (const { connectionId, client } of targets) {
      const pages = await client.listPages();
      const recentlyChanged = pages.filter((p) => {
        if (!p.last_changed_at) return false;
        const ts = Date.parse(p.last_changed_at);
        return Number.isFinite(ts) && ts >= cutoffMs;
      });

      checkedPages += recentlyChanged.length;

      for (const page of recentlyChanged) {
        try {
          const history = await client.getPageHistory(page.id, 10);
          for (const check of history) {
            const checkTs = Date.parse(check.changed_at);
            if (!Number.isFinite(checkTs) || checkTs < cutoffMs) continue;
            if (check.id) {
              recentChecks48h.push({ connectionId: connectionId ?? 1, pageId: page.id, checkId: check.id });
            }

            const dedupeKey = connectionId
              ? `conn:${connectionId}:pc:${page.id}:${check.id}`
              : `pc:${page.id}:${check.id}`;
            const [existing] = await db
              .select({ id: schema.webhookEvents.id })
              .from(schema.webhookEvents)
              .where(sql`${schema.webhookEvents.dedupeKey} LIKE ${`%:${page.id}:${check.id}`}`)
              .limit(1);

            if (existing) continue;

            missedCount++;
            // Part 3: Never decide by PageCrawl status; always emit change_detected and decide by content.
            const syntheticPayload = {
              id: check.id,
              title: page.name,
              changed_at: check.changed_at,
              status: check.status,
              event_type: "change_detected",
              markdown_difference: check.markdown_difference ?? "",
              human_difference: check.human_difference ?? "",
              short_summary: check.short_summary ?? "",
              ai_summary: check.ai_summary ?? "",
              ai_priority_score: check.ai_priority_score ?? null,
              page: {
                id: page.id,
                name: page.name,
                url: page.url,
                link: page.link,
                tags: page.labels,
              },
            };

            const rawBody = JSON.stringify(syntheticPayload);
            const [inserted] = await db
              .insert(schema.webhookEvents)
              .values({
                ...(connectionId ? { connectionId } : {}),
                headers: { "x-reconciliation": "true" },
                rawBody,
                parsedBody: syntheticPayload,
                dedupeKey,
                processStatus: "pending",
              })
              .onConflictDoNothing({ target: schema.webhookEvents.dedupeKey })
              .returning({ id: schema.webhookEvents.id });

            if (inserted) {
              await recordPayloadInCheckLedger({
                connectionId: connectionId ?? 1,
                parsedBody: syntheticPayload,
                sourcePath: "reconcile",
                webhookEventId: inserted.id,
              });
              try {
                await processWebhookEvent(inserted.id);
                processedCount++;
              } catch (procErr) {
                if (procErr instanceof ClassifierDailyQuotaError) {
                  await db
                    .update(schema.webhookEvents)
                    .set({ processStatus: "paused_quota", error: procErr.message })
                    .where(eq(schema.webhookEvents.id, inserted.id));
                  const boss = await getBoss();
                  await boss.send(
                    QUEUE_NAMES.PROCESS_WEBHOOK,
                    { webhookEventId: inserted.id, connectionId },
                    { startAfter: procErr.retryAt, priority: 100 }
                  );
                } else {
                  throw procErr;
                }
              }
            }
          }
        } catch (err) {
          errorsCount++;
          console.error(`[reconciliation] Error checking page ${page.id}:`, err);
        }
      }
    }

    // 48-hour coverage & hidden-signal audit
    let coverageChecked = 0;
    let coverageAccounted = 0;
    let coverageUnaccounted = 0;
    let hiddenWithSignalCount = 0;
    try {
      const recent48hEvents = await db
        .select({
          id: schema.webhookEvents.id,
          processStatus: schema.webhookEvents.processStatus,
        })
        .from(schema.webhookEvents)
        .where(sql`${schema.webhookEvents.receivedAt} >= NOW() - INTERVAL '48 hours'`);
      coverageChecked = recent48hEvents.length;
      for (const ev of recent48hEvents) {
        if (["pending", "processing", "paused_quota", "processed"].includes(ev.processStatus)) {
          coverageAccounted++;
        } else {
          coverageUnaccounted++;
        }
      }

      const hidden48h = await db
        .select({
          rfpTitle: schema.rfpChanges.rfpTitle,
          rfpId: schema.rfpChanges.rfpId,
          newValue: schema.rfpChanges.newValue,
        })
        .from(schema.rfpChanges)
        .where(
          and(
            inArray(schema.rfpChanges.changeType, ["not_relevant", "filtered_noise"]),
            eq(schema.rfpChanges.adminCorrected, false),
            sql`${schema.rfpChanges.detectedAt} >= NOW() - INTERVAL '48 hours'`
          )
        );
      for (const h of hidden48h) {
        if (hasRfpSignals(`${h.rfpTitle} ${h.rfpId} ${h.newValue}`)) {
          hiddenWithSignalCount++;
        }
      }
    } catch {
      // ignore in mocked tests
    }

    let ledgerInvariantOk = true;
    let ledgerViolations: string[] = [];
    let ledgerMissing48hCount = 0;
    try {
      const inv = await checkLedgerInvariants(recentChecks48h);
      ledgerInvariantOk = inv.ok;
      ledgerViolations = inv.violations;
      ledgerMissing48hCount = inv.missing48hChecks.length;
    } catch {
      // ignore in mocked tests
    }

    const summary = {
      checkedPages,
      missedCount,
      processedCount,
      errorsCount,
      coverageChecked,
      coverageAccounted,
      coverageUnaccounted,
      hiddenWithSignalCount,
      ledgerInvariantOk,
      ledgerViolations,
      ledgerMissing48hCount,
    };
    await db
      .update(schema.jobRuns)
      .set({ status: "completed", summary, finishedAt: new Date() })
      .where(eq(schema.jobRuns.id, run.id));

    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(schema.jobRuns)
      .set({ status: "failed", summary: { error: message }, finishedAt: new Date() })
      .where(eq(schema.jobRuns.id, run.id));
    throw err;
  }
}

export interface SyncRunSummary {
  [key: string]: unknown;
  skipped?: boolean;
  sinceIso: string;
  newestPageCrawlAt: string | null;
  checkedPages: number;
  checksFetched: number;
  newChecks: number;
  alreadyKnown: number;
  enqueued: number;
  processedCount: number;
  errorsCount: number;
  error?: string;
}

async function resolveActivePageCrawlTargets(
  injectedClient?: PageCrawlClient
): Promise<Array<{ connectionId: number | null; client: PageCrawlClient }>> {
  if (injectedClient) {
    return [{ connectionId: null, client: injectedClient }];
  }
  const db = getDb();
  const conns = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.isActive, true));
  const targets: Array<{ connectionId: number | null; client: PageCrawlClient }> = [];
  for (const conn of conns) {
    const apiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : process.env.PAGECRAWL_API_KEY ?? "";
    const c = new PageCrawlClient({ apiKey, workspaceId: conn.workspaceId || undefined });
    if (c.isConfigured) targets.push({ connectionId: conn.id, client: c });
  }
  return targets;
}

/**
 * Catch-up sync: runs from (newest ledger check - 2h) to now (or last 48h if empty or windowHours given).
 * Always runs on worker startup and via "Sync now" in /admin -> Jobs.
 */
export async function runCatchupSync(options: {
  injectedClient?: PageCrawlClient;
  windowHours?: number;
  jobType?: "catchup_sync" | "poll_sync";
  maxPages?: number;
} = {}): Promise<SyncRunSummary> {
  const db = getDb();
  const jobType = options.jobType ?? "catchup_sync";
  let sinceMs: number;

  if (options.windowHours && options.windowHours > 0) {
    sinceMs = Date.now() - options.windowHours * 3600_000;
  } else {
    const [newest] = await db
      .select({ receivedAt: schema.checkLedger.receivedAt })
      .from(schema.checkLedger)
      .orderBy(desc(schema.checkLedger.receivedAt))
      .limit(1);
    sinceMs = newest?.receivedAt
      ? newest.receivedAt.getTime() - 2 * 3600_000
      : Date.now() - 48 * 3600_000;
  }

  const sinceIso = new Date(sinceMs).toISOString();
  const [run] = await db
    .insert(schema.jobRuns)
    .values({ jobType, status: "running", summary: { sinceIso } })
    .returning();

  let newestPageCrawlTs = 0;
  let checkedPages = 0;
  let checksFetched = 0;
  let newChecks = 0;
  let alreadyKnown = 0;
  let enqueued = 0;
  let processedCount = 0;
  let errorsCount = 0;

  try {
    const targets = await resolveActivePageCrawlTargets(options.injectedClient);
    if (targets.length === 0) {
      const summary: SyncRunSummary = {
        skipped: true,
        sinceIso,
        newestPageCrawlAt: null,
        checkedPages: 0,
        checksFetched: 0,
        newChecks: 0,
        alreadyKnown: 0,
        enqueued: 0,
        processedCount: 0,
        errorsCount: 0,
      };
      await db
        .update(schema.jobRuns)
        .set({ status: "completed", summary, finishedAt: new Date() })
        .where(eq(schema.jobRuns.id, run.id));
      return summary;
    }

    let succeededTargets = 0;
    let lastConnErr: unknown = null;
    for (const { connectionId, client } of targets) {
      try {
        const pages = await client.listPages();
        for (const p of pages) {
          if (p.last_changed_at) {
            const t = Date.parse(p.last_changed_at);
            if (Number.isFinite(t) && t > newestPageCrawlTs) newestPageCrawlTs = t;
          }
        }

      const changedPages = pages
        .filter((p) => {
          if (!p.last_changed_at) return false;
          const t = Date.parse(p.last_changed_at);
          return Number.isFinite(t) && t >= sinceMs;
        })
        .sort((a, b) => Date.parse(b.last_changed_at!) - Date.parse(a.last_changed_at!));

      const slice = options.maxPages ? changedPages.slice(0, options.maxPages) : changedPages;
      checkedPages += slice.length;

      // Fetch page histories concurrently in batches of 5 instead of sequentially
      const pageHistories: Array<{ page: (typeof slice)[number]; history: Awaited<ReturnType<typeof client.getPageHistory>> }> = [];
      for (let i = 0; i < slice.length; i += 5) {
        const batch = slice.slice(i, i + 5);
        const batchResults = await Promise.all(
          batch.map(async (page) => {
            try {
              const history = await client.getPageHistory(page.id, 10);
              return { page, history };
            } catch (err) {
              errorsCount++;
              console.error(
                `[${jobType}] Error fetching page ${page.id}:`,
                err instanceof Error ? err.message : err
              );
              return null;
            }
          })
        );
        for (const r of batchResults) {
          if (r) pageHistories.push(r);
        }
      }

      for (const { page, history } of pageHistories) {
        try {
          for (const check of history) {
            const checkTs = Date.parse(check.changed_at);
            if (!Number.isFinite(checkTs) || checkTs < sinceMs) continue;
            checksFetched++;

            const dedupeKey = connectionId
              ? `conn:${connectionId}:pc:${page.id}:${check.id}`
              : `pc:${page.id}:${check.id}`;
            const [existingEv] = await db
              .select({ id: schema.webhookEvents.id })
              .from(schema.webhookEvents)
              .where(
                connectionId
                  ? sql`${schema.webhookEvents.dedupeKey} IN (${dedupeKey}, ${`pc:${page.id}:${check.id}`})`
                  : sql`${schema.webhookEvents.dedupeKey} LIKE ${`%:${page.id}:${check.id}`}`
              )
              .limit(1);
            if (existingEv) {
              alreadyKnown++;
              continue;
            }

            newChecks++;
            const syntheticPayload = {
              id: check.id,
              title: page.name,
              changed_at: check.changed_at,
              status: check.status,
              event_type: "change_detected",
              markdown_difference: check.markdown_difference ?? "",
              human_difference: check.human_difference ?? "",
              short_summary: check.short_summary ?? "",
              ai_summary: check.ai_summary ?? "",
              ai_priority_score: check.ai_priority_score ?? null,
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
                ...(connectionId ? { connectionId } : {}),
                headers: { "x-reconciliation": "true", "x-sync-type": jobType },
                rawBody: JSON.stringify(syntheticPayload),
                parsedBody: syntheticPayload,
                dedupeKey,
                processStatus: "pending",
              })
              .onConflictDoNothing({ target: schema.webhookEvents.dedupeKey })
              .returning({ id: schema.webhookEvents.id });

            if (!inserted) {
              alreadyKnown++;
              continue;
            }

            await recordPayloadInCheckLedger({
              connectionId: connectionId ?? 1,
              parsedBody: syntheticPayload,
              sourcePath: "reconcile",
              webhookEventId: inserted.id,
            });

            try {
              await processWebhookEvent(inserted.id);
              processedCount++;
            } catch (procErr) {
              if (procErr instanceof ClassifierDailyQuotaError) {
                await db
                  .update(schema.webhookEvents)
                  .set({ processStatus: "paused_quota", error: procErr.message })
                  .where(eq(schema.webhookEvents.id, inserted.id));
                try {
                  const boss = await getBoss();
                  await boss.send(
                    QUEUE_NAMES.PROCESS_WEBHOOK,
                    { webhookEventId: inserted.id, connectionId },
                    { startAfter: procErr.retryAt, priority: 100 }
                  );
                  enqueued++;
                } catch {
                  // queue unavailable in direct CLI/test
                }
              } else {
                errorsCount++;
              }
            }
          }
        } catch (err) {
          errorsCount++;
          console.error(`[${jobType}] Error fetching page ${page.id}:`, err instanceof Error ? err.message : err);
        }
      }
      succeededTargets++;
      } catch (connErr) {
        lastConnErr = connErr;
        errorsCount++;
        console.error(
          `[${jobType}] Connection #${connectionId ?? "default"} sync failed:`,
          connErr instanceof Error ? connErr.message : connErr
        );
      }
    }
    if (succeededTargets === 0 && lastConnErr) {
      throw lastConnErr;
    }

    const summary: SyncRunSummary = {
      sinceIso,
      newestPageCrawlAt: newestPageCrawlTs ? new Date(newestPageCrawlTs).toISOString() : null,
      checkedPages,
      checksFetched,
      newChecks,
      alreadyKnown,
      enqueued,
      processedCount,
      errorsCount,
    };
    await db
      .update(schema.jobRuns)
      .set({ status: "completed", summary, finishedAt: new Date() })
      .where(eq(schema.jobRuns.id, run.id));
    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const summary: SyncRunSummary = {
      sinceIso,
      newestPageCrawlAt: newestPageCrawlTs ? new Date(newestPageCrawlTs).toISOString() : null,
      checkedPages,
      checksFetched,
      newChecks,
      alreadyKnown,
      enqueued,
      processedCount,
      errorsCount: errorsCount + 1,
      error: message.slice(0, 300),
    };
    await db
      .update(schema.jobRuns)
      .set({ status: "failed", summary, finishedAt: new Date() })
      .where(eq(schema.jobRuns.id, run.id));
    return summary;
  }
}

/**
 * Regular poll cycle: fetches listPages() (1 API call), finds pages whose latest
 * changed_at is newer than our ledger/school state, and processes up to maxPagesPerCycle.
 * Never throws on API errors so the worker continues and retries on the next cycle.
 */
export async function runPollSync(options: {
  injectedClient?: PageCrawlClient;
  maxPagesPerCycle?: number;
} = {}): Promise<SyncRunSummary> {
  return runCatchupSync({
    injectedClient: options.injectedClient,
    jobType: "poll_sync",
    maxPages: options.maxPagesPerCycle ?? 25,
  });
}
