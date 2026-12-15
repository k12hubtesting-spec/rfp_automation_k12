import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageCrawlClient, PageCrawlHook } from "@/lib/pagecrawl/client";

const mockDbState = vi.hoisted(() => ({
  connections: [
    {
      id: 1,
      name: "Default",
      isActive: true,
      apiKeyEnc: "",
      workspaceId: "ws1",
      webhookToken: "tok_123",
    },
  ],
  watchdogState: [] as Array<Record<string, unknown>>,
  watchdogLogs: [] as Array<Record<string, unknown>>,
  lastAccepted: new Date(Date.now() - 60_000),
}));

const mockRunCatchupSync = vi.hoisted(() =>
  vi.fn(async () => ({
    sinceIso: new Date(Date.now() - 3600_000).toISOString(),
    newestPageCrawlAt: new Date().toISOString(),
    checkedPages: 3,
    checksFetched: 2,
    newChecks: 2,
    alreadyKnown: 0,
    enqueued: 2,
    processedCount: 2,
    errorsCount: 0,
  }))
);

vi.mock("@/lib/reconciliation/reconcile", () => ({
  runCatchupSync: mockRunCatchupSync,
}));

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema");
  const makeChain = (table: unknown) => {
    const chain: Record<string, unknown> = {
      from: (t: unknown) => makeChain(t),
      where: () => chain,
      orderBy: () => chain,
      limit: async () => {
        if (table === schema.pagecrawlConnections) return mockDbState.connections;
        if (table === schema.webhookAttempts) return [{ attemptedAt: mockDbState.lastAccepted }];
        if (table === schema.webhookEvents) return [{ receivedAt: mockDbState.lastAccepted }];
        if (table === schema.webhookWatchdogState) return mockDbState.watchdogState.slice(0, 1);
        if (table === schema.checkLedger) return [{ receivedAt: mockDbState.lastAccepted }];
        return [];
      },
      then: (resolve: (val: unknown) => void) => {
        if (table === schema.pagecrawlConnections) return resolve(mockDbState.connections);
        return resolve([]);
      },
    };
    return chain;
  };

  return {
    schema,
    getDb: () => ({
      select: () => makeChain(null),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => {
          if (table === schema.webhookWatchdogLogs) {
            mockDbState.watchdogLogs.push(val);
            return Promise.resolve([val]);
          }
          if (table === schema.webhookWatchdogState) {
            return {
              onConflictDoUpdate: async () => {
                mockDbState.watchdogState = [val];
                return [val];
              },
            };
          }
          return Promise.resolve([val]);
        },
      }),
      update: () => ({
        set: () => ({
          where: async () => [],
        }),
      }),
    }),
  };
});

import {
  getExpectedPublicBaseUrl,
  reconcileWatchdogStateForHost,
  runWebhookWatchdog,
} from "@/lib/pagecrawl/webhookWatchdog";

function makeFakeClient(overrides: Partial<PageCrawlClient> = {}): PageCrawlClient {
  return {
    isConfigured: true,
    listHooks: vi.fn(async (): Promise<PageCrawlHook[]> => []),
    updateHook: vi.fn(async (id, payload) => ({
      id,
      target_url: payload.target_url,
      is_active: payload.is_active ?? true,
      events: ["page.changed"],
      hook_state: "active",
      failures_count: 0,
      disabled_reason: "",
    })),
    testHook: vi.fn(async () => ({ ok: true, message: "ok" })),
    listPages: vi.fn(async () => []),
    ...overrides,
  } as unknown as PageCrawlClient;
}

