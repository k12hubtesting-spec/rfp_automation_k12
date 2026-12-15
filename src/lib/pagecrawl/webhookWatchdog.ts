import { desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { WatchdogAlert } from "@/db/schema";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient, type PageCrawlHook } from "@/lib/pagecrawl/client";
import { runCatchupSync } from "@/lib/reconciliation/reconcile";

export function extractSafeHost(urlStr: string): string {
  const raw = (urlStr || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return "";
  }
}

export function getExplicitEnvPublicBaseUrl(): string {
  return (process.env.PUBLIC_BASE_URL || process.env.APP_URL || "").trim().replace(/\/+$/, "");
}

export function isAutoSyncablePublicBaseUrl(urlStr: string): boolean {
  const host = extractSafeHost(urlStr);
  if (!host) return false;
  const hostname = host.split(":")[0] ?? "";
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "0.0.0.0" ||
    hostname === "::1" ||
    hostname === "[::1]"
  ) {
    return false;
  }
  if (
    hostname.endsWith(".ngrok-free.dev") ||
    hostname.endsWith(".ngrok-free.app") ||
    hostname.endsWith(".ngrok.io") ||
    hostname.endsWith(".ngrok.app")
  ) {
    return false;
  }
  return true;
}

export function getExpectedPublicBaseUrl(fallbackBaseUrl?: string): string {
  const envUrl = getExplicitEnvPublicBaseUrl();
  if (envUrl) return envUrl;
  return (fallbackBaseUrl || "").trim().replace(/\/+$/, "");
}

export function getExpectedPublicHost(fallbackBaseUrl?: string): string {
  return extractSafeHost(getExpectedPublicBaseUrl(fallbackBaseUrl));
}

/**
 * Reconciles a persisted watchdog state row against the current server's expected host
 * so stale DB state from another environment (e.g. local worker) doesn't hide a host mismatch.
 */
export function reconcileWatchdogStateForHost<
  T extends {
    hookExists: boolean;
    hookHost: string;
    expectedHost: string;
    hostMatches: boolean;
    alerts: WatchdogAlert[] | null;
  },
>(state: T, currentExpectedHost: string): T {
  const effectiveExpectedHost = currentExpectedHost || state.expectedHost;
  const effectiveHostMatches = state.hookExists
    ? Boolean(state.hookHost && effectiveExpectedHost && state.hookHost === effectiveExpectedHost)
    : state.hostMatches;
  const filteredAlerts = (state.alerts ?? []).filter((a) => a.code !== "host_mismatch");
  const effectiveAlerts: WatchdogAlert[] =
    state.hookExists && effectiveExpectedHost && state.hookHost && !effectiveHostMatches
      ? [
        {
          code: "host_mismatch",
          severity: "error",
          message: `Webhook host (${state.hookHost}) does not match current app host (${effectiveExpectedHost}).`,
        },
        ...filteredAlerts,
      ]
      : filteredAlerts;

  return {
    ...state,
    expectedHost: effectiveExpectedHost,
    hostMatches: effectiveHostMatches,
    alerts: effectiveAlerts,
  };
}

export interface ConnectionWatchdogResult {
  connectionId: number;
  connectionName: string;
  hookExists: boolean;
  hookId: string;
  hookActive: boolean;
  wasInactive: boolean;
  hookHost: string;
  expectedHost: string;
  hostMatches: boolean;
  eventsSubscribed: string[];
  lastPcStatus: string;
  lastAcceptedWebhookAt: string | null;
  selfHealed: boolean;
  selfHealResult: string;
  alerts: WatchdogAlert[];
  gapRecoveredChecks: number;
  error?: string;
}

export interface WatchdogRunResult {
  checkedAt: string;
  connections: ConnectionWatchdogResult[];
  anyAlerts: boolean;
  lagMinutes: number | null;
}

async function getConnectionClient(conn: typeof schema.pagecrawlConnections.$inferSelect): Promise<PageCrawlClient | null> {
  const apiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : process.env.PAGECRAWL_API_KEY ?? "";
  const workspaceId = conn.workspaceId || process.env.PAGECRAWL_WORKSPACE_ID || "";
  const client = new PageCrawlClient({ apiKey, workspaceId });
  return client.isConfigured ? client : null;
}

