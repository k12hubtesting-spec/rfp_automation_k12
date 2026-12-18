import "dotenv/config";
import { checkOptionalKeys, getEnv } from "@/lib/env";
import { getBoss, QUEUE_NAMES } from "@/lib/queue/boss";
import { recoverStuckProcessingEvents } from "@/lib/queue/recovery";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";
import {
  ClassifierDailyQuotaError,
  ClassifierRateLimitError,
  getActiveClassifierModel,
  getQuotaBucketKey,
  reconcileModelChainQuotas,
} from "@/lib/pipeline/classifier";
import {
  clearStaleGlobalWorkerPause,
  getValidatedGeminiRpd,
  getValidatedGeminiRpm,
} from "@/lib/pipeline/geminiLimiter";
import { runSheetSync } from "@/lib/sheets/sync";
import { flushPendingAssignmentsToSheet } from "@/lib/sheets/assign";
import { checkAssignSheetStartup } from "@/lib/sheets/assignAdapter";
import { runDailyReconciliation, runCatchupSync, runPollSync } from "@/lib/reconciliation/reconcile";
import { runWebhookWatchdog } from "@/lib/pagecrawl/webhookWatchdog";
import { runSourceSync } from "@/lib/sources/ingest";
import { pollAllActiveEmailSources } from "@/lib/email/imapPoller";
import { softDeleteExpiredDismissedRecords } from "@/lib/dismissed/service";
import { getDb, getPool, schema } from "@/db";
import { eq } from "drizzle-orm";
import { acquireWorkerSingletonLock } from "./singleton";

