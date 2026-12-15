"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { useToast } from "@/components/Toaster";
import { AccessTab } from "@/components/admin/AccessTab";
import { AssignmentsTab } from "@/components/admin/AssignmentsTab";
import { ConnectionsTab } from "@/components/admin/ConnectionsTab";
import { DuplicatesTab } from "@/components/admin/DuplicatesTab";
import { HiddenTab } from "@/components/admin/HiddenTab";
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
  type DuplicatePairRow,
  type EmailSourceRow,
  type HiddenItemRow,
  type QueueProgressData,
  type SourceRow,
  type UserRow,
  readApiJson,
} from "@/components/admin/types";
import { useAppSelector } from "@/store/hooks";

export default function AdminStatusPage() {
  const toast = useToast();
  const user = useAppSelector((s) => s.user);
  const isAdmin = user.role === "admin";

  const [tab, setTab] = useState<AdminTab>("jobs");
  const [tabLoading, setTabLoading] = useState(false);
  const [refreshingTab, setRefreshingTab] = useState(false);
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});
  const [message, setMessageState] = useState("");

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
  const [startFromDraft, setStartFromDraft] = useState("");
  const [users, setUsers] = useState<UserRow[]>([]);
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [emailSources, setEmailSources] = useState<EmailSourceRow[]>([]);
  const [duplicates, setDuplicates] = useState<DuplicatePairRow[]>([]);
  const [hiddenItems, setHiddenItems] = useState<HiddenItemRow[]>([]);
  const [queueStatus, setQueueStatus] = useState<QueueProgressData | null>(null);
  const [jobs, setJobs] = useState<AdminJobsData | null>(null);

  const loadedTabsRef = useRef<Set<AdminTab>>(new Set());
  const usersCountRef = useRef(0);
  const connectionsCountRef = useRef(0);

  const setMessage = useCallback(
    (msg: string, forceError = false) => {
      setMessageState(msg);
      if (!msg) return;
      const preview = msg.length > 140 ? `${msg.slice(0, 140)}...` : msg;
      if (
        forceError ||
        /fail|error|unauthorized|invalid|blocked|missing|unreadable|denied|permission/i.test(msg)
      ) {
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

                        if (targetTab === "duplicates") {
                          const dRes = await fetch("/api/admin/duplicates", { cache: "no-store" });
                          if (dRes.ok) {
                            const dData = await dRes.json();
                            setDuplicates(dData.items ?? []);
                          }
                          return;
                        }

                          if (targetTab === "assignments") {
                            const needUsers = isAdmin && usersCountRef.current === 0;
                            const [aRes, uRes] = await Promise.all([
                              fetch("/api/admin/assignments", { cache: "no-store" }),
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
                            setMessage(err instanceof Error ? err.message : "Failed to load workspace tab", true);
                          } finally {
                            if (silent) {
                              setRefreshingTab(false);
                            } else {
                              setTabLoading(false);
                            }
                          }
                        },
                        [user.loaded, isAdmin, setMessage]
  );

  const reload = useCallback(() => {
    void loadTab(tab, true, true);
  }, [loadTab, tab]);

  useEffect(() => {
    if (!user.loaded) return;
    void loadTab(tab, false, false);
  }, [user.loaded, tab, loadTab]);

  const actionHelpers = {
    isActionBusy,
    runAction,
    setMessage,
    reload,
  };

  const tabs: readonly AdminTab[] = isAdmin
    ?["connections", "sources", "mailboxes", "duplicates", "hidden", "assignments", "users", "access", "jobs"]
    : ["sources", "duplicates", "hidden", "assignments", "jobs"];

  return (
            <AppShell>
              <div className="space-y-5">
                {(!user.loaded || tabLoading) && (
                  <LoadingSpinner fullScreen label="Loading workspace..." />
                )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Admin Console</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Manage PageCrawl connections, integrated sources, sync jobs, assignments, and access control.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {tabs.map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg capitalize cursor-pointer transition-colors ${
                  tab === t
                    ? "bg-sky-600 text-white shadow-xs"
                    : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
              >
                {t}
              </button>
            ))}
            <button
              onClick={reload}
              disabled={refreshingTab}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700 cursor-pointer transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingTab ? "animate-spin" : ""}`} />{" "}
              {refreshingTab ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        {message && (
          <div className="p-3 bg-slate-900 text-slate-100 rounded-md text-xs font-mono overflow-x-auto">
            {message}
          </div>
        )}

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

        {tab === "duplicates" && <DuplicatesTab duplicates={duplicates} {...actionHelpers} />}

        {tab === "hidden" && (
          <HiddenTab
            hiddenItems={hiddenItems}
            setHiddenItems={setHiddenItems}
            {...actionHelpers}
          />
        )}

        {tab === "assignments" && assignmentsData && (
          <AssignmentsTab
            assignmentsData={assignmentsData}
            startFromDraft={startFromDraft}
            setStartFromDraft={setStartFromDraft}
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

                { tab === "jobs" && jobs && (
                  <JobsTab jobs={jobs} queueStatus={queueStatus} {...actionHelpers} />
      )
    }
      </div >
    </AppShell >
  );
}
