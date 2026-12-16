import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
  ClassifierDailyQuotaError,
  ClassifierRateLimitError,
  getActiveClassifierModel,
  getQuotaBucketKey,
} from "@/lib/pipeline/classifier";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";
import { runWebhookWatchdog } from "@/lib/pagecrawl/webhookWatchdog";
import { recoverStuckProcessingEvents } from "@/lib/queue/recovery";
import { runPollSync } from "@/lib/reconciliation/reconcile";
import { flushPendingAssignmentsToSheet } from "@/lib/sheets/assign";
import { runSheetSync } from "@/lib/sheets/sync";
import { runSourceSync } from "@/lib/sources/ingest";

/**
 * Returns true on serverless deployments (e.g. Vercel) where no persistent
 * pg-boss worker process is running, or when WEBHOOK_INLINE_PROCESS=true.
 */
export function shouldProcessWebhookInline(): boolean {
  return Boolean(process.env.VERCEL) || process.env.WEBHOOK_INLINE_PROCESS === "true";
}

/**
 * Atomically claims a pending/paused_quota webhook event and processes it safely
 * for serverless (`after()` / cron) execution without racing a local worker.
 */
export async function processPendingWebhookSafe(
  webhookEventId: number
): Promise<{ status: "processed" | "paused_quota" | "rate_limited" | "already_claimed" | "failed" }> {
  const db = getDb();
  const activeModel = getActiveClassifierModel();
  const quotaBucketKey = getQuotaBucketKey(activeModel);

  const [ctrl] = await db
    .select()
    .from(schema.workerControl)
    .where(eq(schema.workerControl.id, 1))
    .limit(1);

  const now = new Date();
  const quotas = { ...(ctrl?.modelQuotas ?? {}) };
  const modelQuota = quotas[quotaBucketKey];
  const modelPausedUntil = modelQuota?.pausedUntil ? new Date(modelQuota.pausedUntil) : null;

  if (modelPausedUntil && modelPausedUntil <= now && !ctrl?.isPaused) {
    quotas[quotaBucketKey] = { ...modelQuota, pausedUntil: null, pauseReason: "" };
    await db
      .update(schema.workerControl)
      .set({ pausedUntil: null, pauseReason: "", modelQuotas: quotas, updatedAt: now })
      .where(eq(schema.workerControl.id, 1));
  } else if (ctrl?.isPaused || (modelPausedUntil && modelPausedUntil > now)) {
    await db
      .update(schema.webhookEvents)
      .set({ processStatus: "paused_quota" })
      .where(
        and(
          eq(schema.webhookEvents.id, webhookEventId),
          inArray(schema.webhookEvents.processStatus, ["pending", "paused_quota"])
        )
      );
    return { status: "paused_quota" };
  }

  // Atomic claim prevents double-processing if a worker or cron claims the same event
  const claimed = await db
    .update(schema.webhookEvents)
    .set({ processStatus: "processing", processingStartedAt: now, error: null })
    .where(
      and(
        eq(schema.webhookEvents.id, webhookEventId),
        inArray(schema.webhookEvents.processStatus, ["pending", "paused_quota"])
      )
    )
    .returning({ id: schema.webhookEvents.id });

  if (claimed.length === 0) {
    return { status: "already_claimed" };
  }

  try {
    await processWebhookEvent(webhookEventId);
    await flushPendingAssignmentsToSheet({ includeFailed: false }).catch((err) => {
      console.warn(
        "[serverless-worker] Assignment sheet flush warning:",
        err instanceof Error ? err.message : err
      );
    });
    return { status: "processed" };
  } catch (err) {
    if (err instanceof ClassifierDailyQuotaError) {
      const today = new Date().toISOString().slice(0, 10);
      const [latestCtrl] = await db
        .select({ modelQuotas: schema.workerControl.modelQuotas })
        .from(schema.workerControl)
        .where(eq(schema.workerControl.id, 1))
        .limit(1);
      const latestQuotas = { ...(latestCtrl?.modelQuotas ?? {}) };
      const cur = latestQuotas[quotaBucketKey] ?? {
        pausedUntil: null,
        pauseReason: "",
        callsToday: 0,
        callsDate: today,
      };
      latestQuotas[quotaBucketKey] = {
        ...cur,
        pausedUntil: err.retryAt.toISOString(),
        pauseReason: err.message,
      };
      await db
        .update(schema.workerControl)
        .set({
          pausedUntil: err.retryAt,
          pauseReason: err.message,
          modelQuotas: latestQuotas,
          updatedAt: new Date(),
        })
        .where(eq(schema.workerControl.id, 1));
      await db
        .update(schema.webhookEvents)
        .set({ processStatus: "paused_quota", processingStartedAt: null, error: err.message })
        .where(eq(schema.webhookEvents.id, webhookEventId));
      return { status: "paused_quota" };
    }

    if (err instanceof ClassifierRateLimitError) {
      const [ev] = await db
        .select({ classificationAttempts: schema.webhookEvents.classificationAttempts })
        .from(schema.webhookEvents)
        .where(eq(schema.webhookEvents.id, webhookEventId))
        .limit(1);
      const nextAttempts = (ev?.classificationAttempts ?? 0) + 1;
      await db
        .update(schema.webhookEvents)
        .set({
          processStatus: nextAttempts >= 8 ? "classification_pending" : "pending",
          processingStartedAt: null,
          classificationAttempts: nextAttempts,
          error: `Attempt ${nextAttempts}/8: ${err.message}`,
        })
        .where(eq(schema.webhookEvents.id, webhookEventId));
      return { status: "rate_limited" };
    }

    return { status: "failed" };
  }
}