describe("PageCrawl Webhook Watchdog", () => {
  beforeEach(() => {
    process.env.PUBLIC_BASE_URL = "https://my-app.ngrok-free.app";
    mockDbState.watchdogState = [];
    mockDbState.watchdogLogs = [];
    mockDbState.lastAccepted = new Date(Date.now() - 60_000);
    mockRunCatchupSync.mockClear();
  });

  it("detects an inactive hook, re-enables it when host matches, tests it, and triggers catch-up", async () => {
    const client = makeFakeClient({
      listHooks: vi.fn(async () => [
        {
          id: "hk_1",
          target_url: "https://my-app.ngrok-free.app/api/webhooks/pagecrawl/tok_123",
          is_active: false,
          events: ["page.changed"],
          hook_state: "disabled",
          failures_count: 5,
          disabled_reason: "404 Not Found",
        },
      ]),
    });

    const res = await runWebhookWatchdog({ injectedClient: client, triggerSource: "scheduled" });
    expect(res.connections).toHaveLength(1);
    const conn = res.connections[0];
    expect(conn.wasInactive).toBe(true);
    expect(conn.selfHealed).toBe(true);
    expect(conn.hookActive).toBe(true);
    expect(conn.hostMatches).toBe(true);
    expect(conn.gapRecoveredChecks).toBe(2);
    expect(client.updateHook).toHaveBeenCalledWith("hk_1", {
      target_url: "https://my-app.ngrok-free.app/api/webhooks/pagecrawl/tok_123",
      is_active: true,
    });
    expect(client.testHook).toHaveBeenCalledWith("hk_1");
    expect(mockRunCatchupSync).toHaveBeenCalledTimes(1);
    expect(mockDbState.watchdogLogs.some((l) => l.logKind === "gap_recovery" && l.checksRecovered === 2)).toBe(true);
  });

  it("raises a host_mismatch alert without auto-updating the hook URL", async () => {
    const client = makeFakeClient({
      listHooks: vi.fn(async () => [
        {
          id: "hk_2",
          target_url: "https://old-tunnel.ngrok-free.app/api/webhooks/pagecrawl/tok_123",
          is_active: false,
          events: ["page.changed"],
          hook_state: "disabled",
          failures_count: 5,
          disabled_reason: "",
        },
      ]),
    });

    const res = await runWebhookWatchdog({ injectedClient: client, triggerSource: "scheduled" });
    const conn = res.connections[0];
    expect(conn.hostMatches).toBe(false);
    expect(conn.selfHealed).toBe(false);
    expect(client.updateHook).not.toHaveBeenCalled();
    expect(conn.alerts.some((a) => a.code === "host_mismatch")).toBe(true);
    expect(conn.alerts.some((a) => a.code === "hook_inactive")).toBe(true);
  });

  it("survives PageCrawl API errors and 429s gracefully", async () => {
    const client = makeFakeClient({
      listHooks: vi.fn(async () => {
        throw new Error("PageCrawl API 429 on /hooks: Too Many Requests");
      }),
    });

    const res = await runWebhookWatchdog({ injectedClient: client, triggerSource: "scheduled" });
    expect(res.anyAlerts).toBe(true);
    expect(res.connections[0].alerts.some((a) => a.code === "watchdog_api_error")).toBe(true);
  });

  it("clears alerts after recovery when hook is active and host matches", async () => {
    const client = makeFakeClient({
      listHooks: vi.fn(async () => [
        {
          id: "hk_1",
          target_url: "https://my-app.ngrok-free.app/api/webhooks/pagecrawl/tok_123",
          is_active: true,
          events: ["page.changed"],
          hook_state: "active",
          failures_count: 0,
          disabled_reason: "",
        },
      ]),
    });

    const res = await runWebhookWatchdog({ injectedClient: client, triggerSource: "manual" });
    expect(res.anyAlerts).toBe(false);
    expect(res.connections[0].alerts).toEqual([]);
  });

  it("reconciles stale DB watchdog state against current server expected host", () => {
    const reconciled = reconcileWatchdogStateForHost(
      {
        hookExists: true,
        hookHost: "adriel-variative-compositely.ngrok-free.dev",
        expectedHost: "adriel-variative-compositely.ngrok-free.dev",
        hostMatches: true,
        alerts: [] as Array<{ code: string; severity: "error" | "warning"; message: string }>,
      },
      "rfpautomationk12.vercel.app"
    );
    expect(reconciled.expectedHost).toBe("rfpautomationk12.vercel.app");
    expect(reconciled.hostMatches).toBe(false);
    expect(reconciled.alerts?.some((a) => a.code === "host_mismatch")).toBe(true);

    const cleared = reconcileWatchdogStateForHost(
      {
        hookExists: true,
        hookHost: "rfpautomationk12.vercel.app",
        expectedHost: "adriel-variative-compositely.ngrok-free.dev",
        hostMatches: false,
        alerts: [{ code: "host_mismatch", severity: "error", message: "old mismatch" }],
      },
      "rfpautomationk12.vercel.app"
    );
    expect(cleared.expectedHost).toBe("rfpautomationk12.vercel.app");
    expect(cleared.hostMatches).toBe(true);
    expect(cleared.alerts).toEqual([]);
  });

  it("resolves APP_URL without trailing slash and falls back to request origin when unset", () => {
    const prevPublic = process.env.PUBLIC_BASE_URL;
    const prevApp = process.env.APP_URL;
    try {
      delete process.env.PUBLIC_BASE_URL;
      process.env.APP_URL = "https://rfpautomationk12.vercel.app/";
      expect(getExpectedPublicBaseUrl("http://localhost:3000")).toBe("https://rfpautomationk12.vercel.app");

      delete process.env.APP_URL;
      expect(getExpectedPublicBaseUrl("https://rfpautomationk12.vercel.app/")).toBe("https://rfpautomationk12.vercel.app");
    } finally {
      if (prevPublic === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = prevPublic;
      if (prevApp === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevApp;
    }
  });

  it("auto-updates PageCrawl webhook URL when env has a non-local public domain and hook mismatches", async () => {
    const prevPublic = process.env.PUBLIC_BASE_URL;
    const prevApp = process.env.APP_URL;
    try {
      delete process.env.PUBLIC_BASE_URL;
      process.env.APP_URL = "https://rfpautomationk12.vercel.app";

      const client = makeFakeClient({
        listHooks: vi.fn(async () => [
          {
            id: "hk_old",
            target_url: "https://adriel-variative-compositely.ngrok-free.dev/api/webhooks/pagecrawl/tok_123",
            is_active: true,
            events: ["change_detected", "error"],
            hook_state: "active",
            failures_count: 0,
            disabled_reason: "",
          },
        ]),
      });

      const res = await runWebhookWatchdog({ injectedClient: client, triggerSource: "manual" });
      const conn = res.connections[0];
      expect(client.updateHook).toHaveBeenCalledWith("hk_old", {
        target_url: "https://rfpautomationk12.vercel.app/api/webhooks/pagecrawl/tok_123",
        is_active: true,
      });
      expect(client.testHook).toHaveBeenCalledWith("hk_old");
      expect(conn.hookHost).toBe("rfpautomationk12.vercel.app");
      expect(conn.hostMatches).toBe(true);
      expect(conn.alerts.some((a) => a.code === "host_mismatch")).toBe(false);
      expect(mockDbState.watchdogLogs.some((l) => l.logKind === "url_update")).toBe(true);
    } finally {
      if (prevPublic === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = prevPublic;
      if (prevApp === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevApp;
    }
  });
});
