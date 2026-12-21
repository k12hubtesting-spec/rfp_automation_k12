"use client";

import { Loader2, Play, RefreshCw } from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import {
  type AdminJobsData,
  type AdminTabActionHelpers,
  type QueueProgressData,
  readApiJson,
} from "./types";

interface JobsTabProps extends AdminTabActionHelpers {
  jobs: AdminJobsData;
  queueStatus: QueueProgressData | null;
}

export function JobsTab({
  jobs,
  queueStatus,
  isActionBusy,
  runAction,
  setMessage,
  reload,
}: JobsTabProps) {
  function triggerJobAction(body: Record<string, unknown>, actionKey: string) {
    void runAction(actionKey, async () => {
      setMessage("");
      const res = await fetch("/api/admin/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await readApiJson(res);
      if (!res.ok || json.ok === false) {
        throw new Error(String(json.error || `Job action failed (HTTP ${res.status})`));
      }
      const resObj = (json.result ?? json) as Record<string, unknown>;
      setMessage(typeof resObj.message === "string" ? resObj.message : JSON.stringify(resObj));
      reload();
      if (json.background) {
        setTimeout(() => reload(), 3000);
        setTimeout(() => reload(), 8000);
      }
    });
  }

  return (
    <div className="space-y-4">
      {jobs.syncStatus && (
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-3">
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
                <span>
                  Newest check in our data:{" "}
                  <strong>{formatIstDate(jobs.syncStatus.newestOurCheckAt)}</strong>
                </span>
                <span>
                  Newest check in PageCrawl:{" "}
                  <strong>{formatIstDate(jobs.syncStatus.newestPageCrawlAt)}</strong>
                </span>
                <span>
                  Lag:{" "}
                  <strong>
                    {jobs.syncStatus.lagMinutes !== null
                      ? `${jobs.syncStatus.lagMinutes} min`
                      : "—"}
                  </strong>
                </span>
              </div>
              <div className="text-xs text-slate-600 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  Last webhook received:{" "}
                  <strong>{formatIstDate(jobs.lastWebhookReceivedAt)}</strong>
                </span>
                <span>
                  Last poll: <strong>{formatIstDate(jobs.syncStatus.lastPoll?.startedAt)}</strong>
                </span>
                <span>
                  Last successful sync:{" "}
                  <strong>
                    {formatIstDate(
                      jobs.syncStatus.lastSuccessfulSync?.finishedAt ??
                        jobs.syncStatus.lastSuccessfulSync?.startedAt
                    )}
                  </strong>
                </span>
              </div>
              {jobs.syncStatus.lastSuccessfulSync && (
                <div className="text-xs text-slate-600 mt-1">
                  Last sync result: checked{" "}
                  {String(jobs.syncStatus.lastSuccessfulSync.summary?.checkedPages ?? 0)} pages,
                  fetched {String(jobs.syncStatus.lastSuccessfulSync.summary?.checksFetched ?? 0)}{" "}
                  checks, {String(jobs.syncStatus.lastSuccessfulSync.summary?.newChecks ?? 0)} new,{" "}
                  {String(jobs.syncStatus.lastSuccessfulSync.summary?.alreadyKnown ?? 0)} already
                  known, {String(jobs.syncStatus.lastSuccessfulSync.summary?.errorsCount ?? 0)}{" "}
                  errors.
                </div>
              )}
            </div>
            <button
              disabled={isActionBusy("sync_now")}
              onClick={() =>
                void runAction("sync_now", async () => {
                  setMessage("");
                  const res = await fetch("/api/admin/jobs", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "sync_now" }),
                  });
                  const data = await readApiJson(res);
                  if (!res.ok || data.ok === false) {
                    throw new Error(String(data.error || `Sync now failed (HTTP ${res.status})`));
                  }
                  const s = (data.result ?? {}) as Record<string, unknown>;
                  if (data.background && typeof s.message === "string") {
                    setMessage(s.message);
                    reload();
                    setTimeout(() => reload(), 3000);
                    setTimeout(() => reload(), 8000);
                  } else {
                    setMessage(
                      `Sync now complete: fetched=${String(s.checksFetched ?? 0)}, new=${String(s.newChecks ?? 0)}, alreadyKnown=${String(s.alreadyKnown ?? 0)}, enqueued=${String(s.enqueued ?? 0)}, errors=${String(s.errorsCount ?? 0)}`
                    );
                    reload();
                  }
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white rounded-md cursor-pointer"
            >
              {isActionBusy("sync_now") ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}{" "}
              {isActionBusy("sync_now") ? "Syncing..." : "Sync now"}
            </button>
          </div>
        </div>
      )}

      {jobs.watchdog && (
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-slate-900">PageCrawl Webhook Watchdog</div>
            <button
              disabled={isActionBusy("check_webhook")}
              onClick={() =>
                void runAction("check_webhook", async () => {
                  setMessage("");
                  const r = await fetch("/api/admin/jobs", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "check_webhook" }),
                  });
                  const data = await readApiJson(r);
                  if (!r.ok || data.ok === false) {
                    throw new Error(
                      String(data.error || `Watchdog check failed (HTTP ${r.status})`)
                    );
                  }
                  const resultObj = data.result as { connections?: unknown[] } | undefined;
                  setMessage(
                    `Watchdog checked ${resultObj?.connections?.length ?? 0} connection(s).`
                  );
                  reload();
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white rounded-md cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isActionBusy("check_webhook") ? "animate-spin" : ""}`}
              />{" "}
              {isActionBusy("check_webhook") ? "Checking..." : "Check webhook now"}
            </button>
          </div>

          {jobs.watchdog.anyAlerts && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs space-y-1">
              {jobs.watchdog.states.flatMap((s) =>
                (s.alerts ?? []).map((a, idx) => (
                  <div key={`${s.connectionId}-${idx}`}>
                    <strong>{s.connectionName || `Connection #${s.connectionId}`}:</strong>{" "}
                    {a.message}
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
                        className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          !st.hookExists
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
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            st.hostMatches
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-amber-100 text-amber-900"
                          }`}
                        >
                          {st.hostMatches ? "Host matches" : "Host mismatch"}
                        </span>
                      )}
                    </div>
                    <div className="text-slate-600 flex flex-wrap gap-3">
                      <span>
                        Hook host (PageCrawl.io): <strong>{st.hookHost || "—"}</strong>
                      </span>
                      <span>
                        Expected host (from env): <strong>{st.expectedHost || "—"}</strong>
                      </span>
                      <span>
                        Status: <strong>{st.lastPcStatus || "—"}</strong>
                      </span>
                      <span>
                        Events: <strong>{(st.eventsSubscribed ?? []).join(", ") || "—"}</strong>
                      </span>
                    </div>
                    <div className="text-slate-500 flex flex-wrap gap-3">
                      <span>Checked: {formatIstDate(st.checkedAt)}</span>
                      <span>
                        Last accepted live webhook: {formatIstDate(st.lastAcceptedWebhookAt)}
                      </span>
                      {st.selfHealResult && <span>Self-heal: {st.selfHealResult}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      disabled={isActionBusy(`send_test_${st.connectionId}`) || !st.hookExists}
                      onClick={() =>
                        void runAction(`send_test_${st.connectionId}`, async () => {
                          setMessage("");
                          const r = await fetch("/api/admin/jobs", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              action: "send_webhook_test",
                              connectionId: st.connectionId,
                            }),
                          });
                          const data = await readApiJson(r);
                          const resultObj = data.result as { message?: string } | undefined;
                          if (!r.ok || data.ok === false) {
                            throw new Error(
                              String(resultObj?.message || data.error || `Test failed (HTTP ${r.status})`)
                            );
                          }
                          setMessage(resultObj?.message || "Test sent");
                          reload();
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded text-xs font-medium cursor-pointer disabled:opacity-50"
                    >
                      {isActionBusy(`send_test_${st.connectionId}`) && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      {isActionBusy(`send_test_${st.connectionId}`) ? "Sending..." : "Send test"}
                    </button>
                    {st.hookExists && !st.hostMatches && st.expectedHost && (
                      <button
                        disabled={isActionBusy(`update_hook_url_${st.connectionId}`)}
                        onClick={() => {
                          if (
                            !window.confirm(
                              `Update PageCrawl webhook URL host to "${st.expectedHost}" and enable it?`
                            )
                          ) {
                            return;
                          }
                          void runAction(`update_hook_url_${st.connectionId}`, async () => {
                            setMessage("");
                            const r = await fetch("/api/admin/jobs", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                action: "update_webhook_url",
                                connectionId: st.connectionId,
                              }),
                            });
                            const data = await readApiJson(r);
                            const resultObj = data.result as { message?: string } | undefined;
                            if (!r.ok || data.ok === false) {
                              throw new Error(
                                String(
                                  resultObj?.message || data.error || `Update failed (HTTP ${r.status})`
                                )
                              );
                            }
                            setMessage(resultObj?.message || "Webhook URL updated");
                            reload();
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        {isActionBusy(`update_hook_url_${st.connectionId}`) && (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        )}
                        {isActionBusy(`update_hook_url_${st.connectionId}`)
                          ? "Updating..."
                          : "Update webhook URL to current address"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {jobs.watchdog.logs.length > 0 && (
            <div className="pt-2 border-t border-slate-200 space-y-1 text-xs">
              <div className="font-semibold text-slate-700">
                Recent Watchdog &amp; Gap Recovery Log
              </div>
              {jobs.watchdog.logs.slice(0, 8).map((lg) => (
                <div
                  key={lg.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-slate-600"
                >
                  <span>
                    <strong className="uppercase">{lg.logKind}</strong>: {lg.message}
                    {lg.logKind === "gap_recovery" && lg.gapStartAt && lg.gapEndAt && (
                      <span className="text-slate-500 ml-1">
                        ({formatIstDate(lg.gapStartAt)} → {formatIstDate(lg.gapEndAt)}, recovered{" "}
                        {lg.checksRecovered})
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
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-2">
          <div className="font-semibold text-slate-900 text-sm">
            Schools With Zero / Unreadable Baseline Listings ({jobs.unreadableSchools.length} shown)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs">
            {jobs.unreadableSchools.slice(0, 30).map((us) => (
              <div
                key={us.id}
                className="p-2 rounded bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
              >
                <span className="font-medium text-slate-800 truncate">{us.name}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 shrink-0">
                  {us.contentState === "unreadable"
                    ? us.contentErrorReason || "unreadable"
                    : "0 listings"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {queueStatus && (
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-900">Classification Queue Progress</div>
              <div className="text-xs text-slate-600">
                Model:{" "}
                <span className="font-mono font-medium">
                  {jobs.limiterStatus?.model || queueStatus.activeModel || "default"}
                </span>{" "}
                · Status:{" "}
                <span className="font-semibold uppercase">
                  {jobs.limiterStatus?.queueMode ?? (queueStatus.isPaused ? "paused" : "running")}
                </span>{" "}
                · Last min:{" "}
                <span className="font-semibold">
                  {jobs.limiterStatus?.callsLastMinute ?? 0}/
                  {jobs.limiterStatus?.rpmLimit ?? queueStatus.rpm}
                </span>{" "}
                · Today:{" "}
                <span className="font-semibold">
                  {jobs.limiterStatus?.callsToday ?? queueStatus.callsToday ?? 0}/
                  {jobs.limiterStatus?.rpdLimit ?? 500}
                </span>{" "}
                (reserve {jobs.limiterStatus?.liveReserve ?? 60} for live) · Reset:{" "}
                <span className="font-medium">
                  {jobs.limiterStatus?.resetAtIst ?? "1:35 PM IST"}
                </span>{" "}
                · Est. left: {queueStatus.etaMinutes} min
              </div>
              {jobs.limiterStatus && (
                <div className="mt-1 text-xs text-slate-700 font-medium">
                  {jobs.limiterStatus.summaryLine}
                  {jobs.limiterStatus.last429Type && jobs.limiterStatus.last429At
                    ? ` · Last 429: ${jobs.limiterStatus.last429Type} at ${formatIstDate(jobs.limiterStatus.last429At)}`
                    : " · Last 429: none"}
                </div>
              )}
              {queueStatus.pausedUntil && new Date(queueStatus.pausedUntil) > new Date() && (
                <div className="mt-1.5 px-3 py-2 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Gemini quota reached for{" "}
                  <span className="font-mono font-semibold">
                    {queueStatus.activeModel || "model"}
                  </span>
                  . Resumes at{" "}
                  <span className="font-semibold">{formatIstDate(queueStatus.pausedUntil)}</span> (
                  {queueStatus.pending + queueStatus.paused} waiting).
                </div>
              )}
              {queueStatus.pauseReason &&
                !(queueStatus.pausedUntil && new Date(queueStatus.pausedUntil) > new Date()) && (
                  <div className="text-xs text-amber-700 mt-0.5">{queueStatus.pauseReason}</div>
                )}
            </div>
            <div className="flex items-center gap-2">
              <button
                disabled={isActionBusy("process_pending")}
                onClick={() => triggerJobAction({ action: "process_pending" }, "process_pending")}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-sky-600 hover:bg-sky-700 text-white rounded-md disabled:opacity-50 cursor-pointer"
              >
                {isActionBusy("process_pending") ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Play className="w-3 h-3" />
                )}
                {isActionBusy("process_pending") ? "Processing..." : "Process Pending Now"}
              </button>
              <button
                disabled={isActionBusy("toggle_queue")}
                onClick={() =>
                  void runAction("toggle_queue", async () => {
                    const res = await fetch("/api/admin/queue", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: queueStatus.isPaused ? "resume" : "pause",
                      }),
                    });
                    if (!res.ok) {
                      const j = await readApiJson(res);
                      throw new Error(
                        String(j.error || `Queue toggle failed (HTTP ${res.status})`)
                      );
                    }
                    reload();
                  })
                }
                className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md disabled:opacity-50 cursor-pointer ${
                  queueStatus.isPaused
                    ? "bg-emerald-600 text-white"
                    : "bg-amber-100 text-amber-900"
                }`}
              >
                {isActionBusy("toggle_queue") && <Loader2 className="w-3 h-3 animate-spin" />}
                {isActionBusy("toggle_queue")
                  ? "Updating..."
                  : queueStatus.isPaused
                    ? "Resume Queue"
                    : "Pause Queue"}
              </button>
            </div>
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
          disabled={isActionBusy("sheet_sync")}
          onClick={() => triggerJobAction({ action: "sheet_sync" }, "sheet_sync")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
        >
          {isActionBusy("sheet_sync") ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5" />
          )}{" "}
          {isActionBusy("sheet_sync") ? "Syncing..." : "Run Sheet Sync"}
        </button>
        <button
          disabled={isActionBusy("reconciliation")}
          onClick={() => triggerJobAction({ action: "reconciliation" }, "reconciliation")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
        >
          {isActionBusy("reconciliation") ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5" />
          )}{" "}
          {isActionBusy("reconciliation") ? "Reconciling..." : "Run Reconciliation"}
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-2 text-xs">
        {jobs.coverageAlert && (
          <div className="px-3 py-2 rounded bg-red-50 border border-red-300 text-red-900 font-semibold space-y-1">
            <div>
              ALERT: Coverage or Ingest Ledger Invariant Violation detected. Review immediately.
            </div>
            {Array.isArray(jobs.coverageReasons) && jobs.coverageReasons.length > 0 && (
              <ul className="text-[11px] font-normal list-disc pl-4 space-y-0.5">
                {jobs.coverageReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            )}
            {jobs.ledgerInvariant && !jobs.ledgerInvariant.ok && (
              <div className="text-[11px] font-mono">
                Ledger violations: {jobs.ledgerInvariant.violations.join(" | ")}
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="font-semibold text-sm text-slate-900">
              Last Reconciliation &amp; 48h Coverage:
            </span>{" "}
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
              <span>
                recovered: {String(jobs.lastReconciliation.summary?.processedCount ?? 0)}
              </span>
              <span>
                48h accounted: {String(jobs.lastReconciliation.summary?.coverageAccounted ?? 0)}/
                {String(jobs.lastReconciliation.summary?.coverageChecked ?? 0)}
              </span>
              <span>
                hidden w/ signal: {String(jobs.lastReconciliation.summary?.hiddenWithSignalCount ?? 0)}
              </span>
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

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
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
                <tr
                  key={w.id}
                  className={w.processStatus === "failed" || w.processStatus === "error" ? "bg-red-50/50" : undefined}
                >
                  <td className="px-4 py-2.5 font-mono text-xs">#{w.id}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">
                    {formatIstDate(w.receivedAt)}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs max-w-xs truncate">{w.dedupeKey}</td>
                  <td className="px-4 py-2.5 text-xs">
                    <span
                      className={
                        w.processStatus === "failed" || w.processStatus === "error"
                          ? "inline-block px-1.5 py-0.5 rounded bg-red-100 text-red-800 font-semibold"
                          : w.processStatus === "processed"
                            ? "text-emerald-700 font-medium"
                            : "text-amber-700 font-medium"
                      }
                    >
                      {w.processStatus}
                    </span>
                    {w.error && (
                      <div className="text-[11px] text-red-700 mt-0.5 max-w-xs truncate" title={w.error}>
                        {w.error}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <button
                      disabled={isActionBusy(`replay_${w.id}`)}
                      onClick={() =>
                        triggerJobAction({ action: "replay", webhookEventId: w.id }, `replay_${w.id}`)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded cursor-pointer"
                    >
                      {isActionBusy(`replay_${w.id}`) && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      {isActionBusy(`replay_${w.id}`) ? "Replaying..." : "Replay"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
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
  );
}