async function startWorker() {
  const env = getEnv({ requireAuth: false, requireDb: true });
  checkOptionalKeys();

  const lock = await acquireWorkerSingletonLock(getPool());
  if (!lock.acquired) {
    console.error("[worker] Another worker instance is already running (advisory lock held). Exiting.");
    process.exit(1);
  }
  const rpm = getValidatedGeminiRpm();
  const rpd = getValidatedGeminiRpd();
  const clearedStale = await clearStaleGlobalWorkerPause().catch(() => false);
  console.log(
    `[worker] Gemini shared limiter config: RPM=${rpm}/15, RPD=${rpd}/500 (60 reserved for live webhooks)${clearedStale ? " [cleared stale global pause]" : ""}`
  );

  const assignCheck = await checkAssignSheetStartup().catch((err) => ({
    ok: false,
    configured: false,
    message: err instanceof Error ? err.message : "Assignment sheet startup check failed",
  }));
  if (assignCheck.configured || process.env.SHEETS_ASSIGN_ENABLED === "true") {
    if (assignCheck.ok) {
      console.log(`[worker] ${assignCheck.message}`);
    } else {
      console.error(`[worker] Assignment sheet check failed: ${assignCheck.message}`);
    }
  }

  const boss = await getBoss();
  console.log("[worker] pg-boss started. Registering queues and schedules...");

  await boss.createQueue(QUEUE_NAMES.PROCESS_WEBHOOK);
  await boss.createQueue(QUEUE_NAMES.SHEET_SYNC);
  await boss.createQueue(QUEUE_NAMES.ASSIGN_SHEET_WRITE);
  await boss.createQueue(QUEUE_NAMES.DAILY_RECONCILIATION);
  await boss.createQueue(QUEUE_NAMES.POLL_SYNC);
  await boss.createQueue(QUEUE_NAMES.SOURCE_SYNC);
  await boss.createQueue(QUEUE_NAMES.EMAIL_POLL);

  await boss.work<{ webhookEventId: number; replaceChangeId?: number; forceReclassify?: boolean }>(
    QUEUE_NAMES.PROCESS_WEBHOOK,
    { batchSize: 1 },
    async (jobs) => {
      const db = getDb();
      const activeModel = getActiveClassifierModel();
      const quotaBucketKey = getQuotaBucketKey(activeModel);
      for (const job of jobs) {
        const [ctrl] = await db.select().from(schema.workerControl).where(eq(schema.workerControl.id, 1)).limit(1);
        const now = new Date();
        const {
          quotas,
          dirty: quotasDirty,
          anyUnpaused: anyUnpausedModel,
          earliestResumeAt,
        } = reconcileModelChainQuotas(
          ctrl?.modelQuotas,
          activeModel,
          Boolean(ctrl?.isPaused),
          now
        );

        if (quotasDirty) {
          await db
            .update(schema.workerControl)
            .set({ pausedUntil: null, pauseReason: "", modelQuotas: quotas, updatedAt: now })
            .where(eq(schema.workerControl.id, 1));
        }

        if (ctrl?.isPaused || !anyUnpausedModel) {
          const resumeAt = earliestResumeAt ?? new Date(Date.now() + 60_000);
          await db
            .update(schema.webhookEvents)
            .set({ processStatus: "paused_quota" })
            .where(eq(schema.webhookEvents.id, job.data.webhookEventId));
          await boss.send(
            QUEUE_NAMES.PROCESS_WEBHOOK,
            { webhookEventId: job.data.webhookEventId },
            { startAfter: resumeAt, priority: 10 }
          );
          continue;
        }

        await db
          .update(schema.webhookEvents)
          .set({ processStatus: "processing", processingStartedAt: new Date() })
          .where(eq(schema.webhookEvents.id, job.data.webhookEventId));

        try {
          console.log(`[worker] Processing webhook event #${job.data.webhookEventId} (job ${job.id}, model=${activeModel})`);
          await processWebhookEvent(job.data.webhookEventId, {
            replaceChangeId: job.data.replaceChangeId,
            forceReclassify: job.data.forceReclassify,
          });
        } catch (err) {
          if (err instanceof ClassifierDailyQuotaError) {
            console.warn(`[worker] ${err.message}`);
            const isReserveStop = err.message.includes("Non-live daily budget exhausted");
            if (!isReserveStop) {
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
            }
            await db
              .update(schema.webhookEvents)
              .set({ processStatus: "paused_quota", processingStartedAt: null, error: err.message })
              .where(eq(schema.webhookEvents.id, job.data.webhookEventId));
            await boss.send(
              QUEUE_NAMES.PROCESS_WEBHOOK,
              { webhookEventId: job.data.webhookEventId },
              { startAfter: err.retryAt, priority: 10 }
            );
          } else if (err instanceof ClassifierRateLimitError) {
            const [ev] = await db
              .select({ classificationAttempts: schema.webhookEvents.classificationAttempts })
              .from(schema.webhookEvents)
              .where(eq(schema.webhookEvents.id, job.data.webhookEventId))
              .limit(1);
            const nextAttempts = (ev?.classificationAttempts ?? 0) + 1;
            const MAX_ATTEMPTS = 8;

            if (nextAttempts >= MAX_ATTEMPTS) {
              await db
                .update(schema.webhookEvents)
                .set({
                  processStatus: "classification_pending",
                  processingStartedAt: null,
                  classificationAttempts: nextAttempts,
                  error: `Deferred after ${nextAttempts} attempts: ${err.message}`,
                })
                .where(eq(schema.webhookEvents.id, job.data.webhookEventId));
            } else {
              const backoffSec = Math.min(7200, Math.max(err.retryAfterSeconds, 60 * Math.pow(2, nextAttempts - 1)));
              const retryAt = new Date(Date.now() + backoffSec * 1000);
              await db
                .update(schema.webhookEvents)
                .set({
                  processStatus: "pending",
                  processingStartedAt: null,
                  classificationAttempts: nextAttempts,
                  error: `Attempt ${nextAttempts}/${MAX_ATTEMPTS}: ${err.message}`,
                })
                .where(eq(schema.webhookEvents.id, job.data.webhookEventId));
              await boss.send(
                QUEUE_NAMES.PROCESS_WEBHOOK,
                { webhookEventId: job.data.webhookEventId },
                { startAfter: retryAt, priority: 10 }
              );
            }
          } else {
            throw err;
          }
        }
      }
    }
  );

  await boss.work(QUEUE_NAMES.SHEET_SYNC, async () => {
    console.log("[worker] Running scheduled Google Sheet sync...");
    const res = await runSheetSync();
    console.log("[worker] Sheet sync result:", res);
  });

  await boss.work(QUEUE_NAMES.ASSIGN_SHEET_WRITE, async () => {
    const res = await flushPendingAssignmentsToSheet();
    if (!res.skipped && (res.written > 0 || res.failed > 0)) {
      console.log(
        `[worker] Assignment sheet flush: written=${res.written}, failed=${res.failed}`
      );
    }
  });

  await boss.work(QUEUE_NAMES.DAILY_RECONCILIATION, async () => {
    console.log("[worker] Running scheduled daily reconciliation...");
    const [res, expiredCount] = await Promise.all([
      runDailyReconciliation(),
      softDeleteExpiredDismissedRecords().catch(() => 0),
    ]);
    if (expiredCount > 0) {
      console.log(`[worker] Soft-deleted ${expiredCount} expired dismissed record(s) (>7 days).`);
    }
    console.log("[worker] Reconciliation result:", res);
  });

  await boss.work(QUEUE_NAMES.POLL_SYNC, async () => {
    const res = await runPollSync();
    console.log("[worker] Poll sync result:", {
      checkedPages: res.checkedPages,
      newChecks: res.newChecks,
      processedCount: res.processedCount,
      errorsCount: res.errorsCount,
    });
  });

  await boss.work<{ sourceKey?: string }>(QUEUE_NAMES.SOURCE_SYNC, async (jobs) => {
    const db = getDb();
    for (const job of jobs) {
      if (job.data?.sourceKey) {
        console.log(`[worker] Running source sync for ${job.data.sourceKey}...`);
        const res = await runSourceSync(job.data.sourceKey);
        console.log(`[worker] Source sync (${job.data.sourceKey}):`, res);
      } else {
        const activeSources = await db
          .select({ key: schema.sources.key, type: schema.sources.type })
          .from(schema.sources)
          .where(eq(schema.sources.isActive, true));
        for (const src of activeSources) {
          if (src.type === "email_imap") continue;
          const res = await runSourceSync(src.key);
          console.log(`[worker] Scheduled source sync (${src.key}):`, res);
        }
      }
    }
  });

  await boss.work(QUEUE_NAMES.EMAIL_POLL, async () => {
    console.log("[worker] Polling active IMAP email sources...");
    const res = await pollAllActiveEmailSources();
    console.log("[worker] Email poll result:", res);
  });

  // Schedule recurring jobs
  const pollMinutes = Math.max(5, env.SYNC_POLL_MINUTES || 10);
  await boss.schedule(QUEUE_NAMES.SHEET_SYNC, "*/5 * * * *");
  await boss.schedule(QUEUE_NAMES.ASSIGN_SHEET_WRITE, "*/5 * * * *");
  await boss.schedule(QUEUE_NAMES.DAILY_RECONCILIATION, "0 2 * * *");
  await boss.schedule(QUEUE_NAMES.POLL_SYNC, `*/${pollMinutes} * * * *`);
  const sourceCron = process.env.SOURCE_SYNC_CRON || "0 * * * *";
  await boss.schedule(QUEUE_NAMES.SOURCE_SYNC, sourceCron, {});
  await boss.schedule(QUEUE_NAMES.EMAIL_POLL, "*/15 * * * *");

  // Startup webhook watchdog & self-check line (runs catch-up automatically if hook was inactive/mismatched)
  runWebhookWatchdog({ triggerSource: "startup" })
    .then((wd) => {
      const first = wd.connections[0];
      const keyStatus = first && !first.alerts.some((a) => a.code === "no_api_key") ? "ok" : "missing";
      const hookStatus = !first || !first.hookExists ? "missing" : first.hookActive ? "active" : "inactive";
      const hostStatus = !first || !first.hookExists ? "n/a" : first.hostMatches ? "matches" : "mismatch";
      const lagText = wd.lagMinutes !== null ? `${wd.lagMinutes}m` : "unknown";
      console.log(
        `[worker] Startup self-check: database ok, PageCrawl key ${keyStatus}, hook ${hookStatus}, hook host ${hostStatus}, lag ${lagText}`
      );
    })
    .catch((err) => {
      console.warn("[worker] Startup self-check warning:", err instanceof Error ? err.message : err);
    });

  const watchdogTimer = setInterval(() => {
    runWebhookWatchdog({ triggerSource: "scheduled" }).catch((err) =>
      console.warn("[worker] Watchdog error:", err instanceof Error ? err.message : err)
    );
  }, 10 * 60_000);

  // Startup catch-up sync: always runs from (newest ledger check - 2h) to now (or 48h if empty)
  console.log(`[worker] Running startup catch-up sync (poll interval: every ${pollMinutes}m)...`);
  runCatchupSync({ jobType: "catchup_sync" })
    .then((res) => {
      console.log("[worker] Startup catch-up sync finished:", {
        sinceIso: res.sinceIso,
        checkedPages: res.checkedPages,
        newChecks: res.newChecks,
        alreadyKnown: res.alreadyKnown,
        processedCount: res.processedCount,
        errorsCount: res.errorsCount,
      });
    })
    .catch((err) => {
      console.warn("[worker] Startup catch-up sync error:", err instanceof Error ? err.message : err);
    });

  // Trigger startup sync for active direct sources (NC eVP, DemandStar, BidNet)
  boss
    .send(QUEUE_NAMES.SOURCE_SYNC, {})
    .catch((err) => {
      console.warn("[worker] Startup source sync enqueue warning:", err instanceof Error ? err.message : err);
    });

  // Recover any events stuck in "processing" for > 10 minutes on startup and every 5 minutes
  const initialRecovery = await recoverStuckProcessingEvents(10, true);
  if (initialRecovery.recoveredIds.length > 0) {
    console.log(
      `[worker] Recovered ${initialRecovery.recoveredIds.length} stuck processing event(s): ${initialRecovery.recoveredIds.join(", ")}`
    );
  }
  const recoveryTimer = setInterval(() => {
    recoverStuckProcessingEvents(10, true)
      .then((res) => {
        if (res.recoveredIds.length > 0) {
          console.log(
            `[worker] Recovered ${res.recoveredIds.length} stuck processing event(s): ${res.recoveredIds.join(", ")}`
          );
        }
      })
      .catch((err) => console.warn("[worker] Stuck-job recovery error:", err));
  }, 5 * 60_000);

  console.log("[worker] Ready and listening for jobs.");

  const shutdown = async () => {
    console.log("[worker] Shutting down...");
    clearInterval(recoveryTimer);
    clearInterval(watchdogTimer);
    await boss.stop();
    await lock.release();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

startWorker().catch((err) => {
  console.error("[worker] Fatal error:", err);
  process.exit(1);
});
