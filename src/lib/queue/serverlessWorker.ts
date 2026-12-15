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

export async function runServerlessWorkerSweep(options: {
  maxEvents?: number;
  includeSync?: boolean;
} = {}): Promise<{
  recoveredStuckIds: number[];
  drain: Awaited<ReturnType<typeof drainPendingWebhooks>>;
  sheetFlush: { written: number; failed: number; skipped?: boolean; reason?: string };
  syncErrors: string[];
}> {
  const syncErrors: string[] = [];
  const recovered = await recoverStuckProcessingEvents(10, false).catch((err) => {
    syncErrors.push(`recover: ${err instanceof Error ? err.message : String(err)}`);
    return { recoveredIds: [] as number[] };
  });

  const drain = await drainPendingWebhooks(options.maxEvents ?? 10);

  const sheetFlush = await flushPendingAssignmentsToSheet({ includeFailed: false }).catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    syncErrors.push(`assignFlush: ${msg}`);
    return { written: 0, failed: 0, skipped: false, reason: msg };
  });

  if (options.includeSync !== false) {
    await runWebhookWatchdog({ triggerSource: "scheduled", runCatchup: true }).catch((err) => {
      syncErrors.push(`watchdog: ${err instanceof Error ? err.message : String(err)}`);
    });
    await runPollSync().catch((err) => {
      syncErrors.push(`pollSync: ${err instanceof Error ? err.message : String(err)}`);
    });
    await runSheetSync().catch((err) => {
      syncErrors.push(`sheetSync: ${err instanceof Error ? err.message : String(err)}`);
    });

    const db = getDb();
    const activeSources = await db
      .select({ key: schema.sources.key, type: schema.sources.type })
      .from(schema.sources)
      .where(eq(schema.sources.isActive, true))
      .catch(() => []);
    for (const src of activeSources) {
      if (src.type === "email_imap") continue;
      await runSourceSync(src.key).catch((err) => {
        syncErrors.push(`source(${src.key}): ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  }

  return {
    recoveredStuckIds: recovered.recoveredIds,
    drain,
    sheetFlush,
    syncErrors,
  };
}