function pickRelevantHook(hooks: PageCrawlHook[], expectedHost: string): PageCrawlHook | null {
  if (hooks.length === 0) return null;
  if (expectedHost) {
    const byHost = hooks.find((h) => extractSafeHost(h.target_url) === expectedHost);
    if (byHost) return byHost;
  }
  const byPath = hooks.find((h) => /\/api\/webhooks\/pagecrawl/i.test(h.target_url));
  return byPath ?? hooks[0];
}

export async function runWebhookWatchdog(options: {
  injectedClient?: PageCrawlClient;
  staleHoursThreshold?: number;
  runCatchup?: boolean;
  skipPageList?: boolean;
  triggerSource?: "startup" | "scheduled" | "manual";
  fallbackBaseUrl?: string;
} = {}): Promise<WatchdogRunResult> {
  const db = getDb();
  const staleHours = options.staleHoursThreshold ?? Number(process.env.WEBHOOK_STALE_HOURS || "3");
  const expectedHost = getExpectedPublicHost(options.fallbackBaseUrl);
  const now = new Date();

  const conns = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.isActive, true));

  const results: ConnectionWatchdogResult[] = [];
  let maxLagMinutes: number | null = null;

  for (const conn of conns) {
    const client = options.injectedClient ?? (await getConnectionClient(conn));
    const alerts: WatchdogAlert[] = [];

    // Fetch last accepted timestamp and previous watchdog state in parallel
    let lastAccepted: Date | null = null;
    const [attResult, evResult, prevStateResult] = await Promise.all([
      db
        .select({ attemptedAt: schema.webhookAttempts.attemptedAt })
        .from(schema.webhookAttempts)
        .where(
          sql`${schema.webhookAttempts.connectionId} = ${conn.id} AND ${schema.webhookAttempts.result} = 'accepted'`
        )
        .orderBy(desc(schema.webhookAttempts.attemptedAt))
        .limit(1)
        .catch(() => []),
      db
        .select({ receivedAt: schema.webhookEvents.receivedAt })
        .from(schema.webhookEvents)
        .where(
          sql`${schema.webhookEvents.connectionId} = ${conn.id} AND (${schema.webhookEvents.headers} ? 'x-pagecrawl-signature' OR ${schema.webhookEvents.headers} ? 'X-PageCrawl-Signature')`
        )
        .orderBy(desc(schema.webhookEvents.receivedAt))
        .limit(1)
        .catch(() => []),
      db
        .select()
        .from(schema.webhookWatchdogState)
        .where(eq(schema.webhookWatchdogState.connectionId, conn.id))
        .limit(1)
        .catch(() => []),
    ]);
    if (attResult[0]?.attemptedAt) lastAccepted = attResult[0].attemptedAt;
    else if (evResult[0]?.receivedAt) lastAccepted = evResult[0].receivedAt;
    const prevState = prevStateResult[0];

    let hookExists = false;
    let hookId = "";
    let hookActive = false;
    let wasInactive = false;
    let wasHostMismatched = false;
    let hookHost = "";
    let hostMatches = false;
    let eventsSubscribed: string[] = [];
    let lastPcStatus = "";
    let selfHealed = false;
    let selfHealResult = "";
    let lastTestOk = prevState?.lastTestOk ?? null;
    let lastTestAt = prevState?.lastTestAt ?? null;
    let lastTestError = prevState?.lastTestError ?? "";
    let gapRecoveredChecks = 0;
    let errorMsg: string | undefined;

    if (!client) {
      alerts.push({
        code: "no_api_key",
        severity: "error",
        message: "PageCrawl API key is not configured for this connection.",
      });
    } else {
      try {
        const hooks = await client.listHooks();
        const hook = pickRelevantHook(hooks, expectedHost);

        if (!hook) {
          alerts.push({
            code: "hook_missing",
            severity: "error",
            message: "No webhook hook is configured in PageCrawl for this connection.",
          });
        } else {
          hookExists = true;
          hookId = hook.id;
          hookActive = hook.is_active;
          wasInactive = !hook.is_active;
          hookHost = extractSafeHost(hook.target_url);
          hostMatches = Boolean(hookHost && expectedHost && hookHost === expectedHost);
          wasHostMismatched = Boolean(expectedHost && hookHost && !hostMatches);
          eventsSubscribed = hook.events ?? [];
          lastPcStatus = hook.disabled_reason
            ? `${hook.hook_state} (${hook.disabled_reason})`
            : hook.hook_state;

          // Auto-sync PageCrawl webhook URL when an explicit non-local, non-ngrok env URL is configured
          const explicitEnvBaseUrl = getExplicitEnvPublicBaseUrl();
          if (
            wasHostMismatched &&
            explicitEnvBaseUrl &&
            isAutoSyncablePublicBaseUrl(explicitEnvBaseUrl) &&
            extractSafeHost(explicitEnvBaseUrl) === expectedHost
          ) {
            const targetUrl = conn.webhookToken
              ? `${explicitEnvBaseUrl}/api/webhooks/pagecrawl/${conn.webhookToken}`
              : `${explicitEnvBaseUrl}/api/webhooks/pagecrawl`;
            try {
              await client.updateHook(hook.id, { target_url: targetUrl, is_active: true });
              const testRes = await client.testHook(hook.id);
              lastTestAt = new Date();
              lastTestOk = testRes.ok;
              lastTestError = testRes.ok ? "" : testRes.message;
              hookHost = expectedHost;
              hostMatches = true;
              hookActive = true;
              selfHealed = true;
              selfHealResult = `Auto-updated webhook target host to ${expectedHost} from env and enabled hook (test: ${testRes.ok ? "ok" : testRes.message}).`;

              await db.insert(schema.webhookWatchdogLogs).values({
                connectionId: conn.id,
                logKind: "url_update",
                severity: testRes.ok ? "info" : "warning",
                message: selfHealResult,
              });
            } catch (urlErr) {
              selfHealResult = `Auto URL update failed: ${urlErr instanceof Error ? urlErr.message : String(urlErr)}`;
              await db.insert(schema.webhookWatchdogLogs).values({
                connectionId: conn.id,
                logKind: "url_update",
                severity: "error",
                message: selfHealResult,
              });
            }
          }

          // Self-healing: only re-enable if inactive AND host matches current public host
          if (!hookActive && hostMatches && hook.target_url) {
            try {
              await client.updateHook(hook.id, {
                target_url: hook.target_url,
                is_active: true,
              });
              const testRes = await client.testHook(hook.id);
              lastTestAt = new Date();
              lastTestOk = testRes.ok;
              lastTestError = testRes.ok ? "" : testRes.message;
              hookActive = true;
              selfHealed = true;
              selfHealResult = testRes.ok
                ? "Re-enabled inactive hook and test succeeded."
                : `Re-enabled inactive hook, but test failed: ${testRes.message}`;

              await db.insert(schema.webhookWatchdogLogs).values({
                connectionId: conn.id,
                logKind: "self_heal",
                severity: testRes.ok ? "info" : "warning",
                message: selfHealResult,
              });
            } catch (healErr) {
              selfHealResult = `Auto re-enable failed: ${healErr instanceof Error ? healErr.message : String(healErr)}`;
              await db.insert(schema.webhookWatchdogLogs).values({
                connectionId: conn.id,
                logKind: "self_heal",
                severity: "error",
                message: selfHealResult,
              });
            }
          }

          if (!hookActive) {
            alerts.push({
              code: "hook_inactive",
              severity: "error",
              message: `PageCrawl webhook is inactive (${lastPcStatus || "disabled"}).`,
            });
          }

          if (expectedHost && hookHost && !hostMatches) {
            alerts.push({
              code: "host_mismatch",
              severity: "error",
              message: `Webhook host (${hookHost}) does not match current app host (${expectedHost}).`,
            });
          }
        }

        // Check if PageCrawl has recent changes while no live webhook arrived in N hours
        let newestPcMs = 0;
        let newestLedger: { receivedAt: Date } | undefined;
        if (!options.skipPageList) {
          const [pages, ledgerRows] = await Promise.all([
            client.listPages().catch(() => []),
            db
              .select({ receivedAt: schema.checkLedger.receivedAt })
              .from(schema.checkLedger)
              .orderBy(desc(schema.checkLedger.receivedAt))
              .limit(1),
          ]);
          newestLedger = ledgerRows[0];
          for (const p of pages) {
            if (p.last_changed_at) {
              const t = Date.parse(p.last_changed_at);
              if (Number.isFinite(t) && t > newestPcMs) newestPcMs = t;
            }
          }
        } else {
          const [ledgerRow] = await db
            .select({ receivedAt: schema.checkLedger.receivedAt })
            .from(schema.checkLedger)
            .orderBy(desc(schema.checkLedger.receivedAt))
            .limit(1);
          newestLedger = ledgerRow;
        }

        if (newestPcMs > 0) {
          const ourNewestMs = newestLedger?.receivedAt?.getTime() ?? 0;
          const lagMin = ourNewestMs > 0 ? Math.max(0, Math.round((newestPcMs - ourNewestMs) / 60000)) : null;
          if (lagMin !== null && (maxLagMinutes === null || lagMin > maxLagMinutes)) {
            maxLagMinutes = lagMin;
          }

          const pcHasRecentChanges = now.getTime() - newestPcMs <= staleHours * 3600_000;
          const webhookStale =
            !lastAccepted || now.getTime() - lastAccepted.getTime() > staleHours * 3600_000;
          if (pcHasRecentChanges && webhookStale) {
            alerts.push({
              code: "no_recent_webhook",
              severity: "warning",
              message: `No live webhook accepted in the last ${staleHours}h while PageCrawl reported changes.`,
            });
          }
        }

        if (lastTestOk === false) {
          alerts.push({
            code: "test_failed",
            severity: "warning",
            message: `Last webhook test failed: ${lastTestError || "unknown error"}`,
          });
        }

        // Outage catch-up: run full-gap catchup whenever webhook was inactive or host mismatched
        const shouldRunOutageCatchup =
        options.runCatchup !== false && (wasInactive || wasHostMismatched);
        if (shouldRunOutageCatchup) {
          const gapStartAt = lastAccepted ?? newestLedger?.receivedAt ?? new Date(now.getTime() - 48 * 3600_000);
          const syncRes = await runCatchupSync({
            injectedClient: options.injectedClient,
            jobType: "catchup_sync",
          });
          gapRecoveredChecks = syncRes.newChecks;
          await db.insert(schema.webhookWatchdogLogs).values({
            connectionId: conn.id,
            logKind: "gap_recovery",
            severity: "info",
            message: `Outage catch-up recovered ${syncRes.newChecks} new check(s) (${syncRes.checksFetched} fetched).`,
            gapStartAt,
            gapEndAt: now,
            checksRecovered: syncRes.newChecks,
          });
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        alerts.push({
          code: "watchdog_api_error",
          severity: "warning",
          message: `Watchdog could not reach PageCrawl hooks API: ${errorMsg.slice(0, 180)}`,
        });
      }
    }

    if (alerts.length > 0) {
      await db.insert(schema.webhookWatchdogLogs).values({
        connectionId: conn.id,
        logKind: "alert",
        severity: alerts.some((a) => a.severity === "error") ? "error" : "warning",
        message: alerts.map((a) => a.message).join(" | "),
      });
    }

    await db
      .insert(schema.webhookWatchdogState)
      .values({
        connectionId: conn.id,
        checkedAt: now,
        hookId,
        hookExists,
        hookActive,
        hookHost,
        expectedHost,
        hostMatches,
        eventsSubscribed,
        lastPcStatus,
        lastAcceptedWebhookAt: lastAccepted,
        lastTestAt,
        lastTestOk,
        lastTestError,
        selfHealAttemptedAt: selfHealed ? now : prevState?.selfHealAttemptedAt ?? null,
        selfHealResult: selfHealResult || prevState?.selfHealResult || "",
        alerts,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.webhookWatchdogState.connectionId,
        set: {
          checkedAt: now,
          hookId,
          hookExists,
          hookActive,
          hookHost,
          expectedHost,
          hostMatches,
          eventsSubscribed,
          lastPcStatus,
          lastAcceptedWebhookAt: lastAccepted,
          lastTestAt,
          lastTestOk,
          lastTestError,
          selfHealAttemptedAt: selfHealed ? now : prevState?.selfHealAttemptedAt ?? null,
          selfHealResult: selfHealResult || prevState?.selfHealResult || "",
          alerts,
          updatedAt: now,
        },
      });

    results.push({
      connectionId: conn.id,
      connectionName: conn.name,
      hookExists,
      hookId,
      hookActive,
      wasInactive,
      hookHost,
      expectedHost,
      hostMatches,
      eventsSubscribed,
      lastPcStatus,
      lastAcceptedWebhookAt: lastAccepted ? lastAccepted.toISOString() : null,
      selfHealed,
      selfHealResult,
      alerts,
      gapRecoveredChecks,
      error: errorMsg,
    });
  }

  return {
    checkedAt: now.toISOString(),
    connections: results,
    anyAlerts: results.some((r) => r.alerts.length > 0),
    lagMinutes: maxLagMinutes,
  };
}

