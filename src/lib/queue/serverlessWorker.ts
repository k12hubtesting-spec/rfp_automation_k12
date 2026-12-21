import crypto from "crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isTransientDbError, withDbRetry } from "@/db/retry";
import {
  ClassifierDailyQuotaError,
  ClassifierRateLimitError,
  getActiveClassifierModel,
  getQuotaBucketKey,
  reconcileModelChainQuotas,
} from "@/lib/pipeline/classifier";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";
import {
  getExplicitEnvPublicBaseUrl,
  runWebhookWatchdog,
} from "@/lib/pagecrawl/webhookWatchdog";
import * as recoveryMod from "@/lib/queue/recovery";
const { recoverStuckProcessingEvents } = recoveryMod;
import { runPollSync } from "@/lib/reconciliation/reconcile";
import { flushPendingAssignmentsToSheet } from "@/lib/sheets/assign";
import { runSheetSync } from "@/lib/sheets/sync";
import { runSourceSync } from "@/lib/sources/ingest";
import { softDeleteExpiredDismissedRecords } from "@/lib/dismissed/service";

const DRAIN_LOCK_KEY = 918273648;
const MAX_DRAIN_HOPS = 60;
const STUCK_PROCESSING_AGE_MINUTES = 2;

function getWorkerChainSecret(): string {
  return (process.env.CRON_SECRET || process.env.AUTH_SECRET || "").trim();
}

export function createWorkerChainHeaders(hop: number, nowMs = Date.now()): Record<string, string> | null {
  const secret = getWorkerChainSecret();
  if (!secret) return null;
  const ts = String(nowMs);
  const payload = `${ts}:${hop}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return {
    "x-worker-chain-ts": ts,
    "x-worker-chain-hop": String(hop),
    "x-worker-chain-sig": sig,
  };
}

export function verifyWorkerChainHeaders(headers: Headers, nowMs = Date.now()): boolean {
  const secret = getWorkerChainSecret();
  if (!secret) return false;
  const ts = headers.get("x-worker-chain-ts") ?? "";
  const hop = headers.get("x-worker-chain-hop") ?? "";
  const sig = headers.get("x-worker-chain-sig") ?? "";
  if (!ts || !hop || !sig) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > 5 * 60_000) {
    return false;
  }
  const expected = crypto.createHmac("sha256", secret).update(`${ts}:${hop}`).digest("hex");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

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
  const { quotas, dirty: quotasDirty, anyUnpaused: anyUnpausedModel } = reconcileModelChainQuotas(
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
      const isRpmWindowWait = /RPM\s+limit|rate\s+window/i.test(err.message);
      await db
        .update(schema.webhookEvents)
        .set({
          processStatus: isRpmWindowWait
            ? "pending"
            : nextAttempts >= 8
              ? "classification_pending"
              : "pending",
          processingStartedAt: null,
          classificationAttempts: isRpmWindowWait ? ev?.classificationAttempts ?? 0 : nextAttempts,
          error: isRpmWindowWait
            ? `Waiting for Gemini RPM window: ${err.message}`
            : `Attempt ${nextAttempts}/8: ${err.message}`,
        })
        .where(eq(schema.webhookEvents.id, webhookEventId));
      return { status: "rate_limited" };
    }

    if (isTransientDbError(err)) {
      await withDbRetry(async (freshDb) => {
        const [ev] = await freshDb
          .select({
            processStatus: schema.webhookEvents.processStatus,
            classificationAttempts: schema.webhookEvents.classificationAttempts,
          })
          .from(schema.webhookEvents)
          .where(eq(schema.webhookEvents.id, webhookEventId))
          .limit(1);
        const attempts = ev?.classificationAttempts ?? 0;
        if (ev && ev.processStatus === "processing" && attempts < 5) {
          const msg = err instanceof Error ? err.message : String(err);
          await freshDb
            .update(schema.webhookEvents)
            .set({
              processStatus: "pending",
              processingStartedAt: null,
              classificationAttempts: attempts + 1,
              error: `Transient DB error (pending retry ${attempts + 1}/5): ${msg}`,
            })
            .where(eq(schema.webhookEvents.id, webhookEventId));
        }
      }).catch(() => {});
    }

    return { status: "failed" };
  }
}

export interface DrainPendingOptions {
  maxEvents?: number;
  timeBudgetMs?: number;
  chainOrigin?: string;
  hop?: number;
  triggerNextHop?: boolean;
}

export interface DrainPendingResult {
  checked: number;
  processed: number;
  pausedQuota: number;
  rateLimited: number;
  failed: number;
  remainingPending: number;
  chainedNextHop: boolean;
  skippedLocked?: boolean;
}

function resolveSelfChainOrigin(explicitOrigin?: string): string {
  const fromExplicit = (explicitOrigin || "").trim().replace(/\/+$/, "");
  if (fromExplicit && /^https?:\/\//i.test(fromExplicit)) {
    return fromExplicit;
  }
  const fromEnv = getExplicitEnvPublicBaseUrl();
  if (fromEnv && /^https?:\/\//i.test(fromEnv)) {
    return fromEnv;
  }
  const vercelUrl = (process.env.VERCEL_URL || "").trim();
  if (vercelUrl) {
    return vercelUrl.startsWith("http") ? vercelUrl : `https://${vercelUrl}`;
  }
  return "";
}

