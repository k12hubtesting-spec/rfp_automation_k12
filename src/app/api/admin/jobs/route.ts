import { after, NextRequest, NextResponse } from "next/server";
import { desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { withDbRetry } from "@/db/retry";
import { requireAdminApi, requireMemberOrAdminApi } from "@/lib/api-auth";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";
import { runSheetSync } from "@/lib/sheets/sync";
import { runCatchupSync, runDailyReconciliation } from "@/lib/reconciliation/reconcile";
import { getDatasetStatsFromDb } from "@/lib/dataset/labelledDataset";
import { checkLedgerInvariants } from "@/lib/pagecrawl/checkLedger";
import { getGeminiLimiterStatus } from "@/lib/pipeline/geminiLimiter";
import {
  extractSafeHost,
  getExpectedPublicBaseUrl,
  getExplicitEnvPublicBaseUrl,
  isAutoSyncablePublicBaseUrl,
  reconcileWatchdogStateForHost,
  runWebhookWatchdog,
  sendWebhookTestForConnection,
  updateWebhookUrlToCurrentHost,
} from "@/lib/pagecrawl/webhookWatchdog";
import { drainPendingWebhooks, shouldProcessWebhookInline } from "@/lib/queue/serverlessWorker";
import { recoverStuckProcessingEvents } from "@/lib/queue/recovery";
import { flushPendingAssignmentsToSheet } from "@/lib/sheets/assign";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

let lastWatchdogAutoSyncAt = 0;
let watchdogAutoSyncInFlight: Promise<unknown> | null = null;

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();

  try {
    const [
      recentWebhooks,
      recentFailedWebhooks,
      recentLogs,
      recentJobRuns,
      latestReconciliationRows,
      latestSheetSyncRows,
      latestPollRows,
      latestCatchupRows,
      [newestLedger],
      webhookAttempts,
      attemptCountRows,
      [lastAccepted],
      [lastRejected],
      [recentHourStats],
      datasetStats,
      limiterStatus,
      ledgerInvariant,
      watchdogStates,
      watchdogLogs,
      unreadableSchools,
      liveUnaccountedRows,
    ] = await withDbRetry(() =>
      Promise.all([
        db
          .select({
            id: schema.webhookEvents.id,
            receivedAt: schema.webhookEvents.receivedAt,
            dedupeKey: schema.webhookEvents.dedupeKey,
            processStatus: schema.webhookEvents.processStatus,
            error: schema.webhookEvents.error,
          })
          .from(schema.webhookEvents)
          .orderBy(desc(schema.webhookEvents.receivedAt))
          .limit(30),
        Promise.resolve(
          db
            .select({
              id: schema.webhookEvents.id,
              receivedAt: schema.webhookEvents.receivedAt,
              dedupeKey: schema.webhookEvents.dedupeKey,
              processStatus: schema.webhookEvents.processStatus,
              error: schema.webhookEvents.error,
            })
            .from(schema.webhookEvents)
            .where(
              sql`${schema.webhookEvents.receivedAt} >= NOW() - INTERVAL '72 hours' AND ${notInArray(
                schema.webhookEvents.processStatus,
                ["pending", "processing", "paused_quota", "processed"]
              )}`
            )
            .orderBy(desc(schema.webhookEvents.receivedAt))
            .limit(10)
        ).catch(() => []),
        db
          .select()
          .from(schema.processingLog)
          .orderBy(desc(schema.processingLog.processedAt))
          .limit(30),
        db
          .select()
          .from(schema.jobRuns)
          .orderBy(desc(schema.jobRuns.startedAt))
          .limit(60),
        Promise.resolve(
          db
            .select()
            .from(schema.jobRuns)
            .where(eq(schema.jobRuns.jobType, "reconciliation"))
            .orderBy(desc(schema.jobRuns.startedAt))
            .limit(1)
        ).catch(() => []),
        Promise.resolve(
          db
            .select()
            .from(schema.jobRuns)
            .where(eq(schema.jobRuns.jobType, "sheet_sync"))
            .orderBy(desc(schema.jobRuns.startedAt))
            .limit(1)
        ).catch(() => []),
        Promise.resolve(
          db
            .select()
            .from(schema.jobRuns)
            .where(eq(schema.jobRuns.jobType, "poll_sync"))
            .orderBy(desc(schema.jobRuns.startedAt))
            .limit(1)
        ).catch(() => []),
        Promise.resolve(
          db
            .select()
            .from(schema.jobRuns)
            .where(eq(schema.jobRuns.jobType, "catchup_sync"))
            .orderBy(desc(schema.jobRuns.startedAt))
            .limit(1)
        ).catch(() => []),
        Promise.resolve(
          db
            .select({ receivedAt: schema.checkLedger.receivedAt })
            .from(schema.checkLedger)
            .orderBy(desc(schema.checkLedger.receivedAt))
            .limit(1)
        ).catch(() => []),
        Promise.resolve(
          db
            .select({
              id: schema.webhookAttempts.id,
              attemptedAt: schema.webhookAttempts.attemptedAt,
              connectionId: schema.webhookAttempts.connectionId,
              connectionName: schema.pagecrawlConnections.name,
              route: schema.webhookAttempts.route,
              result: schema.webhookAttempts.result,
              httpStatus: schema.webhookAttempts.httpStatus,
              reason: schema.webhookAttempts.reason,
            })
            .from(schema.webhookAttempts)
            .leftJoin(
              schema.pagecrawlConnections,
              eq(schema.webhookAttempts.connectionId, schema.pagecrawlConnections.id)
            )
            .orderBy(desc(schema.webhookAttempts.attemptedAt))
            .limit(50)
        ).catch(() => []),
        Promise.resolve(
          db
            .select({
              result: schema.webhookAttempts.result,
              count: sql<number>`count(*)::int`,
            })
            .from(schema.webhookAttempts)
            .groupBy(schema.webhookAttempts.result)
        ).catch(() => []),
        db
          .select({ receivedAt: schema.webhookEvents.receivedAt })
          .from(schema.webhookEvents)
          .orderBy(desc(schema.webhookEvents.receivedAt))
          .limit(1),
        Promise.resolve(
          db
            .select({ attemptedAt: schema.webhookAttempts.attemptedAt })
            .from(schema.webhookAttempts)
            .where(sql`${schema.webhookAttempts.result} != 'accepted'`)
            .orderBy(desc(schema.webhookAttempts.attemptedAt))
            .limit(1)
        ).catch(() => []),
        Promise.resolve(
          db
            .select({
              accepted1h: sql<number>`count(*) filter (where ${schema.webhookAttempts.result} = 'accepted')::int`,
              rejected1h: sql<number>`count(*) filter (where ${schema.webhookAttempts.result} != 'accepted')::int`,
            })
            .from(schema.webhookAttempts)
            .where(sql`${schema.webhookAttempts.attemptedAt} >= now() - interval '1 hour'`)
        ).catch(() => []),
        getDatasetStatsFromDb().catch(() => null),
        getGeminiLimiterStatus().catch(() => null),
        checkLedgerInvariants([]).catch(() => null),
        Promise.resolve(
          db
            .select({
              connectionId: schema.webhookWatchdogState.connectionId,
              connectionName: schema.pagecrawlConnections.name,
              checkedAt: schema.webhookWatchdogState.checkedAt,
              hookId: schema.webhookWatchdogState.hookId,
              hookExists: schema.webhookWatchdogState.hookExists,
              hookActive: schema.webhookWatchdogState.hookActive,
              hookHost: schema.webhookWatchdogState.hookHost,
              expectedHost: schema.webhookWatchdogState.expectedHost,
              hostMatches: schema.webhookWatchdogState.hostMatches,
              eventsSubscribed: schema.webhookWatchdogState.eventsSubscribed,
              lastPcStatus: schema.webhookWatchdogState.lastPcStatus,
              lastAcceptedWebhookAt: schema.webhookWatchdogState.lastAcceptedWebhookAt,
              lastTestAt: schema.webhookWatchdogState.lastTestAt,
              lastTestOk: schema.webhookWatchdogState.lastTestOk,
              lastTestError: schema.webhookWatchdogState.lastTestError,
              selfHealAttemptedAt: schema.webhookWatchdogState.selfHealAttemptedAt,
              selfHealResult: schema.webhookWatchdogState.selfHealResult,
              alerts: schema.webhookWatchdogState.alerts,
            })
            .from(schema.webhookWatchdogState)
            .leftJoin(
              schema.pagecrawlConnections,
              eq(schema.webhookWatchdogState.connectionId, schema.pagecrawlConnections.id)
            )
            .orderBy(schema.webhookWatchdogState.connectionId)
        ).catch(() => []),
        Promise.resolve(
          db
            .select()
            .from(schema.webhookWatchdogLogs)
            .orderBy(desc(schema.webhookWatchdogLogs.createdAt))
            .limit(30)
        ).catch(() => []),
        Promise.resolve(
          db
            .select({
              id: schema.schools.id,
              name: schema.schools.name,
              contentState: schema.schools.contentState,
              contentErrorReason: sql<string>`''`,
            })
            .from(schema.schools)
            .where(
              sql`${schema.schools.isTest} = false AND (${schema.schools.contentState} = 'unreadable' OR (${schema.schools.isProcurementPage} = true AND NOT EXISTS (SELECT 1 FROM rfps r WHERE r.school_id = ${schema.schools.id} AND r.is_baseline = true)))`
            )
            .orderBy(schema.schools.name)
            .limit(50)
        ).catch(() => []),
        Promise.resolve(
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(schema.webhookEvents)
            .where(
              sql`${schema.webhookEvents.receivedAt} >= NOW() - INTERVAL '48 hours' AND ${notInArray(
                schema.webhookEvents.processStatus,
                ["pending", "processing", "paused_quota", "processed"]
              )}`
            )
        ).catch(() => []),
      ])
    );

    const mergedWebhooks = [
      ...recentFailedWebhooks,
      ...recentWebhooks.filter((w) => !recentFailedWebhooks.some((f) => f.id === w.id)),
    ].slice(0, 40);

    const lastReconciliation =
      latestReconciliationRows[0] ?? recentJobRuns.find((r) => r.jobType === "reconciliation");
    const lastSheetSync =
      latestSheetSyncRows[0] ?? recentJobRuns.find((r) => r.jobType === "sheet_sync");
    const lastPoll =
      latestPollRows[0] ?? recentJobRuns.find((r) => r.jobType === "poll_sync");
    const lastCatchup =
      latestCatchupRows[0] ?? recentJobRuns.find((r) => r.jobType === "catchup_sync");
    const lastSuccessfulSync = recentJobRuns.find(
      (r) =>
        (r.jobType === "catchup_sync" || r.jobType === "poll_sync" || r.jobType === "reconciliation") &&
        r.status === "completed"
    );

    const attemptCounts: Record<string, number> = {};
    for (const r of attemptCountRows) {
      attemptCounts[r.result] = r.count;
    }

    const reconSummary = (lastReconciliation?.summary ?? {}) as Record<string, unknown>;
    const liveUnaccountedCount = Array.isArray(liveUnaccountedRows)
      ? Number((liveUnaccountedRows[0] as { count?: number } | undefined)?.count ?? 0)
      : Number(reconSummary.coverageUnaccounted ?? 0);
    const hiddenWithSignalCount = Number(reconSummary.hiddenWithSignalCount ?? 0);
    const coverageReasons: string[] = [];
    if (liveUnaccountedCount > 0) {
      coverageReasons.push(
        `${liveUnaccountedCount} failed or unaccounted webhook event(s) in the last 48 hours`
      );
    }
    if (hiddenWithSignalCount > 0) {
      coverageReasons.push(
        `${hiddenWithSignalCount} hidden/not-relevant record(s) matched procurement signals in last reconciliation (check Filtered-Out Records)`
      );
    }
    if (ledgerInvariant && !ledgerInvariant.ok) {
      coverageReasons.push(`Ledger invariant: ${ledgerInvariant.violations.join("; ")}`);
    } else if (reconSummary.ledgerInvariantOk === false) {
      coverageReasons.push("Last reconciliation reported a check ledger invariant mismatch");
    }
    const coverageAlert = coverageReasons.length > 0;

    const newestOurCheckAt = newestLedger?.receivedAt ? newestLedger.receivedAt.toISOString() : null;
    const syncRunsForPc = [lastPoll, lastCatchup, lastSuccessfulSync].filter(Boolean);
    let newestPageCrawlAt: string | null = null;
    for (const r of syncRunsForPc) {
      const pcIso = (r?.summary as Record<string, unknown> | undefined)?.newestPageCrawlAt;
      if (typeof pcIso === "string" && pcIso) {
        if (!newestPageCrawlAt || Date.parse(pcIso) > Date.parse(newestPageCrawlAt)) {
          newestPageCrawlAt = pcIso;
        }
      }
    }
    const lagMinutes =
      newestPageCrawlAt && newestOurCheckAt
        ? Math.max(0, Math.round((Date.parse(newestPageCrawlAt) - Date.parse(newestOurCheckAt)) / 60000))
        : null;

    const webPort = req?.nextUrl.port || process.env.PORT || process.env.APP_PORT || "3000";
    const baseUrlRaw = getExpectedPublicBaseUrl(req?.nextUrl.origin) || "http://localhost:3000";
    const currentExpectedHost = extractSafeHost(baseUrlRaw);
    let configuredUrlPort = "";
    try {
      const u = new URL(baseUrlRaw);
      configuredUrlPort = u.port || (u.protocol === "https:" ? "443" : "80");
    } catch {
      configuredUrlPort = "";
    }
    const isLocalConfigured = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(baseUrlRaw);
    const portMismatchWarning = Boolean(isLocalConfigured && configuredUrlPort && configuredUrlPort !== webPort);

    const effectiveWatchdogStates = watchdogStates.map((st) =>
      reconcileWatchdogStateForHost(st, currentExpectedHost)
    );
    const effectiveWatchdogLogs = watchdogLogs;

    const explicitEnvBase = getExplicitEnvPublicBaseUrl();
    const hasMismatchedHook = effectiveWatchdogStates.some((s) => s.hookExists && !s.hostMatches);
    if (
      hasMismatchedHook &&
      explicitEnvBase &&
      isAutoSyncablePublicBaseUrl(explicitEnvBase) &&
      Date.now() - lastWatchdogAutoSyncAt > 60_000
    ) {
      lastWatchdogAutoSyncAt = Date.now();
      try {
        after(async () => {
          try {
            if (!watchdogAutoSyncInFlight) {
              watchdogAutoSyncInFlight = runWebhookWatchdog({
                triggerSource: "manual",
                runCatchup: false,
                skipPageList: true,
                fallbackBaseUrl: baseUrlRaw,
              }).finally(() => {
                watchdogAutoSyncInFlight = null;
              });
            }
            await watchdogAutoSyncInFlight;
          } catch {
            // Non-fatal background check
          }
        });
      } catch {
        // Outside Next.js request scope
      }
    }

    return NextResponse.json({
      recentWebhooks: mergedWebhooks,
      recentLogs,
      lastReconciliation: lastReconciliation ?? null,
      lastSheetSync: lastSheetSync ?? null,
      webhookAttempts,
      attemptCounts,
      lastWebhookReceivedAt: lastAccepted?.receivedAt ?? null,
      lastWebhookRejectedAt: lastRejected?.attemptedAt ?? null,
      rejectionsWithoutAcceptLastHour:
        (recentHourStats?.rejected1h ?? 0) > 0 && (recentHourStats?.accepted1h ?? 0) === 0,
      datasetStats,
      coverageAlert,
      coverageReasons,
      ledgerInvariant,
      limiterStatus,
      watchdog: {
        states: effectiveWatchdogStates,
        logs: effectiveWatchdogLogs,
        anyAlerts: effectiveWatchdogStates.some((s) => (s.alerts ?? []).length > 0),
      },
      unreadableSchools,
      syncStatus: {
        newestOurCheckAt,
        newestPageCrawlAt,
        lagMinutes,
        lagAlert: lagMinutes !== null && lagMinutes > 30,
        lastPoll: lastPoll ?? null,
        lastCatchup: lastCatchup ?? null,
        lastSuccessfulSync: lastSuccessfulSync ?? null,
        pollIntervalMinutes: Math.max(5, Number(process.env.SYNC_POLL_MINUTES || "10") || 10),
        webPort,
        configuredUrlPort,
        portMismatchWarning,
      },
    });
  } catch (err) {
    console.error("[admin/jobs GET] Failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load jobs status" },
      { status: 500 }
    );
  }
}

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("replay"), webhookEventId: z.number().int().positive() }),
  z.object({ action: z.literal("sheet_sync") }),
  z.object({ action: z.literal("reconciliation") }),
  z.object({ action: z.literal("sync_now") }),
  z.object({ action: z.literal("process_pending") }),
  z.object({ action: z.literal("check_webhook") }),
  z.object({ action: z.literal("send_webhook_test"), connectionId: z.number().int().positive() }),
  z.object({ action: z.literal("update_webhook_url"), connectionId: z.number().int().positive() }),
]);

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const runAsync = shouldProcessWebhookInline();

  try {
    if (parsed.data.action === "replay") {
      const result = await processWebhookEvent(parsed.data.webhookEventId);
      return NextResponse.json({ ok: true, result });
    }
    if (parsed.data.action === "sheet_sync") {
      if (runAsync) {
        try {
          after(async () => {
            await runSheetSync().catch((err) => console.error("[jobs] sheet_sync failed:", err));
          });
          return NextResponse.json({
            ok: true,
            background: true,
            result: { message: "Sheet sync started in background." },
          });
        } catch {
          // fallback if outside request scope
        }
      }
      const result = await runSheetSync();
      return NextResponse.json({ ok: true, result });
    }
    if (parsed.data.action === "sync_now") {
      if (runAsync) {
        try {
          after(async () => {
            await runCatchupSync({ jobType: "catchup_sync" }).catch((err) =>
              console.error("[jobs] sync_now failed:", err)
            );
          });
          return NextResponse.json({
            ok: true,
            background: true,
            result: { message: "Catch-up sync started in background — refreshing shortly." },
          });
        } catch {
          // fallback if outside request scope
        }
      }
      const result = await runCatchupSync({ jobType: "catchup_sync" });
      return NextResponse.json({ ok: true, result });
    }
    if (parsed.data.action === "process_pending") {
      const origin = req.nextUrl.origin;
      if (runAsync) {
        try {
          after(async () => {
            try {
              await drainPendingWebhooks({
                maxEvents: 25,
                timeBudgetMs: 38_000,
                chainOrigin: origin,
              });
              await flushPendingAssignmentsToSheet({ includeFailed: false });
            } catch (err) {
              console.error("[jobs] process_pending failed:", err);
            }
          });
          return NextResponse.json({
            ok: true,
            background: true,
            result: { message: "Processing pending events in background — refreshing shortly." },
          });
        } catch {
          // fallback if outside request scope
        }
      }
      const recovered = await recoverStuckProcessingEvents(2, false);
      const drain = await drainPendingWebhooks({
        maxEvents: 25,
        timeBudgetMs: 38_000,
        chainOrigin: origin,
      });
      const sheetFlush = await flushPendingAssignmentsToSheet({ includeFailed: false }).catch(
        (err) => ({
          written: 0,
          failed: 0,
          skipped: false,
          reason: err instanceof Error ? err.message : String(err),
        })
      );
      return NextResponse.json({
        ok: true,
        result: { recoveredIds: recovered.recoveredIds, drain, sheetFlush },
      });
    }
    if (parsed.data.action === "check_webhook") {
      const result = await runWebhookWatchdog({
        triggerSource: "manual",
        runCatchup: false,
        skipPageList: true,
        fallbackBaseUrl: req.nextUrl.origin,
      });
      if (runAsync) {
        try {
          after(async () => {
            await runWebhookWatchdog({
              triggerSource: "manual",
              runCatchup: true,
              fallbackBaseUrl: req.nextUrl.origin,
            }).catch(() => null);
          });
        } catch {
          // ignore
        }
      }
      return NextResponse.json({ ok: true, result });
    }
    if (parsed.data.action === "send_webhook_test") {
      const result = await sendWebhookTestForConnection(parsed.data.connectionId);
      return NextResponse.json({ ok: result.ok, result });
    }
    if (parsed.data.action === "update_webhook_url") {
      const result = await updateWebhookUrlToCurrentHost(
        parsed.data.connectionId,
        undefined,
        req.nextUrl.origin,
        { deferTest: runAsync }
      );
      if (runAsync && result.ok) {
        const connectionId = parsed.data.connectionId;
        try {
          after(async () => {
            await sendWebhookTestForConnection(connectionId).catch(() => null);
          });
        } catch {
          // ignore
        }
      }
      return NextResponse.json({ ok: result.ok, result });
    }
    if (runAsync) {
      try {
        after(async () => {
          await runDailyReconciliation().catch((err) =>
            console.error("[jobs] reconciliation failed:", err)
          );
        });
        return NextResponse.json({
          ok: true,
          background: true,
          result: { message: "Daily reconciliation started in background." },
        });
      } catch {
        // fallback if outside request scope
      }
    }
    const result = await runDailyReconciliation();
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Job action failed" },
      { status: 500 }
    );
  }
}
