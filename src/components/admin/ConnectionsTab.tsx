"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Copy, Download, Loader2, Plus, RefreshCw } from "lucide-react";
import { PasswordInput } from "@/components/PasswordInput";
import { formatIstDate } from "@/lib/formatDate";
import { formatWorkspaceConnectionLabel } from "@/lib/workspace/labels";
import {
  type AdminTabActionHelpers,
  type ConnectionRow,
  type UserRow,
  readApiJson,
} from "./types";

interface ConnectionsTabProps extends AdminTabActionHelpers {
  connections: ConnectionRow[];
  users: UserRow[];
}

export function ConnectionsTab({
  connections,
  users,
  isActionBusy,
  runAction,
  setMessage,
  reload,
}: ConnectionsTabProps) {
  const [connName, setConnName] = useState("");
  const [connOwnerId, setConnOwnerId] = useState("");
  const [connApiKey, setConnApiKey] = useState("");
  const [connWorkspaceId, setConnWorkspaceId] = useState("");
  const [connWebhookSecret, setConnWebhookSecret] = useState("");
  const [secretDrafts, setSecretDrafts] = useState<Record<number, string>>({});
  const [workspaceDrafts, setWorkspaceDrafts] = useState<Record<number, string>>({});
  const [apiKeyDrafts, setApiKeyDrafts] = useState<Record<number, string>>({});
  const [workspaces, setWorkspaces] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    if (!connOwnerId && users[0]?.id) {
      setConnOwnerId(String(users[0].id));
    }
  }, [connOwnerId, users]);

  function lookupWorkspaces() {
    if (!connApiKey.trim()) {
      setMessage("Enter an API key first to list its workspaces.", true);
      return;
    }
    void runAction("lookup_workspaces", async () => {
      const res = await fetch("/api/admin/connections/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: connApiKey.trim() }),
      });
      const json = await readApiJson(res);
      if (!res.ok) {
        throw new Error(typeof json.error === "string" ? json.error : `HTTP ${res.status}`);
      }
      const list = Array.isArray(json.workspaces)
        ? (json.workspaces as Array<{ id: string; name: string }>)
        : [];
      setWorkspaces(list);
      setMessage(`Found ${list.length} workspace(s).`);
    });
  }

  function createConnection(e: React.FormEvent) {
    e.preventDefault();
    void runAction("create_connection", async () => {
      setMessage("");
      const res = await fetch("/api/admin/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: connName,
          ownerUserId: Number(connOwnerId),
          apiKey: connApiKey,
          workspaceId: connWorkspaceId,
          webhookSecret: connWebhookSecret,
        }),
      });
      const json = await readApiJson(res);
      if (!res.ok) {
        throw new Error(
          typeof json.error === "string"
            ? json.error
            : JSON.stringify(json.error || `HTTP ${res.status}`)
        );
      }
      setConnName("");
      setConnApiKey("");
      setConnWorkspaceId("");
      setConnWebhookSecret("");
      setMessage(
        `Created connection "${(json.connection as { name?: string } | undefined)?.name ?? ""}"`
      );
      reload();
    });
  }

  function updateWebhookSecret(id: number) {
    const newSecret = (secretDrafts[id] ?? "").trim();
    if (!newSecret) return;
    void runAction(`update_secret_${id}`, async () => {
      setMessage("");
      const res = await fetch(`/api/admin/connections/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ webhookSecret: newSecret }),
      });
      if (res.ok) {
        setSecretDrafts((prev) => ({ ...prev, [id]: "" }));
        setMessage(`Updated webhook secret for connection #${id}`);
        reload();
      } else {
        const j = await readApiJson(res);
        setMessage(
          typeof j.error === "string"
            ? j.error
            : `Failed to update webhook secret for connection #${id}`,
          true
        );
      }
    });
  }

  function updateConnectionCredentials(id: number) {
    const newWs = (workspaceDrafts[id] ?? "").trim();
    const newApiKey = (apiKeyDrafts[id] ?? "").trim();
    if (!newWs && !newApiKey) return;
    void runAction(`update_creds_${id}`, async () => {
      setMessage("");
      const payload: Record<string, string> = {};
      if (newWs) payload.workspaceId = newWs;
      if (newApiKey) payload.apiKey = newApiKey;
      const res = await fetch(`/api/admin/connections/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await readApiJson(res);
      if (res.ok) {
        setWorkspaceDrafts((prev) => ({ ...prev, [id]: "" }));
        setApiKeyDrafts((prev) => ({ ...prev, [id]: "" }));
        setMessage(`Updated credentials for connection #${id} (Workspace: ${String(j.workspaceId ?? newWs)})`);
        reload();
      } else {
        setMessage(
          typeof j.error === "string"
            ? j.error
            : `Failed to update credentials for connection #${id}`,
          true
        );
      }
    });
  }

  function syncConnectionFromEnv(id: number) {
    void runAction(`sync_env_${id}`, async () => {
      setMessage("");
      const res = await fetch(`/api/admin/connections/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ syncFromEnv: true }),
      });
      const j = await readApiJson(res);
      if (res.ok) {
        setMessage(`Synced connection #${id} from environment (Workspace: ${String(j.workspaceId ?? "default")})`);
        reload();
      } else {
        setMessage(
          typeof j.error === "string"
            ? j.error
            : `Failed to sync connection #${id} from environment`,
          true
        );
      }
    });
  }

  function testConnection(id: number) {
    void runAction(`test_conn_${id}`, async () => {
      setMessage("");
      const res = await fetch(`/api/admin/connections/${id}/test`, { method: "POST" });
      const json = await readApiJson(res);
      if (!res.ok || !json.ok) {
        setMessage(
          `Connection #${id} failed: ${String(json.error || `HTTP ${res.status}`)}`,
          true
        );
      } else {
        setMessage(
          `Connection #${id} OK! PageCrawl returned ${String(json.pageCount ?? 0)} page(s).`
        );
      }
    });
  }

  function importConnection(id: number) {
    void runAction(`import_conn_${id}`, async () => {
      setMessage(`Importing pages for connection #${id}...`);
      const res = await fetch(`/api/admin/connections/${id}/import`, { method: "POST" });
      const json = await readApiJson(res);
      if (!res.ok || !json.ok) {
        setMessage(`Import failed: ${String(json.error || `HTTP ${res.status}`)}`, true);
      } else {
        const summary = (json.summary ?? {}) as Record<string, unknown>;
        setMessage(
          `Import complete: ${String(summary.pagesReturned ?? 0)} returned, ${String(summary.newlyAdded ?? 0)} added, ${String(summary.updated ?? 0)} updated, ${String(summary.errors ?? 0)} errors.`
        );
      }
      reload();
    });
  }

  function syncMappedWorkspaces() {
    void runAction("sync_workspaces", async () => {
      setMessage("Step 1/2: Registering & mapping PageCrawl workspaces...");
      const syncRes = await fetch("/api/admin/workspaces/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ importPages: false }),
      });
      const syncJson = await readApiJson(syncRes);
      if (!syncRes.ok || syncJson.ok === false) {
        throw new Error(typeof syncJson.error === "string" ? syncJson.error : `HTTP ${syncRes.status}`);
      }
      const synced = Array.isArray(syncJson.synced)
        ? (syncJson.synced as Array<{
            connectionId: number;
            workspaceName: string;
            mappedAssigneeName: string;
          }>)
        : [];
      reload();

      const importResults: string[] = [];
      const importFailures: string[] = [];
      for (let i = 0; i < synced.length; i++) {
        const item = synced[i]!;
        setMessage(
          `Step 2/2: Importing "${item.workspaceName}" (${i + 1}/${synced.length})...`
        );
        try {
          const impRes = await fetch(`/api/admin/connections/${item.connectionId}/import`, {
            method: "POST",
          });
          const impJson = await readApiJson(impRes);
          if (!impRes.ok || impJson.ok === false) {
            importFailures.push(
              `${item.workspaceName}: ${String(impJson.error || `HTTP ${impRes.status}`)}`
            );
          } else {
            const sum = (impJson.summary ?? {}) as { pagesReturned?: number };
            importResults.push(
              `${item.workspaceName} → ${item.mappedAssigneeName} (${sum.pagesReturned ?? 0} pages)`
            );
          }
        } catch (err) {
          importFailures.push(
            `${item.workspaceName}: ${err instanceof Error ? err.message : "Failed"}`
          );
        }
      }

      reload();
      if (importFailures.length > 0) {
        setMessage(
          `Workspaces synced (${importResults.length}/${synced.length} imported). Errors: ${importFailures.join("; ")}`,
          true
        );
      } else if (importResults.length > 0) {
        setMessage(`Synced ${synced.length} workspace(s): ${importResults.join(", ")}`);
      } else {
        setMessage("Workspace sync finished.");
      }
    });
  }

  return (
    <div className="space-y-5">
      <div className="bg-sky-50/70 border border-sky-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">
            Sync PageCrawl Workspaces & User Website Allocations
          </div>
          <div className="text-xs text-slate-600 mt-0.5">
            Fetches all PageCrawl workspaces, imports tracked school links, and allocates them to{" "}
            <span className="font-medium">
              Akshay/Mehil → Vansh, Daksh/Pratham → Daksh, Manan/Priyansh → Priyansh
            </span>{" "}
            (preserving existing RFPs).
          </div>
        </div>
        <button
          type="button"
          disabled={isActionBusy("sync_workspaces")}
          onClick={syncMappedWorkspaces}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
        >
          {isActionBusy("sync_workspaces") ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          {isActionBusy("sync_workspaces") ? "Syncing Workspaces..." : "Sync All Workspaces"}
        </button>
      </div>

      <form
        onSubmit={createConnection}
        className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-3"
      >
        <div className="font-semibold text-sm text-slate-900">Add PageCrawl Connection</div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            required
            value={connName}
            onChange={(e) => setConnName(e.target.value)}
            placeholder="Connection Name (e.g. Heet PageCrawl)"
            className="px-3 py-2 border border-slate-300 rounded-md text-sm"
          />
          <select
            required
            value={connOwnerId}
            onChange={(e) => setConnOwnerId(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md text-sm"
          >
            {users.map((u) => (
              <option key={u.id} value={String(u.id)}>
                {u.email} ({u.role})
              </option>
            ))}
          </select>
          <PasswordInput
            value={connApiKey}
            onChange={(e) => setConnApiKey(e.target.value)}
            placeholder="PageCrawl API Key"
            autoComplete="new-password"
            className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
          />
          <div className="flex gap-2">
            <input
              value={connWorkspaceId}
              onChange={(e) => setConnWorkspaceId(e.target.value)}
              placeholder="Workspace ID (optional)"
              className="flex-1 px-3 py-2 border border-slate-300 rounded-md text-sm"
            />
            <button
              type="button"
              disabled={isActionBusy("lookup_workspaces")}
              onClick={lookupWorkspaces}
              className="inline-flex items-center gap-1 px-2.5 py-2 text-xs bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              {isActionBusy("lookup_workspaces") && <Loader2 className="w-3 h-3 animate-spin" />}
              {isActionBusy("lookup_workspaces") ? "Listing..." : "List Workspaces"}
            </button>
          </div>
          <PasswordInput
            value={connWebhookSecret}
            onChange={(e) => setConnWebhookSecret(e.target.value)}
            placeholder="Webhook Signing Secret"
            autoComplete="new-password"
            className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
          />
          <button
            type="submit"
            disabled={isActionBusy("create_connection")}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-sm font-medium rounded-md cursor-pointer"
          >
            {isActionBusy("create_connection") ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4" />
            )}{" "}
            {isActionBusy("create_connection") ? "Creating..." : "Create Connection"}
          </button>
        </div>
        {workspaces.length > 0 && (
          <div className="flex flex-wrap gap-2 text-xs pt-1">
            {workspaces.map((w) => (
              <button
                type="button"
                key={w.id}
                onClick={() => setConnWorkspaceId(w.id)}
                className="px-2 py-1 bg-sky-50 border border-sky-200 text-sky-800 rounded cursor-pointer"
              >
                {w.name} ({w.id})
              </button>
            ))}
          </div>
        )}
      </form>

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-sm">
            Configured Connections ({connections.length})
          </span>
          <span className="text-xs text-slate-500">
            Runtime credentials are read from these database connections (default was seeded once from .env).
          </span>
        </div>
        <div className="divide-y divide-slate-200">
          {connections.map((c) => (
            <div key={c.id} className="p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">
                    {formatWorkspaceConnectionLabel(c.name) || c.name}
                  </span>{" "}
                  <span className="text-xs text-slate-500">
                    — Owner: {c.ownerEmail} | Workspace: {c.workspaceId || "default"} | Source:{" "}
                    {c.credentialSource ?? "database"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    disabled={isActionBusy(`sync_env_${c.id}`)}
                    onClick={() => syncConnectionFromEnv(c.id)}
                    title="Overwrite this connection's API Key, Workspace ID, and Webhook Secret from current server env vars"
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 disabled:opacity-50 rounded cursor-pointer"
                  >
                    {isActionBusy(`sync_env_${c.id}`) ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}{" "}
                    {isActionBusy(`sync_env_${c.id}`) ? "Syncing..." : "Sync from .env"}
                  </button>
                  <button
                    disabled={isActionBusy(`test_conn_${c.id}`)}
                    onClick={() => testConnection(c.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded cursor-pointer"
                  >
                    {isActionBusy(`test_conn_${c.id}`) ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}{" "}
                    {isActionBusy(`test_conn_${c.id}`) ? "Testing..." : "Test Connection"}
                  </button>
                  <button
                    disabled={isActionBusy(`import_conn_${c.id}`)}
                    onClick={() => importConnection(c.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white rounded cursor-pointer"
                  >
                    {isActionBusy(`import_conn_${c.id}`) ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}{" "}
                    {isActionBusy(`import_conn_${c.id}`) ? "Importing..." : "Import Pages"}
                  </button>
                </div>
              </div>
              <div className="text-xs text-slate-600 flex flex-wrap gap-4">
                <span>API Key: {c.apiKeyMasked || "not set"}</span>
                <span>
                  Webhook Secret: {c.webhookSecretMasked || "not set"} (Last updated:{" "}
                  {c.webhookSecretUpdatedAt
                    ? formatIstDate(c.webhookSecretUpdatedAt)
                    : "seeded / initial"}
                  )
                </span>
                <span>Last Import: {formatIstDate(c.lastImportAt)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <PasswordInput
                  value={secretDrafts[c.id] ?? ""}
                  onChange={(e) =>
                    setSecretDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                  }
                  placeholder="Enter new webhook signing secret"
                  autoComplete="new-password"
                  wrapperClassName="w-72"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                />
                <button
                  type="button"
                  disabled={
                    isActionBusy(`update_secret_${c.id}`) || !(secretDrafts[c.id] ?? "").trim()
                  }
                  onClick={() => updateWebhookSecret(c.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 text-white rounded text-xs disabled:opacity-40 cursor-pointer"
                >
                  {isActionBusy(`update_secret_${c.id}`) && (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  )}
                  {isActionBusy(`update_secret_${c.id}`) ? "Updating..." : "Update Webhook Secret"}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="text"
                  value={workspaceDrafts[c.id] ?? ""}
                  onChange={(e) =>
                    setWorkspaceDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                  }
                  placeholder={`New Workspace ID (current: ${c.workspaceId || "default"})`}
                  className="w-60 px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                />
                <PasswordInput
                  value={apiKeyDrafts[c.id] ?? ""}
                  onChange={(e) =>
                    setApiKeyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                  }
                  placeholder="New PageCrawl API Key (optional)"
                  autoComplete="new-password"
                  wrapperClassName="w-72"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                />
                <button
                  type="button"
                  disabled={
                    isActionBusy(`update_creds_${c.id}`) ||
                    (!(workspaceDrafts[c.id] ?? "").trim() && !(apiKeyDrafts[c.id] ?? "").trim())
                  }
                  onClick={() => updateConnectionCredentials(c.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 text-white rounded text-xs disabled:opacity-40 cursor-pointer"
                >
                  {isActionBusy(`update_creds_${c.id}`) && (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  )}
                  {isActionBusy(`update_creds_${c.id}`) ? "Saving..." : "Update Workspace / Key"}
                </button>
              </div>
              <div className="flex items-center gap-2 text-xs bg-slate-50 p-2 rounded border border-slate-200">
                <span className="text-slate-500 shrink-0">Webhook URL:</span>
                <code className="text-slate-800 truncate flex-1">{c.webhookUrl}</code>
                <button
                  type="button"
                  onClick={async () => {
                    const targetUrl = c.webhookUrlFull || c.webhookUrl;
                    try {
                      await navigator.clipboard.writeText(targetUrl);
                      setMessage("Webhook URL copied to clipboard.");
                    } catch {
                      setMessage("Failed to copy webhook URL.", true);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-slate-300 rounded cursor-pointer"
                >
                  <Copy className="w-3 h-3" /> Copy
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