export async function drainPendingWebhooks(maxEvents = 10): Promise<{
  checked: number;
  processed: number;
  pausedQuota: number;
  rateLimited: number;
  failed: number;
}> {
  const db = getDb();
  const rows = await db
    .select({ id: schema.webhookEvents.id })
    .from(schema.webhookEvents)
    .where(inArray(schema.webhookEvents.processStatus, ["pending", "paused_quota"]))
    .orderBy(asc(schema.webhookEvents.receivedAt), asc(schema.webhookEvents.id))
    .limit(maxEvents);

  let processed = 0;
  let pausedQuota = 0;
  let rateLimited = 0;
  let failed = 0;

  for (const row of rows) {
    const res = await processPendingWebhookSafe(row.id);
    if (res.status === "processed") processed++;
    else if (res.status === "paused_quota") {
      pausedQuota++;
      break;
    } else if (res.status === "rate_limited") {
      rateLimited++;
      break;
    } else if (res.status === "failed") {
      failed++;
    }
  }

  return { checked: rows.length, processed, pausedQuota, rateLimited, failed };
}

const SOURCE_SYNC_LOCK_KEY = 918273647;
let lastMemorySourceSyncAttemptAt = 0;

/**
 * Checks active HTTP direct sources (such as NC eVP) in the background when running in
 * serverless mode and automatically syncs any source whose lastRunAt is older than
 * `staleAfterMinutes`. Uses a non-blocking PostgreSQL advisory lock so concurrent requests
 * never duplicate work.
 */