async function triggerNextDrainHop(options: {
  origin: string;
  hop: number;
  maxEvents: number;
}): Promise<boolean> {
  const headers = createWorkerChainHeaders(options.hop);
  if (!headers) return false;
  const targetUrl = `${options.origin}/api/cron/worker?task=webhooks&maxEvents=${options.maxEvents}&hop=${options.hop}&async=1`;
  const bypassSecret = (process.env.VERCEL_AUTOMATION_BYPASS_SECRET || "").trim();
  const reqHeaders: Record<string, string> = bypassSecret
    ? { ...headers, "x-vercel-protection-bypass": bypassSecret }
    : headers;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetch(targetUrl, {
      method: "POST",
      headers: reqHeaders,
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[serverless-worker] Hop #${options.hop} returned HTTP ${res.status}`);
    }
    return res.ok;
  } catch (err) {
    console.warn(
      `[serverless-worker] Failed to dispatch hop #${options.hop}:`,
      err instanceof Error ? err.message : err
    );
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export async function drainPendingWebhooks(
  maxEventsOrOptions: number | DrainPendingOptions = 25
): Promise<DrainPendingResult> {
  const opts: DrainPendingOptions =
    typeof maxEventsOrOptions === "number"
      ? { maxEvents: maxEventsOrOptions }
      : maxEventsOrOptions;
  const maxEvents = opts.maxEvents ?? 25;
  const timeBudgetMs = opts.timeBudgetMs ?? 38_000;
  const hop = opts.hop ?? 0;
  const triggerNextHop = opts.triggerNextHop ?? shouldProcessWebhookInline();
  const startedAt = Date.now();

  let lockClient: import("pg").PoolClient | null = null;
  try {
    const dbMod = (await import("@/db")) as { getPool?: () => import("pg").Pool };
    if (typeof dbMod.getPool === "function") {
      lockClient = await dbMod.getPool().connect();
      const lockRes = await lockClient.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(${DRAIN_LOCK_KEY}) AS acquired`
      );
      if (!lockRes.rows[0]?.acquired) {
        lockClient.release();
        lockClient = null;
        return {
          checked: 0,
          processed: 0,
          pausedQuota: 0,
          rateLimited: 0,
          failed: 0,
          remainingPending: 0,
          chainedNextHop: false,
          skippedLocked: true,
        };
      }
    }
  } catch {
    if (lockClient) {
      lockClient.release();
      lockClient = null;
    }
  }

  let checked = 0;
  let processed = 0;
  let pausedQuota = 0;
  let rateLimited = 0;
  let failed = 0;
  let remainingPending = 0;
  let hitBudget = false;

  try {
    await recoverStuckProcessingEvents(STUCK_PROCESSING_AGE_MINUTES, false).catch(() => null);
    try {
      const maybeRecoverFailed = (
        recoveryMod as { recoverTransientFailedWebhooks?: (h?: number, m?: number) => Promise<unknown> }
      ).recoverTransientFailedWebhooks;
      if (typeof maybeRecoverFailed === "function") {
        await maybeRecoverFailed(72, 5).catch(() => null);
      }
    } catch {
      // Optional in partial mocks of @/lib/queue/recovery
    }

    const db = getDb();
    const rows = await db
      .select({ id: schema.webhookEvents.id })
      .from(schema.webhookEvents)
      .where(inArray(schema.webhookEvents.processStatus, ["pending", "paused_quota"]))
      .orderBy(asc(schema.webhookEvents.receivedAt), asc(schema.webhookEvents.id))
      .limit(maxEvents);

    checked = rows.length;

    for (const row of rows) {
      if (Date.now() - startedAt >= timeBudgetMs) {
        hitBudget = true;
        break;
      }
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

    if (checked > 0 && pausedQuota === 0) {
      try {
        const [remRow] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(schema.webhookEvents)
          .where(inArray(schema.webhookEvents.processStatus, ["pending", "paused_quota"]));
        remainingPending = Number(remRow?.count ?? 0);

        if (remainingPending === 0) {
          const [procRow] = await db
            .select({ count: sql<number>`count(*)::int` })
            .from(schema.webhookEvents)
            .where(eq(schema.webhookEvents.processStatus, "processing"));
          const inFlightCount = Number(procRow?.count ?? 0);
          if (inFlightCount > 0 && Date.now() - startedAt + 6_000 < timeBudgetMs) {
            await new Promise<void>((r) => setTimeout(r, 5_000));
            const [recheckRow] = await db
              .select({ count: sql<number>`count(*)::int` })
              .from(schema.webhookEvents)
              .where(inArray(schema.webhookEvents.processStatus, ["pending", "paused_quota"]));
            remainingPending = Number(recheckRow?.count ?? 0);
          }
        }
      } catch {
        remainingPending = Math.max(0, checked - processed - failed);
      }
    }
  } finally {
    if (lockClient) {
      await lockClient.query(`SELECT pg_advisory_unlock(${DRAIN_LOCK_KEY})`).catch(() => {});
      lockClient.release();
    }
  }

  let chainedNextHop = false;
  const shouldContinue =
    triggerNextHop &&
    remainingPending > 0 &&
    pausedQuota === 0 &&
    hop < MAX_DRAIN_HOPS &&
    (processed > 0 || hitBudget || rateLimited > 0 || failed > 0);

  if (shouldContinue) {
    const origin = resolveSelfChainOrigin(opts.chainOrigin);
    if (origin) {
      if (rateLimited > 0) {
        const remainingBudget = Math.max(0, timeBudgetMs - (Date.now() - startedAt));
        const cooldownMs = Math.min(20_000, remainingBudget);
        if (cooldownMs >= 1_000) {
          await new Promise<void>((r) => setTimeout(r, cooldownMs));
        }
      }
      chainedNextHop = await triggerNextDrainHop({
        origin,
        hop: hop + 1,
        maxEvents,
      });
    }
  }

  return {
    checked,
    processed,
    pausedQuota,
    rateLimited,
    failed,
    remainingPending,
    chainedNextHop,
  };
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
  hop?: number;
  chainOrigin?: string;
} = {}): Promise<{
  recoveredStuckIds: number[];
  drain: DrainPendingResult;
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
      drain: {
        checked: 0,
        processed: 0,
        pausedQuota: 0,
        rateLimited: 0,
        failed: 0,
        remainingPending: 0,
        chainedNextHop: false,
      },
      sheetFlush,
      syncErrors,
    };
  }

  const recovered = await recoverStuckProcessingEvents(STUCK_PROCESSING_AGE_MINUTES, false).catch((err) => {
    syncErrors.push(`recover: ${err instanceof Error ? err.message : String(err)}`);
    return { recoveredIds: [] as number[] };
  });

  const drain = await drainPendingWebhooks({
    maxEvents: options.maxEvents ?? 25,
    timeBudgetMs: 38_000,
    hop: options.hop ?? 0,
    chainOrigin: options.chainOrigin,
  });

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
      softDeleteExpiredDismissedRecords().catch((err) => {
        syncErrors.push(`dismissedExpiry: ${err instanceof Error ? err.message : String(err)}`);
      }),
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
