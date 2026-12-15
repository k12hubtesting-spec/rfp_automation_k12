"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Play, Plus, Copy, CheckCircle2, Download, UserPlus, KeyRound, X } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { PasswordInput } from "@/components/PasswordInput";
import { useToast } from "@/components/Toaster";
import { formatIstDate } from "@/lib/formatDate";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { fetchCurrentUser } from "@/store/slices/userSlice";

interface UserRow {
  id: number;
  email: string;
  role: "admin" | "member";
  isActive: boolean;
  createdAt: string;
}

interface ConnectionRow {
  id: number;
  name: string;
  ownerUserId: number;
  ownerEmail: string;
  workspaceId: string;
  apiKeyMasked: string;
  webhookSecretMasked: string;
  webhookSecretUpdatedAt?: string | null;
  credentialSource?: string;
  webhookTokenMasked: string;
  webhookUrl: string;
  webhookUrlFull?: string;
  isActive: boolean;
  lastImportAt: string | null;
}

interface WebhookAttemptRow {
  id: number;
  attemptedAt: string;
  connectionId: number | null;
  connectionName: string | null;
  route: string;
  result: string;
  httpStatus: number;
  reason: string;
}

interface AdminJobsData {
  recentWebhooks: Array<{
    id: number;
    receivedAt: string;
    dedupeKey: string;
    processStatus: string;
    error: string | null;
  }>;
  webhookAttempts?: WebhookAttemptRow[];
  attemptCounts?: Record<string, number>;
  lastWebhookReceivedAt?: string | null;
  lastWebhookRejectedAt?: string | null;
  rejectionsWithoutAcceptLastHour?: boolean;
  datasetStats?: { total: number; recallPct: number; precisionPct: number };
  coverageAlert?: boolean;
  ledgerInvariant?: {
    ok: boolean;
    invalidOutcomeCount: number;
    analysedMissingReasonCount: number;
    statusReasonCount: number;
    missing48hChecks: Array<{ pageId: string; checkId: string }>;
    violations: string[];
  } | null;
  limiterStatus?: {
    model: string;
    rpmLimit: number;
    rpdLimit: number;
    liveReserve: number;
    callsLastMinute: number;
    callsToday: number;
    remainingToday: number;
    nonLiveRemaining: number;
    resetAtIso: string;
    resetAtIst: string;
    pausedUntil: string | null;
    pauseReason: string;
    last429Type: string | null;
    last429At: string | null;
    last429Detail: string;
    queueMode: "running" | "throttled" | "paused";
    summaryLine: string;
  } | null;
  lastReconciliation: {
    status: string;
    summary: Record<string, unknown>;
    startedAt: string;
  } | null;
  lastSheetSync: {
    status: string;
    summary: Record<string, unknown>;
    startedAt: string;
  } | null;
  syncStatus?: {
    newestOurCheckAt: string | null;
    newestPageCrawlAt: string | null;
    lagMinutes: number | null;
    lagAlert: boolean;
    lastPoll: { status: string; summary: Record<string, unknown>; startedAt: string; finishedAt?: string | null } | null;
    lastCatchup: { status: string; summary: Record<string, unknown>; startedAt: string; finishedAt?: string | null } | null;
    lastSuccessfulSync: { status: string; summary: Record<string, unknown>; startedAt: string; finishedAt?: string | null } | null;
    pollIntervalMinutes: number;
    webPort: string;
    configuredUrlPort: string;
    portMismatchWarning: boolean;
  };
  watchdog?: {
    anyAlerts: boolean;
    states: Array<{
      connectionId: number;
      connectionName: string | null;
      checkedAt: string;
      hookId: string;
      hookExists: boolean;
      hookActive: boolean;
      hookHost: string;
      expectedHost: string;
      hostMatches: boolean;
      eventsSubscribed: string[];
      lastPcStatus: string;
      lastAcceptedWebhookAt: string | null;
      lastTestAt: string | null;
      lastTestOk: boolean | null;
      lastTestError: string;
      selfHealAttemptedAt: string | null;
      selfHealResult: string;
      alerts: Array<{ code: string; severity: string; message: string }>;
    }>;
    logs: Array<{
      id: number;
      connectionId: number | null;
      logKind: string;
      severity: string;
      message: string;
      gapStartAt: string | null;
      gapEndAt: string | null;
      checksRecovered: number;
      createdAt: string;
    }>;
  };
  unreadableSchools?: Array<{
    id: number;
    name: string;
    contentState: string;
    contentErrorReason: string;
  }>;
}

interface SourceRow {
  id: number;
  key: string;
  name: string;
  type: string;
  baseUrl: string;
  isActive: boolean;
  termsNote: string;
  schedule: string;
  lastRunAt: string | null;
  lastStatus: string;
  lastError: string;
  lastSummary: Record<string, unknown>;
}

interface EmailSourceRow {
  id: number;
  connectionId: number;
  connectionName: string | null;
  ownerEmail: string | null;
  sourceKey: string;
  name: string;
  imapHost: string;
  imapPort: number;
  imapTls: boolean;
  username: string;
  passwordMasked: string;
  folder: string;
  senderRules: Record<string, string[]>;
  lastUid: number;
  isActive: boolean;
  lastPollAt: string | null;
  emailsProcessed: number;
  lastError: string;
}

interface DuplicatePairRow {
  id: number;
  reason: string;
  similarity: number;
  agencyName: string;
  rfpA: { id: number; sourceKey: string; title: string; rfpNumber: string; dueDate: string };
  rfpB: { id: number; sourceKey: string; title: string; rfpNumber: string; dueDate: string };
}

interface QueueProgressData {
  pending: number;
  processing: number;
  done: number;
  failed: number;
  paused: number;
  isPaused: boolean;
  pausedUntil: string | null;
  pauseReason: string;
  activeModel?: string;
  callsToday?: number;
  rpm: number;
  etaMinutes: number;
}

interface AssignmentsAdminData {
  settings: {
    writesEnabled: boolean;
    effectiveWritesEnabled: boolean;
    startFrom: string;
    lastAssignedAssigneeId: number | null;
    nextAssigneeName: string | null;
    lastError: string;
    lastErrorAt: string | null;
    publicBaseUrlIsLocalhost: boolean;
  };
  assignees: Array<{
    id: number;
    name: string;
    tabName: string;
    userId: number | null;
    userEmail: string | null;
    sortOrder: number;
    isActive: boolean;
    todayCount: number;
    weekCount: number;
  }>;
  adminUsers: Array<{ id: number; email: string }>;
  counts: {
    pendingWrite: number;
    written: number;
    failed: number;
    withdrawn: number;
    reassigned: number;
  };
  assignments: Array<{
    id: number;
    rfpChangeId: number | null;
    assigneeId: number;
    assigneeName: string;
    tabName: string;
    assignedDateIst: string;
    dateHeader: string;
    schoolName: string;
    rfpNumber: string;
    rfpTitle: string;
    status: string;
    sheetRowNumber: number | null;
    sheetIndex: number | null;
    lastError: string;
    assignedAt: string;
    writtenAt: string | null;
  }>;
}

type AdminTab =
  | "connections"
  | "sources"
  | "mailboxes"
  | "duplicates"
  | "hidden"
  | "assignments"
  | "users"
  | "access"
  | "jobs";