export async function syncStaleActiveSourcesIfDue(options: {
  staleAfterMinutes?: number;
  maxRequests?: number;
  ignoreMemoryCooldown?: boolean;
} = {}): Promise<{
  skipped: boolean;
  reason?: string;
  syncedKeys: string[];
  newTotal: number;
}> {
  const nowMs = Date.now();
  if (!options.ignoreMemoryCooldown && nowMs - lastMemorySourceSyncAttemptAt < 60_000) {
    return { skipped: true, reason: "memory_cooldown", syncedKeys: [], newTotal: 0 };
  }
  lastMemorySourceSyncAttemptAt = nowMs;

  let lockClient: import("pg").PoolClient | null = null;
  try {
    const dbMod = (await import("@/db")) as { getPool?: () => import("pg").Pool };
    if (typeof dbMod.getPool === "function") {
      lockClient = await dbMod.getPool().connect();
      const lockRes = await lockClient.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(${SOURCE_SYNC_LOCK_KEY}) AS acquired`
      );
      if (!lockRes.rows[0]?.acquired) {
        lockClient.release();
        lockClient = null;
        return { skipped: true, reason: "already_running", syncedKeys: [], newTotal: 0 };
      }
    }
  } catch {
    if (lockClient) {
      lockClient.release();
      lockClient = null;
    }
  }

  try {
    const db = getDb();
    let activeSources: Array<{
      key: string;
      type: string;
      lastRunAt?: Date | string | null;
    }> = [];
    try {
      activeSources = await db
        .select({
          key: schema.sources.key,
          type: schema.sources.type,
          lastRunAt: schema.sources.lastRunAt,
        })
        .from(schema.sources)
        .where(eq(schema.sources.isActive, true));
    } catch {
      activeSources = [];
    }

    const staleMs = (options.staleAfterMinutes ?? 10) * 60_000;
    const due = activeSources.filter((src) => {
      if (src.type === "email_imap") return false;
      if (!src.lastRunAt) return true;
      const t = new Date(src.lastRunAt).getTime();
      return !Number.isFinite(t) || Date.now() - t >= staleMs;
    });

    if (due.length === 0) {
      return { skipped: true, reason: "fresh", syncedKeys: [], newTotal: 0 };
    }

    const syncedKeys: string[] = [];
    let newTotal = 0;
    let updatedTotal = 0;

    await Promise.all(
      due.map(async (src) => {
        try {
          const res = await runSourceSync(src.key, {
            maxRequests: options.maxRequests ?? 12,
          });
          syncedKeys.push(src.key);
          newTotal += res.newCount ?? 0;
          updatedTotal += res.updatedCount ?? 0;
        } catch (err) {
          console.warn(
            `[serverless-worker] Auto-sync failed for ${src.key}:`,
            err instanceof Error ? err.message : err
          );
        }
      })
    );

    if (newTotal > 0 || updatedTotal > 0) {
      await flushPendingAssignmentsToSheet({ includeFailed: false }).catch((err) => {
        console.warn(
          "[serverless-worker] Auto-sync sheet flush warning:",
          err instanceof Error ? err.message : err
        );
      });
    }

    return { skipped: false, syncedKeys, newTotal };
  } finally {
    if (lockClient) {
      await lockClient.query(`SELECT pg_advisory_unlock(${SOURCE_SYNC_LOCK_KEY})`).catch(() => {});
      lockClient.release();
    }
  }
}

async function syncActiveDirectSources(syncErrors: string[]): Promise<number> {
  const db = getDb();
  let activeSources: Array<{ key: string; type: string }> = [];
  try {
    activeSources = await db
      .select({ key: schema.sources.key, type: schema.sources.type })
      .from(schema.sources)
      .where(eq(schema.sources.isActive, true));
  } catch {
    activeSources = [];
  }
  const runnable = activeSources.filter((src) => src.type !== "email_imap");
  if (runnable.length === 0) return 0;

  let newTotal = 0;
  await Promise.all(
    runnable.map(async (src) => {
      try {
        const res = await runSourceSync(src.key, { maxRequests: 15 });
        newTotal += res.newCount ?? 0;
      } catch (err) {
        syncErrors.push(`source(${src.key}): ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );
  return newTotal;
}

export async function runServerlessWorkerSweep(options: {
  maxEvents?: number;
  includeSync?: boolean;
  task?: "all" | "webhooks" | "sources";
} = {}): Promise<{
  recoveredStuckIds: number[];
  drain: Awaited<ReturnType<typeof drainPendingWebhooks>>;
  sheetFlush: { written: number; failed: number; skipped?: boolean; reason?: string };
  syncErrors: string[];
}> {
  const syncErrors: string[] = [];
  const taskMode =
    options.task ?? (options.includeSync === false ? "webhooks" : "all");

  if (taskMode === "sources") {
    await syncActiveDirectSources(syncErrors);
    const sheetFlush = await flushPendingAssignmentsToSheet({ includeFailed: false }).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      syncErrors.push(`assignFlush: ${msg}`);
      return { written: 0, failed: 0, skipped: false, reason: msg };
    });
    return {
      recoveredStuckIds: [],
      drain: { checked: 0, processed: 0, pausedQuota: 0, rateLimited: 0, failed: 0 },
      sheetFlush,
      syncErrors,
    };
  }

  const recovered = await recoverStuckProcessingEvents(10, false).catch((err) => {
    syncErrors.push(`recover: ${err instanceof Error ? err.message : String(err)}`);
    return { recoveredIds: [] as number[] };
  });

  const drain = await drainPendingWebhooks(options.maxEvents ?? 10);

  if (taskMode === "all") {
    await Promise.all([
      runWebhookWatchdog({ triggerSource: "scheduled", runCatchup: true }).catch((err) => {
        syncErrors.push(`watchdog: ${err instanceof Error ? err.message : String(err)}`);
      }),
      runPollSync().catch((err) => {
        syncErrors.push(`pollSync: ${err instanceof Error ? err.message : String(err)}`);
      }),
      runSheetSync().catch((err) => {
        syncErrors.push(`sheetSync: ${err instanceof Error ? err.message : String(err)}`);
      }),
      syncActiveDirectSources(syncErrors),
    ]);
  }

  const sheetFlush = await flushPendingAssignmentsToSheet({ includeFailed: false }).catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    syncErrors.push(`assignFlush: ${msg}`);
    return { written: 0, failed: 0, skipped: false, reason: msg };
  });

  return {
    recoveredStuckIds: recovered.recoveredIds,
    drain,
    sheetFlush,
    syncErrors,
  };
}