export async function sendWebhookTestForConnection(
  connectionId: number,
  injectedClient?: PageCrawlClient
): Promise<{ ok: boolean; message: string }> {
  const db = getDb();
  const [conn] = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.id, connectionId))
    .limit(1);
  if (!conn) return { ok: false, message: "Connection not found" };

  const client = injectedClient ?? (await getConnectionClient(conn));
  if (!client) return { ok: false, message: "PageCrawl API key not configured" };

  const hooks = await client.listHooks();
  const hook = pickRelevantHook(hooks, getExpectedPublicHost());
  if (!hook) return { ok: false, message: "No PageCrawl hook found for this connection" };

  const res = await client.testHook(hook.id);
  const now = new Date();
  await db
    .update(schema.webhookWatchdogState)
    .set({
      lastTestAt: now,
      lastTestOk: res.ok,
      lastTestError: res.ok ? "" : res.message,
      updatedAt: now,
    })
    .where(eq(schema.webhookWatchdogState.connectionId, connectionId));

  await db.insert(schema.webhookWatchdogLogs).values({
    connectionId,
    logKind: "test",
    severity: res.ok ? "info" : "error",
    message: res.ok ? "Manual webhook test succeeded." : `Manual webhook test failed: ${res.message}`,
  });

  return res;
}