export default function AdminStatusPage() {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const user = useAppSelector((s) => s.user);
  const isAdmin = user.role === "admin";
  const [tab, setTab] = useState<AdminTab>("jobs");
  const [tabLoading, setTabLoading] = useState(false);
  const [accessPolicy, setAccessPolicy] = useState<{
    teamWideAccess: boolean;
    blockedPages: string[];
    blockedApis: string[];
    blockedFields: string[];
    blockedActions: string[];
  }>({ teamWideAccess: true, blockedPages: [], blockedApis: [], blockedFields: [], blockedActions: [] });
  const [accessHistory, setAccessHistory] = useState<Array<{ id: number; actorEmail: string; summary: string; createdAt: string }>>([]);
  const [previewAsMember, setPreviewAsMember] = useState(false);
  const [assignmentsData, setAssignmentsData] = useState<AssignmentsAdminData | null>(null);
  const [startFromDraft, setStartFromDraft] = useState("");
  const [reassignDrafts, setReassignDrafts] = useState<Record<number, string>>({});
  const [users, setUsers] = useState<UserRow[]>([]);
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [emailSources, setEmailSources] = useState<EmailSourceRow[]>([]);
  const [duplicates, setDuplicates] = useState<DuplicatePairRow[]>([]);
  const [hiddenItems, setHiddenItems] = useState<
    Array<{
      refKind: "rfp_change" | "processing_log";
      id: number;
      rfpId?: string;
      rfpTitle?: string;
      school: string;
      time: string;
      reason: string;
      reasonCategory: string;
      changedLines: string;
      hasProcurementSignal: boolean;
      verdict: string | null;
    }>
  >([]);
  const [hiddenReasonFilter, setHiddenReasonFilter] = useState("");
  const [hiddenSchoolFilter, setHiddenSchoolFilter] = useState("");
  const [hiddenSampleMode, setHiddenSampleMode] = useState(false);
  const [queueStatus, setQueueStatus] = useState<QueueProgressData | null>(null);
  const [jobs, setJobs] = useState<AdminJobsData | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessageState] = useState("");
  const setMessage = useCallback(
    (msg: string) => {
      setMessageState(msg);
      if (!msg) return;
      const preview = msg.length > 140 ? `${msg.slice(0, 140)}...` : msg;
      if (/fail|error|unauthorized|invalid|blocked/i.test(msg)) {
        toast.error(preview);
      } else {
        toast.success(preview);
      }
    },
    [toast]
  );

  // New email source form
  const [emConnId, setEmConnId] = useState("");
  const [emName, setEmName] = useState("");
  const [emHost, setEmHost] = useState("");
  const [emPort, setEmPort] = useState("993");
  const [emUser, setEmUser] = useState("");
  const [emPass, setEmPass] = useState("");
  const [emFolder, setEmFolder] = useState("INBOX");
  const [emDsSenders, setEmDsSenders] = useState("alerts@demandstar.com");
  const [emBnSenders, setEmBnSenders] = useState("noreply@bidnetdirect.com");

  // New user form
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<"member" | "admin">("member");
  const [resetTargetUser, setResetTargetUser] = useState<UserRow | null>(null);
  const [resetPwDraft, setResetPwDraft] = useState("");

  // New connection form
  const [connName, setConnName] = useState("");
  const [connOwnerId, setConnOwnerId] = useState("");
  const [connApiKey, setConnApiKey] = useState("");
  const [connWorkspaceId, setConnWorkspaceId] = useState("");
  const [connWebhookSecret, setConnWebhookSecret] = useState("");
  const [secretDrafts, setSecretDrafts] = useState<Record<number, string>>({});
  const [workspaces, setWorkspaces] = useState<Array<{ id: string; name: string }>>([]);

  const loadedTabsRef = useRef<Set<AdminTab>>(new Set());
  const usersCountRef = useRef(0);
  const connectionsCountRef = useRef(0);

  const loadTab = useCallback(
    async (targetTab: AdminTab, force = false) => {
      if (!user.loaded) return;
      if (!force && loadedTabsRef.current.has(targetTab)) return;
      loadedTabsRef.current.add(targetTab);
      setTabLoading(true);
      try {

        if (targetTab === "jobs") {
          const [jRes, qRes] = await Promise.all([
            fetch("/api/admin/jobs", { cache: "no-store" }),
            fetch("/api/admin/queue", { cache: "no-store" }),
          ]);
          if (jRes.ok) setJobs(await jRes.json());
          if (qRes.ok) setQueueStatus(await qRes.json());
          return;
        }

        if (targetTab === "connections" && isAdmin) {
          const needUsers = usersCountRef.current === 0;
          const [cRes, uRes] = await Promise.all([
            fetch("/api/admin/connections", { cache: "no-store" }),
            needUsers ? fetch("/api/admin/users", { cache: "no-store" }) : Promise.resolve(null),
          ]);
          if (cRes.ok) {
            const cData = await cRes.json();
            const items = cData.items ?? [];
            connectionsCountRef.current = items.length;
            setConnections(items);
          }
          if (uRes?.ok) {
            const uData = await uRes.json();
            const uItems = uData.items ?? [];
            usersCountRef.current = uItems.length;
            setUsers(uItems);
            if (uItems[0]?.id) {
              setConnOwnerId((prev) => prev || String(uItems[0].id));
            }
          }
          return;
        }

        if (targetTab === "sources") {
          const sRes = await fetch("/api/admin/sources");
          if (sRes.ok) {
            const sData = await sRes.json();
            setSources(sData.sources ?? []);
          }
          return;
        }

        if (targetTab === "mailboxes" && isAdmin) {
          const needConns = connectionsCountRef.current === 0;
          const [eRes, cRes] = await Promise.all([
            fetch("/api/admin/email-sources"),
            needConns ? fetch("/api/admin/connections") : Promise.resolve(null),
          ]);
          if (eRes.ok) {
            const eData = await eRes.json();
            setEmailSources(eData.emailSources ?? []);
          }
          if (cRes?.ok) {
            const cData = await cRes.json();
            const items = cData.items ?? [];
            connectionsCountRef.current = items.length;
            setConnections(items);
          }
          return;
        }

        if (targetTab === "duplicates") {
          const dRes = await fetch("/api/admin/duplicates");
          if (dRes.ok) {
            const dData = await dRes.json();
            setDuplicates(dData.items ?? []);
          }
          return;
        }

        if (targetTab === "assignments") {
          const needUsers = isAdmin && usersCountRef.current === 0;
          const [aRes, uRes] = await Promise.all([
            fetch("/api/admin/assignments"),
            needUsers ? fetch("/api/admin/users") : Promise.resolve(null),
          ]);
          if (aRes.ok) {
            const aData = (await aRes.json()) as AssignmentsAdminData;
            setAssignmentsData(aData);
            if (aData.settings?.startFrom) {
              setStartFromDraft(aData.settings.startFrom.slice(0, 16));
            }
          }
          if (uRes?.ok) {
            const uData = await uRes.json();
            const uItems = uData.items ?? [];
            usersCountRef.current = uItems.length;
            setUsers(uItems);
          }
          return;
        }

        if (targetTab === "users" && isAdmin) {
          const uRes = await fetch("/api/admin/users");
          if (uRes.ok) {
            const uData = await uRes.json();
            const uItems = uData.items ?? [];
            usersCountRef.current = uItems.length;
            setUsers(uItems);
            if (uItems[0]?.id) {
              setConnOwnerId((prev) => prev || String(uItems[0].id));
            }
          }
          return;
        }

        if (targetTab === "access" && isAdmin) {
          const accRes = await fetch("/api/admin/access");
          if (accRes.ok) {
            const accData = await accRes.json();
            if (accData.policy) setAccessPolicy(accData.policy);
            if (Array.isArray(accData.history)) setAccessHistory(accData.history);
            setPreviewAsMember(Boolean(accData.previewAsMember));
          }
        }
      } finally {
        setTabLoading(false);
      }
    },
    [user.loaded, isAdmin]
  );

  const loadAll = useCallback(() => loadTab(tab, true), [loadTab, tab]);

  useEffect(() => {
    if (!user.loaded) return;
    void loadTab(tab, false);
  }, [user.loaded, tab, loadTab]);

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: newEmail, password: newPassword, role: newRole }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(json.error));
      setNewEmail("");
      setNewPassword("");
      setMessage(`Created user ${json.user.email}`);
      await loadAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed to create user");
    } finally {
      setBusy(false);
    }
  }

  async function toggleUserActive(u: UserRow) {
    setBusy(true);
    await fetch(`/api/admin/users/${u.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !u.isActive }),
    });
    await loadAll();
    setBusy(false);
  }

  async function submitResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTargetUser || resetPwDraft.length < 8) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/users/${resetTargetUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: resetPwDraft }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${res.status}`);
      }
      setMessage(`Password updated for ${resetTargetUser.email}`);
      setResetTargetUser(null);
      setResetPwDraft("");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed to update password");
    } finally {
      setBusy(false);
    }
  }

  async function lookupWorkspaces() {
    if (!connApiKey.trim()) {
      setMessage("Enter an API key first to list its workspaces.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/connections/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: connApiKey.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setWorkspaces(json.workspaces ?? []);
      setMessage(`Found ${(json.workspaces ?? []).length} workspace(s).`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Workspace lookup failed");
    } finally {
      setBusy(false);
    }
  }

  async function createConnection(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    try {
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
      const json = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(json.error));
      setConnName("");
      setConnApiKey("");
      setConnWorkspaceId("");
      setConnWebhookSecret("");
      setMessage(`Created connection "${json.connection.name}"`);
      await loadAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed to create connection");
    } finally {
      setBusy(false);
    }
  }

  async function updateWebhookSecret(id: number) {
    const newSecret = (secretDrafts[id] ?? "").trim();
    if (!newSecret) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(`/api/admin/connections/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ webhookSecret: newSecret }),
      });
      if (res.ok) {
        setSecretDrafts((prev) => ({ ...prev, [id]: "" }));
        setMessage(`Updated webhook secret for connection #${id}`);
        await loadAll();
      } else {
        setMessage(`Failed to update webhook secret for connection #${id}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function testConnection(id: number) {
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/admin/connections/${id}/test`, { method: "POST" });
    const json = await res.json();
    setMessage(
      json.ok
        ? `Connection #${id} OK! PageCrawl returned ${json.pageCount} page(s).`
        : `Connection #${id} failed: ${json.error}`
    );
    setBusy(false);
  }

  async function importConnection(id: number) {
    setBusy(true);
    setMessage(`Importing pages for connection #${id}...`);
    const res = await fetch(`/api/admin/connections/${id}/import`, { method: "POST" });
    const json = await res.json();
    setMessage(
      json.ok
        ? `Import complete: ${json.summary.pagesReturned} returned, ${json.summary.newlyAdded} added, ${json.summary.updated} updated, ${json.summary.errors} errors.`
        : `Import failed: ${json.error}`
    );
    await loadAll();
    setBusy(false);
  }

  async function triggerJobAction(body: Record<string, unknown>) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      setMessage(JSON.stringify(json.result ?? json));
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <div className="space-y-5">
        {(!user.loaded || tabLoading || busy) && (
          <LoadingSpinner
            fullScreen
            label={busy ? "Running workspace action..." : "Loading workspace..."}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Admin Console</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Manage PageCrawl connections, integrated sources, sync jobs, assignments, and access control.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              isAdmin
                ? (["connections", "sources", "mailboxes", "duplicates", "hidden", "assignments", "users", "access", "jobs"] as const)
                : (["sources", "duplicates", "hidden", "assignments", "jobs"] as const)
            ).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg capitalize cursor-pointer transition-colors ${tab === t
                  ? "bg-sky-600 text-white shadow-xs"
                  : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
                  }`}
              >
                {t}
              </button>
            ))}
            <button
              onClick={loadAll}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700 cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
        </div>

        {message && (
          <div className="p-3 bg-slate-900 text-slate-100 rounded-md text-xs font-mono overflow-x-auto">
            {message}
          </div>
        )}

        {tab === "connections" && (
          <div className="space-y-5">
            <form
              onSubmit={createConnection}
              className="bg-white p-4 rounded-xl border border-slate-200 space-y-3"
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
                    disabled={busy}
                    onClick={lookupWorkspaces}
                    className="px-2.5 py-2 text-xs bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer whitespace-nowrap"
                  >
                    List Workspaces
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
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium rounded-md cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> Create Connection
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

            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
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
                        <span className="font-semibold text-slate-900">{c.name}</span>{" "}
                        <span className="text-xs text-slate-500">
                          — Owner: {c.ownerEmail} | Workspace: {c.workspaceId || "default"} | Source:{" "}
                          {c.credentialSource ?? "database"}
                        </span>
                      </div>
                      <div className="flex gap-2">
                        <button
                          disabled={busy}
                          onClick={() => testConnection(c.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Test Connection
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => importConnection(c.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-sky-600 hover:bg-sky-700 text-white rounded cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" /> Import Pages
                        </button>
                      </div>
                    </div>
                    <div className="text-xs text-slate-600 flex flex-wrap gap-4">
                      <span>API Key: {c.apiKeyMasked || "not set"}</span>
                      <span>
                        Webhook Secret: {c.webhookSecretMasked || "not set"} (Last updated:{" "}
                        {c.webhookSecretUpdatedAt ? formatIstDate(c.webhookSecretUpdatedAt) : "seeded / initial"})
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
                        disabled={busy || !(secretDrafts[c.id] ?? "").trim()}
                        onClick={() => updateWebhookSecret(c.id)}
                        className="px-2.5 py-1 bg-slate-800 text-white rounded text-xs disabled:opacity-40 cursor-pointer"
                      >
                        Update Webhook Secret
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
                            setMessage("Failed to copy webhook URL.");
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
        )}

        {tab === "sources" && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 font-semibold text-slate-900">
              Direct RFP Sources
            </div>
            <div className="divide-y divide-slate-200">
              {sources.map((s) => (
                <div key={s.id} className="p-4 flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 max-w-2xl">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900">{s.name}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-mono">
                        {s.key}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${s.lastStatus === "error"
                          ? "bg-red-100 text-red-800"
                          : s.lastStatus === "ok"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-slate-100 text-slate-700"
                          }`}
                      >
                        {s.lastStatus}
                      </span>
                    </div>
                    {s.termsNote && (
                      <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                        {s.termsNote}
                      </div>
                    )}
                    <div className="text-xs text-slate-600">
                      Schedule: <span className="font-mono">{s.schedule}</span> · Last run:{" "}
                      {s.lastRunAt ? formatIstDate(s.lastRunAt) : "Never"}
                    </div>
                    {Object.keys(s.lastSummary ?? {}).length > 0 && (
                      <div className="text-xs font-mono text-slate-600">
                        {JSON.stringify(s.lastSummary)}
                      </div>
                    )}
                    {s.lastError && (
                      <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1">
                        Error: {s.lastError}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        await fetch("/api/admin/sources", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ id: s.id, isActive: !s.isActive }),
                        });
                        await loadAll();
                        setBusy(false);
                      }}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${s.isActive
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-slate-200 text-slate-700"
                        }`}
                    >
                      {s.isActive ? "Enabled" : "Disabled"}
                    </button>
                    {s.type !== "email_imap" && (
                      <button
                        disabled={busy || !s.isActive}
                        onClick={async () => {
                          setBusy(true);
                          setMessage("");
                          const res = await fetch(`/api/admin/sources/${s.id}/run`, {
                            method: "POST",
                          });
                          const json = await res.json();
                          setMessage(JSON.stringify(json));
                          await loadAll();
                          setBusy(false);
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-sky-600 text-white rounded-md disabled:opacity-50 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" /> Run now
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "mailboxes" && (
          <div className="space-y-5">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setMessage("");
                try {
                  const res = await fetch("/api/admin/email-sources", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      connectionId: Number(emConnId || connections[0]?.id),
                      sourceKey: "multi",
                      name: emName,
                      imapHost: emHost,
                      imapPort: Number(emPort) || 993,
                      imapTls: true,
                      username: emUser,
                      password: emPass,
                      folder: emFolder || "INBOX",
                      senderRules: {
                        demandstar: emDsSenders.split(",").map((s) => s.trim()).filter(Boolean),
                        bidnet: emBnSenders.split(",").map((s) => s.trim()).filter(Boolean),
                      },
                    }),
                  });
                  const json = await res.json();
                  if (!res.ok) throw new Error(JSON.stringify(json.error));
                  setEmName("");
                  setEmHost("");
                  setEmUser("");
                  setEmPass("");
                  setMessage(`Added mailbox ${json.emailSource.name}`);
                  await loadAll();
                } catch (err) {
                  setMessage(err instanceof Error ? err.message : "Failed to add mailbox");
                } finally {
                  setBusy(false);
                }
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <div className="font-semibold text-slate-900">Add IMAP Alert Mailbox (Read-Only)</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                <select
                  value={emConnId}
                  onChange={(e) => setEmConnId(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                >
                  <option value="">Owner Connection (Default first)</option>
                  {connections.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name} ({c.ownerEmail})
                    </option>
                  ))}
                </select>
                <input
                  required
                  placeholder="Mailbox Label (e.g. Alerts Inbox)"
                  value={emName}
                  onChange={(e) => setEmName(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
                <input
                  required
                  placeholder="IMAP Host (e.g. imap.gmail.com)"
                  value={emHost}
                  onChange={(e) => setEmHost(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
                <input
                  required
                  placeholder="Port (993)"
                  value={emPort}
                  onChange={(e) => setEmPort(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
                <input
                  required
                  placeholder="IMAP Username"
                  value={emUser}
                  onChange={(e) => setEmUser(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
                <PasswordInput
                  required
                  placeholder="App Password (stored encrypted)"
                  autoComplete="new-password"
                  value={emPass}
                  onChange={(e) => setEmPass(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
                <input
                  placeholder="Folder (INBOX)"
                  value={emFolder}
                  onChange={(e) => setEmFolder(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
                <input
                  placeholder="DemandStar senders (comma-separated)"
                  value={emDsSenders}
                  onChange={(e) => setEmDsSenders(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
                <input
                  placeholder="BidNet senders (comma-separated)"
                  value={emBnSenders}
                  onChange={(e) => setEmBnSenders(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-sky-600 text-white rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Mailbox
              </button>
            </form>

            <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-200">
              {emailSources.length === 0 ? (
                <div className="p-6 text-sm text-slate-500 text-center">
                  No IMAP alert mailboxes configured yet.
                </div>
              ) : (
                emailSources.map((m) => (
                  <div key={m.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1 text-xs">
                      <div className="font-semibold text-sm text-slate-900">
                        {m.name} ({m.imapHost}:{m.imapPort} / {m.folder})
                      </div>
                      <div className="text-slate-600">
                        Owner: {m.ownerEmail ?? "—"} · User: {m.username} · Password: {m.passwordMasked}
                      </div>
                      <div className="text-slate-600">
                        Last poll: {m.lastPollAt ? formatIstDate(m.lastPollAt) : "Never"} · Processed:{" "}
                        {m.emailsProcessed} · Last UID: {m.lastUid}
                      </div>
                      {m.lastError && <div className="text-red-700">Error: {m.lastError}</div>}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          const res = await fetch(`/api/admin/email-sources/${m.id}/test`, {
                            method: "POST",
                          });
                          setMessage(JSON.stringify(await res.json()));
                          setBusy(false);
                        }}
                        className="px-3 py-1.5 text-xs bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                      >
                        Test connection
                      </button>
                      <button
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          const res = await fetch(`/api/admin/email-sources/${m.id}/test?action=poll`, {
                            method: "POST",
                          });
                          setMessage(JSON.stringify(await res.json()));
                          await loadAll();
                          setBusy(false);
                        }}
                        className="px-3 py-1.5 text-xs bg-sky-600 text-white rounded-md cursor-pointer"
                      >
                        Poll now
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === "duplicates" && (
          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-200">
            <div className="px-4 py-3 font-semibold text-slate-900">
              Possible Duplicates ({duplicates.length} pending)
            </div>
            {duplicates.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                No uncertain duplicate pairs waiting for review.
              </div>
            ) : (
              duplicates.map((d) => (
                <div key={d.id} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-900">
                      {d.agencyName} — {d.reason}
                    </div>
                    <div className="text-slate-700">
                      A (#{d.rfpA.id}, {d.rfpA.sourceKey}): {d.rfpA.title} [{d.rfpA.rfpNumber || "no #"}] (Due: {d.rfpA.dueDate || "—"})
                    </div>
                    <div className="text-slate-700">
                      B (#{d.rfpB.id}, {d.rfpB.sourceKey}): {d.rfpB.title} [{d.rfpB.rfpNumber || "no #"}] (Due: {d.rfpB.dueDate || "—"})
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        await fetch("/api/admin/duplicates", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ id: d.id, action: "merge" }),
                        });
                        await loadAll();
                        setBusy(false);
                      }}
                      className="px-3 py-1.5 bg-sky-600 text-white rounded cursor-pointer"
                    >
                      Merge
                    </button>
                    <button
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        await fetch("/api/admin/duplicates", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ id: d.id, action: "dismiss" }),
                        });
                        await loadAll();
                        setBusy(false);
                      }}
                      className="px-3 py-1.5 bg-slate-200 text-slate-800 rounded cursor-pointer"
                    >
                      Not the same
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "hidden" && (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center gap-3">
              <select
                value={hiddenReasonFilter}
                onChange={(e) => setHiddenReasonFilter(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded text-xs"
              >
                <option value="">All Reasons</option>
                <option value="filtered_noise">filtered_noise</option>
                <option value="not_relevant">not_relevant</option>
                <option value="baseline">baseline</option>
              </select>
              <input
                type="text"
                value={hiddenSchoolFilter}
                onChange={(e) => setHiddenSchoolFilter(e.target.value)}
                placeholder="Filter by school..."
                className="px-2.5 py-1.5 border border-slate-300 rounded text-xs w-56"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hiddenSampleMode}
                  onChange={(e) => setHiddenSampleMode(e.target.checked)}
                />
                Weekly 20-Item Sample
              </label>
              <button
                type="button"
                onClick={async () => {
                  const p = new URLSearchParams();
                  if (hiddenReasonFilter) p.set("reason", hiddenReasonFilter);
                  if (hiddenSchoolFilter) p.set("school", hiddenSchoolFilter);
                  if (hiddenSampleMode) p.set("sample", "20");
                  const res = await fetch(`/api/admin/hidden?${p.toString()}`);
                  if (res.ok) {
                    const j = await res.json();
                    setHiddenItems(j.items ?? []);
                  }
                }}
                className="px-3 py-1.5 bg-sky-600 text-white rounded text-xs font-medium cursor-pointer"
              >
                Load Hidden Items
              </button>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm">
                Hidden Items ({hiddenItems.length})
              </div>
              <div className="divide-y divide-slate-200">
                {hiddenItems.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">
                    Click &quot;Load Hidden Items&quot; to inspect hidden items or run the Weekly 20-Item Sample.
                  </div>
                ) : (
                  hiddenItems.map((h) => (
                    <div key={`${h.refKind}:${h.id}`} className="p-4 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-slate-900">
                            {h.rfpId
                              ? `${h.rfpId}: ${h.rfpTitle || h.school}`
                              : h.rfpTitle
                                ? `${h.rfpTitle} — ${h.school}`
                                : h.school}
                          </span>{" "}
                          <span className="text-slate-500">({h.school}, {formatIstDate(h.time)})</span>{" "}
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-[11px]">
                            {h.reasonCategory}
                          </span>
                          {h.hasProcurementSignal && (
                            <span className="ml-1 px-1.5 py-0.5 rounded bg-red-100 text-red-800 font-semibold text-[11px]">
                              procurement signal
                            </span>
                          )}
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await fetch("/api/admin/hidden", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ action: "restore", refKind: h.refKind, id: h.id }),
                              });
                              setMessage(`Restored ${h.refKind} #${h.id} to Needs Review`);
                              setHiddenItems((prev) => prev.filter((x) => !(x.refKind === h.refKind && x.id === h.id)));
                            }}
                            className="px-2 py-1 bg-amber-600 text-white rounded text-[11px] cursor-pointer"
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await fetch("/api/admin/hidden", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ action: "verdict", refKind: h.refKind, id: h.id, verdict: "correct_hide" }),
                              });
                              setHiddenItems((prev) => prev.map((x) => (x.refKind === h.refKind && x.id === h.id ? { ...x, verdict: "correct_hide" } : x)));
                            }}
                            className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${h.verdict === "correct_hide" ? "bg-emerald-600 text-white" : "bg-white text-slate-700"}`}
                          >
                            Correct hide
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await fetch("/api/admin/hidden", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ action: "verdict", refKind: h.refKind, id: h.id, verdict: "wrongly_hidden" }),
                              });
                              setHiddenItems((prev) => prev.map((x) => (x.refKind === h.refKind && x.id === h.id ? { ...x, verdict: "wrongly_hidden" } : x)));
                            }}
                            className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${h.verdict === "wrongly_hidden" ? "bg-red-600 text-white" : "bg-white text-slate-700"}`}
                          >
                            Wrongly hidden
                          </button>
                        </div>
                      </div>
                      <div className="text-slate-600">Reason: {h.reason}</div>
                      <div className="font-mono text-[11px] bg-slate-50 p-2 rounded border border-slate-200 break-words">
                        {h.changedLines}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {tab === "assignments" && assignmentsData && (
          <div className="space-y-4">
            {assignmentsData.settings.publicBaseUrlIsLocalhost && (
              <div className="p-3 bg-amber-50 border border-amber-300 rounded-md text-xs text-amber-900">
                <strong>Warning:</strong> PUBLIC_BASE_URL is currently localhost. Sheet links in column D will not open for teammates outside this machine. Set PUBLIC_BASE_URL and run <code className="font-mono">npm run sheets:rewrite-links</code>.
              </div>
            )}

            {assignmentsData.settings.lastError && (
              <div className="p-3 bg-red-50 border border-red-300 rounded-md text-xs text-red-900">
                <strong>Last Sheet Write Error:</strong> {assignmentsData.settings.lastError}
                {assignmentsData.settings.lastErrorAt && (
                  <span className="ml-2 text-red-700">({formatIstDate(assignmentsData.settings.lastErrorAt)})</span>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Next in Rotation</div>
                <div className="text-lg font-bold text-slate-900 capitalize">
                  {assignmentsData.settings.nextAssigneeName ?? "None active"}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Pending Write</div>
                <div className="text-lg font-bold text-amber-700">{assignmentsData.counts.pendingWrite}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Written</div>
                <div className="text-lg font-bold text-emerald-700">{assignmentsData.counts.written}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Failed</div>
                <div className="text-lg font-bold text-red-700">{assignmentsData.counts.failed}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Withdrawn</div>
                <div className="text-lg font-bold text-slate-600">{assignmentsData.counts.withdrawn}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-xs text-slate-500">Reassigned</div>
                <div className="text-lg font-bold text-slate-600">{assignmentsData.counts.reassigned}</div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={assignmentsData.settings.writesEnabled}
                    onChange={async (e) => {
                      await fetch("/api/admin/assignments", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "update_settings", writesEnabled: e.target.checked }),
                      });
                      await loadAll();
                    }}
                  />
                  Sheet Writes Enabled ({assignmentsData.settings.effectiveWritesEnabled ? "ON" : "OFF"})
                </label>

                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-600">Start assigning from (UTC):</span>
                  <input
                    type="datetime-local"
                    value={startFromDraft}
                    onChange={(e) => setStartFromDraft(e.target.value)}
                    className="border border-slate-300 rounded px-2 py-1 text-xs"
                  />
                  <button
                    onClick={async () => {
                      if (!startFromDraft) return;
                      await fetch("/api/admin/assignments", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: "update_settings",
                          startFrom: new Date(startFromDraft).toISOString(),
                        }),
                      });
                      setMessage("Updated start-assigning-from timestamp.");
                      await loadAll();
                    }}
                    className="px-2.5 py-1 bg-slate-800 text-white rounded text-xs cursor-pointer"
                  >
                    Save Start Time
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={async () => {
                    await fetch("/api/admin/assignments", {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "reset_order" }),
                    });
                    setMessage("Rotation order reset to start from first active person.");
                    await loadAll();
                  }}
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded bg-white hover:bg-slate-50 cursor-pointer"
                >
                  Reset Order
                </button>
                <button
                  onClick={async () => {
                    const res = await fetch("/api/admin/assignments", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "flush_pending" }),
                    });
                    const d = await res.json();
                    setMessage(`Flush pending: written=${d.written ?? 0}, failed=${d.failed ?? 0}${d.reason ? ` (${d.reason})` : ""}`);
                    await loadAll();
                  }}
                  className="px-3 py-1.5 text-xs bg-sky-600 text-white rounded hover:bg-sky-700 cursor-pointer"
                >
                  Write Pending Now
                </button>
                <button
                  onClick={async () => {
                    const res = await fetch("/api/admin/assignments", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "retry_failed" }),
                    });
                    const d = await res.json();
                    setMessage(`Retry failed: written=${d.written ?? 0}, failed=${d.failed ?? 0}${d.reason ? ` (${d.reason})` : ""}`);
                    await loadAll();
                  }}
                  className="px-3 py-1.5 text-xs bg-amber-600 text-white rounded hover:bg-amber-700 cursor-pointer"
                >
                  Retry Failed
                </button>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700 uppercase">
                People & Rotation Order
              </div>
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-2">Order</th>
                    <th className="px-4 py-2">Name</th>
                    <th className="px-4 py-2">Sheet Tab</th>
                    <th className="px-4 py-2">Linked Admin User</th>
                    <th className="px-4 py-2">Today</th>
                    <th className="px-4 py-2">This Week</th>
                    <th className="px-4 py-2">Active</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {assignmentsData.assignees.map((p) => (
                    <tr key={p.id}>
                      <td className="px-4 py-2 font-mono text-xs">{p.sortOrder}</td>
                      <td className="px-4 py-2 font-medium capitalize">{p.name}</td>
                      <td className="px-4 py-2 font-mono text-xs">{p.tabName}</td>
                      <td className="px-4 py-2 text-xs">
                        <select
                          value={p.userId ?? ""}
                          onChange={async (e) => {
                            const val = e.target.value ? Number(e.target.value) : null;
                            await fetch("/api/admin/assignments", {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ action: "update_assignee", id: p.id, userId: val }),
                            });
                            await loadAll();
                          }}
                          className="border border-slate-300 rounded px-2 py-1 text-xs"
                        >
                          <option value="">Unlinked</option>
                          {assignmentsData.adminUsers.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.email}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-2 text-xs font-semibold">{p.todayCount}</td>
                      <td className="px-4 py-2 text-xs font-semibold">{p.weekCount}</td>
                      <td className="px-4 py-2 text-xs">
                        <input
                          type="checkbox"
                          checked={p.isActive}
                          onChange={async (e) => {
                            await fetch("/api/admin/assignments", {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                action: "update_assignee",
                                id: p.id,
                                isActive: e.target.checked,
                              }),
                            });
                            await loadAll();
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700 uppercase">
                Assignments ({assignmentsData.assignments.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Date (IST)</th>
                      <th className="px-3 py-2">Assignee</th>
                      <th className="px-3 py-2">School</th>
                      <th className="px-3 py-2">RFP #</th>
                      <th className="px-3 py-2">Title</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Reassign</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {assignmentsData.assignments.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-4 text-xs text-slate-500">
                          No assignments yet.
                        </td>
                      </tr>
                    ) : (
                      assignmentsData.assignments.map((a) => (
                        <tr key={a.id}>
                          <td className="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">{a.assignedDateIst}</td>
                          <td className="px-3 py-2 text-xs font-medium capitalize">{a.assigneeName}</td>
                          <td className="px-3 py-2 text-xs">{a.schoolName}</td>
                          <td className="px-3 py-2 font-mono text-xs">{a.rfpNumber || "—"}</td>
                          <td className="px-3 py-2 text-xs max-w-xs truncate" title={a.rfpTitle}>
                            {a.rfpTitle}
                          </td>
                          <td className="px-3 py-2 text-xs">
                            <span
                              className={`px-2 py-0.5 rounded font-mono text-[11px] ${a.status === "written"
                                ? "bg-emerald-100 text-emerald-800"
                                : a.status === "failed"
                                  ? "bg-red-100 text-red-800"
                                  : a.status === "pending_write"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-slate-100 text-slate-600"
                                }`}
                            >
                              {a.status}
                            </span>
                            {a.lastError && (
                              <div className="text-[11px] text-red-700 mt-0.5 max-w-xs truncate" title={a.lastError}>
                                {a.lastError}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-xs">
                            {a.status !== "reassigned" && a.status !== "withdrawn" && (
                              <div className="flex items-center gap-1">
                                <select
                                  value={reassignDrafts[a.id] ?? ""}
                                  onChange={(e) =>
                                    setReassignDrafts((prev) => ({ ...prev, [a.id]: e.target.value }))
                                  }
                                  className="border border-slate-300 rounded px-1.5 py-0.5 text-xs"
                                >
                                  <option value="">Pick...</option>
                                  {assignmentsData.assignees
                                    .filter((p) => p.id !== a.assigneeId && p.isActive)
                                    .map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name}
                                      </option>
                                    ))}
                                </select>
                                <button
                                  onClick={async () => {
                                    const targetId = Number(reassignDrafts[a.id]);
                                    if (!targetId) return;
                                    const res = await fetch("/api/admin/assignments", {
                                      method: "POST",
                                      headers: { "Content-Type": "application/json" },
                                      body: JSON.stringify({
                                        action: "reassign",
                                        assignmentId: a.id,
                                        targetAssigneeId: targetId,
                                      }),
                                    });
                                    if (res.ok) {
                                      setMessage("Reassigned RFP.");
                                      await loadAll();
                                    }
                                  }}
                                  className="px-2 py-0.5 bg-slate-800 text-white rounded text-[11px] cursor-pointer"
                                >
                                  Move
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === "users" && (
          <div className="space-y-5">
            <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-4">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center">
                  <UserPlus className="w-4 h-4 text-sky-600" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Add Team Member</h2>
                  <p className="text-xs text-slate-500">
                    Create a new user account with member or admin access.
                  </p>
                </div>
              </div>

              <form
                onSubmit={createUser}
                autoComplete="off"
                className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
              >
                {/* Dummy hidden fields prevent browser login credential autofill */}
                <input type="text" name="prevent_autofill_email" autoComplete="username" className="hidden" tabIndex={-1} aria-hidden="true" />
                <input type="password" name="prevent_autofill_pw" autoComplete="current-password" className="hidden" tabIndex={-1} aria-hidden="true" />

                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 block">Email Address</label>
                  <input
                    type="email"
                    name="new-member-email"
                    autoComplete="off"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="w-full h-9 px-3 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 block">
                    Password (min 8 chars)
                  </label>
                  <PasswordInput
                    name="new-member-password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter temporary password"
                    className="w-full h-9 px-3 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 block">Role</label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as "member" | "admin")}
                    className="w-full h-9 px-3 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                  >
                    <option value="member">member</option>
                    <option value="admin">admin</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg shadow-xs cursor-pointer transition-colors inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  Create User
                </button>
              </form>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200/80 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Workspace Users ({users.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50/90 border-b border-slate-200 text-xs uppercase text-slate-600">
                    <tr>
                      <th className="px-5 py-3">User</th>
                      <th className="px-5 py-3">Role</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-5 py-3 font-medium text-slate-900">{u.email}</td>
                        <td className="px-5 py-3">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize ${u.role === "admin"
                                ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                                : "bg-slate-100 text-slate-700"
                              }`}
                          >
                            {u.role}
                          </span>
                        </td>
                        <td className="px-5 py-3">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${u.isActive
                                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                : "bg-rose-50 text-rose-700 border border-rose-200"
                              }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${u.isActive ? "bg-emerald-500" : "bg-rose-500"
                                }`}
                            />
                            {u.isActive ? "Active" : "Disabled"}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setResetTargetUser(u);
                              setResetPwDraft("");
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer transition-colors"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                            Reset Password
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleUserActive(u)}
                            className={`px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer transition-colors ${u.isActive
                                ? "bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200"
                                : "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200"
                              }`}
                          >
                            {u.isActive ? "Disable" : "Enable"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {resetTargetUser && (
              <div
                onClick={() => setResetTargetUser(null)}
                className="!m-0 fixed inset-0 z-50 w-screen h-dvh bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
              >
                <form
                  onSubmit={submitResetPassword}
                  onClick={(e) => e.stopPropagation()}
                  className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-base font-semibold text-slate-900">Reset Password</h3>
                      <p className="text-xs text-slate-500 mt-0.5">{resetTargetUser.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setResetTargetUser(null)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">
                      New Password (minimum 8 characters)
                    </label>
                    <PasswordInput
                      autoFocus
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={resetPwDraft}
                      onChange={(e) => setResetPwDraft(e.target.value)}
                      placeholder="Enter new password"
                      className="w-full h-10 px-3 border border-slate-300 rounded-lg text-sm"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setResetTargetUser(null)}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy || resetPwDraft.length < 8}
                      className="px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 rounded-lg cursor-pointer"
                    >
                      Update Password
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}

        {tab === "access" && isAdmin && (
          <div className="space-y-4">
            <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-slate-900">Access Policy (Block List)</h2>
                  <p className="text-xs text-slate-500">
                    Team-wide access is ON by default. Everything listed below is blocked for members on the server.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={previewAsMember}
                    onChange={async (e) => {
                      const next = e.target.checked;
                      const res = await fetch("/api/admin/access", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "preview_member", enabled: next }),
                      });
                      if (res.ok) {
                        setPreviewAsMember(next);
                        setMessage(next ? "Preview as member enabled" : "Preview as member disabled");
                        void dispatch(fetchCurrentUser({ force: true }));
                      }
                    }}
                  />
                  Preview as member
                </label>
              </div>

              <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={accessPolicy.teamWideAccess}
                  onChange={(e) =>
                    setAccessPolicy({ ...accessPolicy, teamWideAccess: e.target.checked })
                  }
                />
                Team-wide access (all logged-in users see all connections, schools, and RFPs)
              </label>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700 block">Blocked Pages (comma-separated, e.g. /needs-review, /errors)</span>
                  <input
                    type="text"
                    value={accessPolicy.blockedPages.join(", ")}
                    onChange={(e) =>
                      setAccessPolicy({
                        ...accessPolicy,
                        blockedPages: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700 block">Blocked API Routes (e.g. /api/admin/hidden, /api/admin/jobs)</span>
                  <input
                    type="text"
                    value={accessPolicy.blockedApis.join(", ")}
                    onChange={(e) =>
                      setAccessPolicy({
                        ...accessPolicy,
                        blockedApis: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700 block">Blocked JSON Fields (e.g. confidence, notes, dueDate)</span>
                  <input
                    type="text"
                    value={accessPolicy.blockedFields.join(", ")}
                    onChange={(e) =>
                      setAccessPolicy({
                        ...accessPolicy,
                        blockedFields: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700 block">Blocked Actions (e.g. dismiss, restore, confirm, change_type)</span>
                  <input
                    type="text"
                    value={accessPolicy.blockedActions.join(", ")}
                    onChange={(e) =>
                      setAccessPolicy({
                        ...accessPolicy,
                        blockedActions: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </label>
              </div>

              <button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setMessage("");
                  try {
                    const res = await fetch("/api/admin/access", {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(accessPolicy),
                    });
                    const d = await res.json();
                    if (res.ok) {
                      setMessage("Access policy saved.");
                      if (Array.isArray(d.history)) setAccessHistory(d.history);
                    } else {
                      setMessage(d.error || "Failed to save access policy");
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
                className="px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-md text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                Save Access Policy
              </button>
            </div>

            <div className="bg-white p-4 rounded-xl border border-slate-200 space-y-2">
              <div className="font-semibold text-sm text-slate-900">Access Policy Change History</div>
              {accessHistory.length === 0 ? (
                <div className="text-xs text-slate-500">No changes recorded yet.</div>
              ) : (
                <div className="space-y-1 text-xs">
                  {accessHistory.map((h) => (
                    <div key={h.id} className="flex flex-wrap justify-between gap-2 py-1 border-b border-slate-100">
                      <span>
                        <strong>{h.actorEmail || "admin"}</strong>: {h.summary}
                      </span>
                      <span className="text-slate-400">{formatIstDate(h.createdAt)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "jobs" && jobs && (
          <div className="space-y-4">
            {jobs.syncStatus && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                {jobs.syncStatus.lagAlert && (
                  <div className="p-3 rounded-md bg-red-50 border border-red-300 text-xs text-red-900 font-medium">
                    Sync lag alert: PageCrawl has checks {jobs.syncStatus.lagMinutes} minutes newer than our latest data (&gt; 30 min). Click &ldquo;Sync now&rdquo; or check the worker.
                  </div>
                )}
                {jobs.syncStatus.portMismatchWarning && (
                  <div className="p-3 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-900 font-medium">
                    Port mismatch: web app is on port {jobs.syncStatus.webPort}, while configured URL port is {jobs.syncStatus.configuredUrlPort}. Forward ngrok to port {jobs.syncStatus.webPort}.
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900">
                      PageCrawl Sync &amp; Lag Monitor (Poll every {jobs.syncStatus.pollIntervalMinutes}m · Web Port {jobs.syncStatus.webPort})
                    </div>
                    <div className="text-xs text-slate-600 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                      <span>Newest check in our data: <strong>{formatIstDate(jobs.syncStatus.newestOurCheckAt)}</strong></span>
                      <span>Newest check in PageCrawl: <strong>{formatIstDate(jobs.syncStatus.newestPageCrawlAt)}</strong></span>
                      <span>Lag: <strong>{jobs.syncStatus.lagMinutes !== null ? `${jobs.syncStatus.lagMinutes} min` : "—"}</strong></span>
                    </div>
                    <div className="text-xs text-slate-600 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                      <span>Last webhook received: <strong>{formatIstDate(jobs.lastWebhookReceivedAt)}</strong></span>
                      <span>Last poll: <strong>{formatIstDate(jobs.syncStatus.lastPoll?.startedAt)}</strong></span>
                      <span>Last successful sync: <strong>{formatIstDate(jobs.syncStatus.lastSuccessfulSync?.finishedAt ?? jobs.syncStatus.lastSuccessfulSync?.startedAt)}</strong></span>
                    </div>
                    {jobs.syncStatus.lastSuccessfulSync && (
                      <div className="text-xs text-slate-600 mt-1">
                        Last sync result: checked {String(jobs.syncStatus.lastSuccessfulSync.summary?.checkedPages ?? 0)} pages, fetched {String(jobs.syncStatus.lastSuccessfulSync.summary?.checksFetched ?? 0)} checks, {String(jobs.syncStatus.lastSuccessfulSync.summary?.newChecks ?? 0)} new, {String(jobs.syncStatus.lastSuccessfulSync.summary?.alreadyKnown ?? 0)} already known, {String(jobs.syncStatus.lastSuccessfulSync.summary?.errorsCount ?? 0)} errors.
                      </div>
                    )}
                  </div>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setMessage("");
                      try {
                        const res = await fetch("/api/admin/jobs", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "sync_now" }),
                        });
                        const data = await res.json();
                        const s = data.result ?? {};
                        setMessage(
                          `Sync now complete: fetched=${s.checksFetched ?? 0}, new=${s.newChecks ?? 0}, alreadyKnown=${s.alreadyKnown ?? 0}, enqueued=${s.enqueued ?? 0}, errors=${s.errorsCount ?? 0}`
                        );
                        await loadAll();
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white rounded-md cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" /> Sync now
                  </button>
                </div>
              </div>
            )}

            {jobs.watchdog && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900">
                    PageCrawl Webhook Watchdog
                  </div>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setMessage("");
                      try {
                        const r = await fetch("/api/admin/jobs", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "check_webhook" }),
                        });
                        const data = await r.json();
                        setMessage(
                          r.ok
                            ? `Watchdog checked ${data.result?.connections?.length ?? 0} connection(s).`
                            : data.error || "Watchdog check failed"
                        );
                        await loadAll();
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white rounded-md cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Check webhook now
                  </button>
                </div>

                {jobs.watchdog.anyAlerts && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs space-y-1">
                    {jobs.watchdog.states.flatMap((s) =>
                      (s.alerts ?? []).map((a, idx) => (
                        <div key={`${s.connectionId}-${idx}`}>
                          <strong>{s.connectionName || `Connection #${s.connectionId}`}:</strong> {a.message}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {jobs.watchdog.states.length === 0 ? (
                  <div className="text-xs text-slate-500">
                    No watchdog checks recorded yet. Click &ldquo;Check webhook now&rdquo;.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {jobs.watchdog.states.map((st) => (
                      <div
                        key={st.connectionId}
                        className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="font-semibold text-slate-900 flex items-center gap-2">
                            <span>{st.connectionName || `Connection #${st.connectionId}`}</span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${!st.hookExists
                                ? "bg-red-100 text-red-800"
                                : st.hookActive
                                  ? "bg-emerald-100 text-emerald-800"
                                  : "bg-red-100 text-red-800"
                                }`}
                            >
                              {!st.hookExists ? "Missing" : st.hookActive ? "Active" : "Inactive"}
                            </span>
                            {st.hookExists && (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${st.hostMatches
                                  ? "bg-emerald-100 text-emerald-800"
                                  : "bg-amber-100 text-amber-900"
                                  }`}
                              >
                                {st.hostMatches ? "Host matches" : "Host mismatch"}
                              </span>
                            )}
                          </div>
                          <div className="text-slate-600 flex flex-wrap gap-3">
                            <span>Hook host (PageCrawl.io): <strong>{st.hookHost || "—"}</strong></span>
                            <span>Expected host (from env): <strong>{st.expectedHost || "—"}</strong></span>
                            <span>Status: <strong>{st.lastPcStatus || "—"}</strong></span>
                            <span>Events: <strong>{(st.eventsSubscribed ?? []).join(", ") || "—"}</strong></span>
                          </div>
                          <div className="text-slate-500 flex flex-wrap gap-3">
                            <span>Checked: {formatIstDate(st.checkedAt)}</span>
                            <span>Last accepted live webhook: {formatIstDate(st.lastAcceptedWebhookAt)}</span>
                            {st.selfHealResult && <span>Self-heal: {st.selfHealResult}</span>}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            disabled={busy || !st.hookExists}
                            onClick={async () => {
                              setBusy(true);
                              setMessage("");
                              try {
                                const r = await fetch("/api/admin/jobs", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    action: "send_webhook_test",
                                    connectionId: st.connectionId,
                                  }),
                                });
                                const data = await r.json();
                                setMessage(data.result?.message || "Test sent");
                                await loadAll();
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded text-xs font-medium cursor-pointer disabled:opacity-50"
                          >
                            Send test
                          </button>
                          {st.hookExists && !st.hostMatches && st.expectedHost && (
                            <button
                              disabled={busy}
                              onClick={async () => {
                                if (
                                  !window.confirm(
                                    `Update PageCrawl webhook URL host to "${st.expectedHost}" and enable it?`
                                  )
                                ) {
                                  return;
                                }
                                setBusy(true);
                                setMessage("");
                                try {
                                  const r = await fetch("/api/admin/jobs", {
                                    method: "POST",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({
                                      action: "update_webhook_url",
                                      connectionId: st.connectionId,
                                    }),
                                  });
                                  const data = await r.json();
                                  setMessage(data.result?.message || "Webhook URL updated");
                                  await loadAll();
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded text-xs font-medium cursor-pointer disabled:opacity-50"
                            >
                              Update webhook URL to current address
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {jobs.watchdog.logs.length > 0 && (
                  <div className="pt-2 border-t border-slate-200 space-y-1 text-xs">
                    <div className="font-semibold text-slate-700">Recent Watchdog &amp; Gap Recovery Log</div>
                    {jobs.watchdog.logs.slice(0, 8).map((lg) => (
                      <div key={lg.id} className="flex flex-wrap items-center justify-between gap-2 text-slate-600">
                        <span>
                          <strong className="uppercase">{lg.logKind}</strong>: {lg.message}
                          {lg.logKind === "gap_recovery" && lg.gapStartAt && lg.gapEndAt && (
                            <span className="text-slate-500 ml-1">
                              ({formatIstDate(lg.gapStartAt)} → {formatIstDate(lg.gapEndAt)}, recovered {lg.checksRecovered})
                            </span>
                          )}
                        </span>
                        <span className="text-slate-400">{formatIstDate(lg.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {jobs.unreadableSchools && jobs.unreadableSchools.length > 0 && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
                <div className="font-semibold text-slate-900 text-sm">
                  Schools With Zero / Unreadable Baseline Listings ({jobs.unreadableSchools.length} shown)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs">
                  {jobs.unreadableSchools.slice(0, 30).map((us) => (
                    <div key={us.id} className="p-2 rounded bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-800 truncate">{us.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 shrink-0">
                        {us.contentState === "unreadable" ? us.contentErrorReason || "unreadable" : "0 listings"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {queueStatus && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900">
                      Classification Queue Progress
                    </div>
                    <div className="text-xs text-slate-600">
                      Model: <span className="font-mono font-medium">{jobs.limiterStatus?.model || queueStatus.activeModel || "default"}</span> ·{" "}
                      Status:{" "}
                      <span className="font-semibold uppercase">
                        {jobs.limiterStatus?.queueMode ?? (queueStatus.isPaused ? "paused" : "running")}
                      </span>{" "}
                      · Last min:{" "}
                      <span className="font-semibold">
                        {jobs.limiterStatus?.callsLastMinute ?? 0}/{jobs.limiterStatus?.rpmLimit ?? queueStatus.rpm}
                      </span>{" "}
                      · Today:{" "}
                      <span className="font-semibold">
                        {jobs.limiterStatus?.callsToday ?? queueStatus.callsToday ?? 0}/{jobs.limiterStatus?.rpdLimit ?? 500}
                      </span>{" "}
                      (reserve {jobs.limiterStatus?.liveReserve ?? 60} for live) · Reset:{" "}
                      <span className="font-medium">{jobs.limiterStatus?.resetAtIst ?? "1:35 PM IST"}</span> · Est. left:{" "}
                      {queueStatus.etaMinutes} min
                    </div>
                    {jobs.limiterStatus && (
                      <div className="mt-1 text-xs text-slate-700 font-medium">
                        {jobs.limiterStatus.summaryLine}
                        {jobs.limiterStatus.last429Type && jobs.limiterStatus.last429At
                          ? ` · Last 429: ${jobs.limiterStatus.last429Type} at ${formatIstDate(jobs.limiterStatus.last429At)}`
                          : " · Last 429: none"}
                      </div>
                    )}
                    {
                      queueStatus.pausedUntil && new Date(queueStatus.pausedUntil) > new Date() && (
                        <div className="mt-1.5 px-3 py-2 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
                          Gemini quota reached for <span className="font-mono font-semibold">{queueStatus.activeModel || "model"}</span>. Resumes at{" "}
                          <span className="font-semibold">{formatIstDate(queueStatus.pausedUntil)}</span> ({queueStatus.pending + queueStatus.paused} waiting).
                        </div>
                      )
                    }
                    {queueStatus.pauseReason && !(queueStatus.pausedUntil && new Date(queueStatus.pausedUntil) > new Date()) && (
                      <div className="text-xs text-amber-700 mt-0.5">{queueStatus.pauseReason}</div>
                    )}
                  </div>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      await fetch("/api/admin/queue", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: queueStatus.isPaused ? "resume" : "pause",
                        }),
                      });
                      await loadAll();
                      setBusy(false);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${queueStatus.isPaused
                      ? "bg-emerald-600 text-white"
                      : "bg-amber-100 text-amber-900"
                      }`}
                  >
                    {queueStatus.isPaused ? "Resume Queue" : "Pause Queue"}
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  <div className="p-2.5 bg-slate-50 rounded border border-slate-200">
                    <div className="text-slate-500">Pending</div>
                    <div className="text-lg font-bold text-slate-900">{queueStatus.pending}</div>
                  </div>
                  <div className="p-2.5 bg-sky-50 rounded border border-sky-200">
                    <div className="text-sky-700">Processing</div>
                    <div className="text-lg font-bold text-sky-900">{queueStatus.processing}</div>
                  </div>
                  <div className="p-2.5 bg-emerald-50 rounded border border-emerald-200">
                    <div className="text-emerald-700">Done</div>
                    <div className="text-lg font-bold text-emerald-900">{queueStatus.done}</div>
                  </div>
                  <div className="p-2.5 bg-amber-50 rounded border border-amber-200">
                    <div className="text-amber-700">Paused / Quota</div>
                    <div className="text-lg font-bold text-amber-900">{queueStatus.paused}</div>
                  </div>
                  <div className="p-2.5 bg-red-50 rounded border border-red-200">
                    <div className="text-red-700">Failed</div>
                    <div className="text-lg font-bold text-red-900">{queueStatus.failed}</div>
                  </div>
                </div>
              </div>
            )}

            <div className="flex gap-2">
              <button
                disabled={busy}
                onClick={() => triggerJobAction({ action: "sheet_sync" })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Run Sheet Sync
              </button>
              <button
                disabled={busy}
                onClick={() => triggerJobAction({ action: "reconciliation" })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Run Reconciliation
              </button>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2 text-xs">
              {jobs.coverageAlert && (
                <div className="px-3 py-2 rounded bg-red-50 border border-red-300 text-red-900 font-semibold space-y-1">
                  <div>
                    ALERT: Coverage or Ingest Ledger Invariant Violation detected. Review immediately.
                  </div>
                  {jobs.ledgerInvariant && !jobs.ledgerInvariant.ok && (
                    <div className="text-[11px] font-mono">
                      Ledger violations: {jobs.ledgerInvariant.violations.join(" | ")}
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="font-semibold text-sm text-slate-900">Last Reconciliation &amp; 48h Coverage:</span>{" "}
                  {jobs.lastReconciliation ? (
                    <span className="text-slate-600">
                      {jobs.lastReconciliation.status} at {formatIstDate(jobs.lastReconciliation.startedAt)}
                    </span>
                  ) : (
                    <span className="text-slate-500">Not run yet</span>
                  )}
                </div>
                {jobs.lastReconciliation && (
                  <div className="flex flex-wrap gap-3 text-slate-700 font-mono">
                    <span>checked: {String(jobs.lastReconciliation.summary?.checkedPages ?? 0)}</span>
                    <span>missing: {String(jobs.lastReconciliation.summary?.missedCount ?? 0)}</span>
                    <span>recovered: {String(jobs.lastReconciliation.summary?.processedCount ?? 0)}</span>
                    <span>48h accounted: {String(jobs.lastReconciliation.summary?.coverageAccounted ?? 0)}/{String(jobs.lastReconciliation.summary?.coverageChecked ?? 0)}</span>
                    <span>hidden w/ signal: {String(jobs.lastReconciliation.summary?.hiddenWithSignalCount ?? 0)}</span>
                  </div>
                )}
              </div>
              {jobs.datasetStats && (
                <div className="pt-1 border-t border-slate-100 text-slate-700 font-mono flex flex-wrap gap-4">
                  <span>Labelled Dataset: {jobs.datasetStats.total} items</span>
                  <span>Deterministic RFP Recall: {jobs.datasetStats.recallPct}%</span>
                  <span>Precision: {jobs.datasetStats.precisionPct}%</span>
                </div>
              )}
            </div>

            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm">
                Recent Webhook Events
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5">ID</th>
                      <th className="px-4 py-2.5">Received</th>
                      <th className="px-4 py-2.5">Dedupe Key</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {jobs.recentWebhooks.map((w) => (
                      <tr key={w.id}>
                        <td className="px-4 py-2.5 font-mono text-xs">#{w.id}</td>
                        <td className="px-4 py-2.5 text-xs text-slate-600">
                          {formatIstDate(w.receivedAt)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs max-w-xs truncate">
                          {w.dedupeKey}
                        </td>
                        <td className="px-4 py-2.5 text-xs">{w.processStatus}</td>
                        <td className="px-4 py-2.5">
                          <button
                            disabled={busy}
                            onClick={() => triggerJobAction({ action: "replay", webhookEventId: w.id })}
                            className="px-2.5 py-1 text-xs bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                          >
                            Replay
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-sm">
                  Webhook Attempts (Last 50, 30-day retention)
                </span>
                <div className="text-xs text-slate-600 flex flex-wrap gap-4">
                  <span>Last webhook received: {formatIstDate(jobs.lastWebhookReceivedAt ?? null)}</span>
                  <span>Last webhook rejected: {formatIstDate(jobs.lastWebhookRejectedAt ?? null)}</span>
                </div>
              </div>
              {jobs.rejectionsWithoutAcceptLastHour && (
                <div className="mx-4 mt-3 px-3 py-2 rounded bg-amber-50 border border-amber-300 text-amber-900 text-xs font-medium">
                  Warning: Webhooks were rejected in the last hour with no accepted deliveries. Check the attempts below (bad token, bad signature, or stale timestamp).
                </div>
              )}
              {jobs.attemptCounts && Object.keys(jobs.attemptCounts).length > 0 && (
                <div className="px-4 py-2 border-b border-slate-100 flex flex-wrap gap-3 text-xs text-slate-600">
                  {Object.entries(jobs.attemptCounts).map(([resKey, cnt]) => (
                    <span key={resKey} className="px-2 py-0.5 bg-slate-100 rounded font-mono">
                      {resKey}: {cnt}
                    </span>
                  ))}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5">Time (IST)</th>
                      <th className="px-4 py-2.5">Connection</th>
                      <th className="px-4 py-2.5">Route</th>
                      <th className="px-4 py-2.5">Result</th>
                      <th className="px-4 py-2.5">HTTP</th>
                      <th className="px-4 py-2.5">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {(jobs.webhookAttempts ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-3 text-xs text-slate-500">
                          No webhook attempts recorded yet.
                        </td>
                      </tr>
                    ) : (
                      (jobs.webhookAttempts ?? []).map((a) => (
                        <tr key={a.id}>
                          <td className="px-4 py-2 text-xs text-slate-600">
                            {formatIstDate(a.attemptedAt)}
                          </td>
                          <td className="px-4 py-2 text-xs text-slate-700">
                            {a.connectionName ?? (a.connectionId ? `#${a.connectionId}` : "—")}
                          </td>
                          <td className="px-4 py-2 font-mono text-xs">{a.route}</td>
                          <td className="px-4 py-2 font-mono text-xs">{a.result}</td>
                          <td className="px-4 py-2 font-mono text-xs">{a.httpStatus}</td>
                          <td className="px-4 py-2 text-xs text-slate-600">{a.reason}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
