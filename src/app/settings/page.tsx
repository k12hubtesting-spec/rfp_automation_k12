"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Settings as SettingsIcon } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageHeader";
import { SettingsContentSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/Toaster";
import { AccessTab } from "@/components/admin/AccessTab";
import { AssignmentsTab } from "@/components/admin/AssignmentsTab";
import { ConnectionsTab } from "@/components/admin/ConnectionsTab";
import { JobsTab } from "@/components/admin/JobsTab";
import { MailboxesTab } from "@/components/admin/MailboxesTab";
import { SourcesTab } from "@/components/admin/SourcesTab";
import { UsersTab } from "@/components/admin/UsersTab";
import {
  type AccessHistoryRow,
  type AccessPolicyConfig,
  type AdminJobsData,
  type AdminTab,
  type AssignmentsAdminData,
  type ConnectionRow,
  type EmailSourceRow,
  type QueueProgressData,
  type SourceRow,
  type UserRow,
  readApiJson,
} from "@/components/admin/types";
import { useAppSelector } from "@/store/hooks";

export default function SettingsAndJobsPage() {
  const toast = useToast();
  const user = useAppSelector((s) => s.user);
  const isAdmin = user.role === "admin";

  const [tab, setTab] = useState<AdminTab>("jobs");
  const [tabLoading, setTabLoading] = useState(false);
  const [refreshingTab, setRefreshingTab] = useState(false);
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});

  const [accessPolicy, setAccessPolicy] = useState<AccessPolicyConfig>({
    teamWideAccess: true,
    blockedPages: [],
    blockedApis: [],
    blockedFields: [],
    blockedActions: [],
  });
  const [accessHistory, setAccessHistory] = useState<AccessHistoryRow[]>([]);
  const [previewAsMember, setPreviewAsMember] = useState(false);
  const [assignmentsData, setAssignmentsData] = useState<AssignmentsAdminData | null>(null);
  const [assignmentsPage, setAssignmentsPage] = useState(1);
  const [startFromDraft, setStartFromDraft] = useState("");
  const [users, setUsers] = useState<UserRow[]>([]);
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [emailSources, setEmailSources] = useState<EmailSourceRow[]>([]);
  const [queueStatus, setQueueStatus] = useState<QueueProgressData | null>(null);
  const [jobs, setJobs] = useState<AdminJobsData | null>(null);

  const loadedTabsRef = useRef<Set<AdminTab>>(new Set());
  const usersCountRef = useRef(0);
  const connectionsCountRef = useRef(0);

  const setMessage = useCallback(
    (msg: string, forceError?: boolean) => {
      if (!msg) return;
      const preview = msg.length > 140 ? `${msg.slice(0, 140)}...` : msg;
      const sanitizedForCheck = msg.replace(
        /(?:\b(?:failed|errors?)\s*[:=]\s*0\b|\b0\s+(?:errors?|failed)\b)/gi,
        ""
      );
      const hasFailureText =
        forceError === true
          ? true
          : forceError === false
            ? false
            : /fail|error|unauthorized|invalid|blocked|missing|unreadable|denied|permission/i.test(
                sanitizedForCheck
              );
      if (hasFailureText) {
        toast.error(preview);
      } else {
        toast.success(preview);
      }
    },
    [toast]
  );

  const isActionBusy = useCallback((key: string) => Boolean(busyActions[key]), [busyActions]);

  const runAction = useCallback(
    async (key: string, fn: () => Promise<void>) => {
      setBusyActions((prev) => ({ ...prev, [key]: true }));
      try {
        await fn();
      } catch (err) {
        setMessage(err instanceof Error ? err.message : "Action failed", true);
      } finally {
        setBusyActions((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [setMessage]
  );

  const loadTab = useCallback(
    async (targetTab: AdminTab, force = false, silent = false) => {
      if (!user.loaded) return;
      if (!force && loadedTabsRef.current.has(targetTab)) return;
      loadedTabsRef.current.add(targetTab);
      if (silent) {
        setRefreshingTab(true);
      } else {
        setTabLoading(true);
      }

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
          }
          return;
        }

        if (targetTab === "sources") {
          const sRes = await fetch("/api/admin/sources", { cache: "no-store" });
          if (sRes.ok) {
            const sData = await sRes.json();
            setSources(sData.sources ?? []);
          }
          return;
        }

        if (targetTab === "mailboxes" && isAdmin) {
          const needConns = connectionsCountRef.current === 0;
          const [eRes, cRes] = await Promise.all([
            fetch("/api/admin/email-sources", { cache: "no-store" }),
            needConns ? fetch("/api/admin/connections", { cache: "no-store" }) : Promise.resolve(null),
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

        if (targetTab === "assignments") {
          const needUsers = isAdmin && usersCountRef.current === 0;
          const [aRes, uRes] = await Promise.all([
            fetch(`/api/admin/assignments?page=${assignmentsPage}&limit=25`, { cache: "no-store" }),
            needUsers ? fetch("/api/admin/users", { cache: "no-store" }) : Promise.resolve(null),
          ]);
          if (aRes.ok) {
            const aData = (await aRes.json()) as AssignmentsAdminData;
            setAssignmentsData(aData);
            if (aData.settings?.startFrom) {
              setStartFromDraft(aData.settings.startFrom.slice(0, 16));
            }
          } else {
            const j = await readApiJson(aRes);
            setMessage(String(j.error || `Failed to load assignments (HTTP ${aRes.status})`), true);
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
          const uRes = await fetch("/api/admin/users", { cache: "no-store" });
          if (uRes.ok) {
            const uData = await uRes.json();
            const uItems = uData.items ?? [];
            usersCountRef.current = uItems.length;
            setUsers(uItems);
          }
          return;
        }

        if (targetTab === "access" && isAdmin) {
          const accRes = await fetch("/api/admin/access", { cache: "no-store" });
          if (accRes.ok) {
            const accData = await accRes.json();
            if (accData.policy) setAccessPolicy(accData.policy);
            if (Array.isArray(accData.history)) setAccessHistory(accData.history);
            setPreviewAsMember(Boolean(accData.previewAsMember));
          }
        }
      } catch (err) {
        setMessage(err instanceof Error ? err.message : "Failed to load settings tab", true);
      } finally {
        if (silent) {
          setRefreshingTab(false);
        } else {
          setTabLoading(false);
        }
      }
    },
    [user.loaded, isAdmin, assignmentsPage, setMessage]
  );

  const reload = useCallback(() => loadTab(tab, true, true), [loadTab, tab]);

  useEffect(() => {
    if (!user.loaded) return;
    void loadTab(tab, false, false);
  }, [user.loaded, tab, loadTab]);

  useEffect(() => {
    if (!user.loaded || tab !== "assignments") return;
    void loadTab("assignments", true, true);
  }, [assignmentsPage]); // eslint-disable-line react-hooks/exhaustive-deps

  const actionHelpers = {
    isActionBusy,
    runAction,
    setMessage,
    reload,
  };

  const tabs: Array<{ id: AdminTab; label: string }> = isAdmin
    ? [
        { id: "connections", label: "Connections" },
        { id: "sources", label: "Sources" },
        { id: "mailboxes", label: "Mailboxes" },
        { id: "assignments", label: "Assignments" },
        { id: "users", label: "Users" },
        { id: "access", label: "Access Control" },
        { id: "jobs", label: "Jobs & Sync" },
      ]
    : [
        { id: "sources", label: "Sources" },
        { id: "assignments", label: "Assignments" },
        { id: "jobs", label: "Jobs & Sync" },
      ];

  const isLoadingView = (!user.loaded && !user.error) || tabLoading;

  return (
    <AppShell>
      <div className="space-y-5">
        <PageHeader
          icon={SettingsIcon}
          title="Settings"
          badge={isAdmin ? "Admin Console" : "Workspace"}
          subtitle="Manage PageCrawl connections, integrated sources, sync jobs, assignments, and access control."
          actions={
            <>
              <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100/90 p-1 gap-0.5">
                {tabs.map((t) => {
                  const isActive = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTab(t.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer transition-all ${
                        isActive
                          ? "bg-white text-slate-900 shadow-xs font-semibold"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => void reload()}
                disabled={refreshingTab || isLoadingView}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingTab || isLoadingView ? "animate-spin text-sky-600" : ""}`} />
                {refreshingTab ? "Refreshing..." : "Refresh"}
              </button>
            </>
          }
        />

        {isLoadingView ? (
          <SettingsContentSkeleton tab={tab} />
        ) : (
          <div className="settings-modern space-y-5">
            {tab === "connections" && isAdmin && (
              <ConnectionsTab connections={connections} users={users} {...actionHelpers} />
            )}

            {tab === "sources" && <SourcesTab sources={sources} {...actionHelpers} />}

            {tab === "mailboxes" && isAdmin && (
              <MailboxesTab
                emailSources={emailSources}
                connections={connections}
                {...actionHelpers}
              />
            )}

            {tab === "assignments" && assignmentsData && (
              <AssignmentsTab
                assignmentsData={assignmentsData}
                setAssignmentsData={setAssignmentsData}
                startFromDraft={startFromDraft}
                setStartFromDraft={setStartFromDraft}
                onPageChange={setAssignmentsPage}
                {...actionHelpers}
              />
            )}

            {tab === "users" && isAdmin && <UsersTab users={users} {...actionHelpers} />}

            {tab === "access" && isAdmin && (
              <AccessTab
                accessPolicy={accessPolicy}
                setAccessPolicy={setAccessPolicy}
                accessHistory={accessHistory}
                setAccessHistory={setAccessHistory}
                previewAsMember={previewAsMember}
                setPreviewAsMember={setPreviewAsMember}
                {...actionHelpers}
              />
            )}

            {tab === "jobs" && jobs && (
              <JobsTab jobs={jobs} queueStatus={queueStatus} {...actionHelpers} />
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}