export async function updateWebhookUrlToCurrentHost(
  connectionId: number,
  injectedClient?: PageCrawlClient,
  fallbackBaseUrl?: string,
  options: { deferTest?: boolean } = {}
): Promise<{ ok: boolean; message: string; host?: string }> {
  const db = getDb();
  const baseUrl = getExpectedPublicBaseUrl(fallbackBaseUrl);
  const expectedHost = extractSafeHost(baseUrl);
  if (!baseUrl || !expectedHost) {
    return { ok: false, message: "PUBLIC_BASE_URL or APP_URL is not configured with a valid host." };
  }

  const [conn] = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.id, connectionId))
    .limit(1);
  if (!conn) return { ok: false, message: "Connection not found" };

  const client = injectedClient ?? (await getConnectionClient(conn));
  if (!client) return { ok: false, message: "PageCrawl API key not configured" };

  const hooks = await client.listHooks();
  const hook = pickRelevantHook(hooks, expectedHost);
  if (!hook) return { ok: false, message: "No PageCrawl hook found for this connection" };

  const targetUrl = `${baseUrl}/api/webhooks/pagecrawl/${conn.webhookToken}`;
  await client.updateHook(hook.id, { target_url: targetUrl, is_active: true });

  const now = new Date();
  let testRes: { ok: boolean; message: string } | null = null;
  if (!options.deferTest) {
    testRes = await client.testHook(hook.id);
  }

  const alerts: WatchdogAlert[] =
    testRes && !testRes.ok
      ? [{ code: "test_failed", severity: "warning", message: `Last webhook test failed: ${testRes.message}` }]
      : [];

  await Promise.all([
    db.insert(schema.webhookWatchdogLogs).values({
      connectionId,
      logKind: "url_update",
      severity: !testRes || testRes.ok ? "info" : "warning",
      message: testRes
        ? `Updated webhook target host to ${expectedHost} and enabled hook (test: ${testRes.ok ? "ok" : testRes.message}).`
        : `Updated webhook target host to ${expectedHost} and enabled hook (live test queued).`,
    }),
    db
      .insert(schema.webhookWatchdogState)
      .values({
        connectionId,
        checkedAt: now,
        hookId: hook.id,
        hookExists: true,
        hookActive: true,
        hookHost: expectedHost,
        expectedHost,
        hostMatches: true,
        eventsSubscribed: hook.events ?? [],
        lastPcStatus: "active",
        ...(testRes
          ? {
              lastTestAt: now,
              lastTestOk: testRes.ok,
              lastTestError: testRes.ok ? "" : testRes.message,
            }
          : {}),
        alerts,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.webhookWatchdogState.connectionId,
        set: {
          checkedAt: now,
          hookId: hook.id,
          hookExists: true,
          hookActive: true,
          hookHost: expectedHost,
          expectedHost,
          hostMatches: true,
          eventsSubscribed: hook.events ?? [],
          lastPcStatus: "active",
          ...(testRes
            ? {
                lastTestAt: now,
                lastTestOk: testRes.ok,
                lastTestError: testRes.ok ? "" : testRes.message,
              }
            : {}),
          alerts,
          updatedAt: now,
        },
      }),
  ]);

  return {
    ok: true,
    host: expectedHost,
    message: testRes
      ? `Webhook host updated to ${expectedHost} and enabled (test: ${testRes.ok ? "ok" : testRes.message}).`
      : `Webhook host updated to ${expectedHost} and enabled; live test running in background.`,
  };
}
