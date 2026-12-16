"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { Pagination } from "@/components/Pagination";
import { type AdminTabActionHelpers, type AssignmentsAdminData, readApiJson } from "./types";

interface AssignmentsTabProps extends AdminTabActionHelpers {
  assignmentsData: AssignmentsAdminData;
  setAssignmentsData: React.Dispatch<React.SetStateAction<AssignmentsAdminData | null>>;
  startFromDraft: string;
  setStartFromDraft: (v: string) => void;
  onPageChange?: (nextPage: number) => void;
}

export function AssignmentsTab({
  assignmentsData,
  setAssignmentsData,
  startFromDraft,
  setStartFromDraft,
  onPageChange,
  isActionBusy,
  runAction,
  setMessage,
  reload,
}: AssignmentsTabProps) {
  const [reassignDrafts, setReassignDrafts] = useState<Record<number, string>>({});

  function applyFlushResultToState(d: Record<string, unknown>) {
    const positions = Array.isArray(d.positions)
      ? (d.positions as Array<{ id: number; rowNumber: number; index: number; dateHeader: string }>)
      : [];
    const errorsArr = Array.isArray(d.errors)
      ? (d.errors as Array<{ error?: string }>)
      : [];
    const failedCount = Number(d.failed ?? 0);
    const writtenMap = new Map(positions.map((p) => [p.id, p]));

    setAssignmentsData((prev) => {
      if (!prev) return prev;
      let deltaWrittenFromPending = 0;
      let deltaWrittenFromFailed = 0;
      const nowIso = new Date().toISOString();

      const nextAssignments = prev.assignments.map((row) => {
        const pos = writtenMap.get(row.id);
        if (!pos) return row;
        if (row.status === "pending_write") deltaWrittenFromPending++;
        else if (row.status === "failed") deltaWrittenFromFailed++;
        return {
          ...row,
          status: "written",
          sheetRowNumber: pos.rowNumber,
          sheetIndex: pos.index,
          dateHeader: pos.dateHeader,
          lastError: "",
          writtenAt: nowIso,
        };
      });

      return {
        ...prev,
        settings: {
          ...prev.settings,
          lastError: failedCount === 0 ? "" : String(errorsArr[0]?.error || prev.settings.lastError),
        },
        counts: {
          ...prev.counts,
          pendingWrite: Math.max(0, prev.counts.pendingWrite - deltaWrittenFromPending),
          failed: Math.max(0, prev.counts.failed - deltaWrittenFromFailed),
          written: prev.counts.written + positions.length,
        },
        assignments: nextAssignments,
      };
    });
  }

  return (
    <div className="space-y-4">
      {assignmentsData.settings.publicBaseUrlIsLocalhost && (
        <div className="p-3 bg-amber-50 border border-amber-300 rounded-md text-xs text-amber-900">
          <strong>Warning:</strong> PUBLIC_BASE_URL is currently localhost. Sheet links in column D will not open for teammates outside this machine. Set PUBLIC_BASE_URL or click <strong>Update Sheet Links</strong> from your live production URL.
        </div>
      )}

      {assignmentsData.settings.lastError && (
        <div className="p-3 bg-red-50 border border-red-300 rounded-md text-xs text-red-900">
          <strong>Last Sheet Write Error:</strong> {assignmentsData.settings.lastError}
          {assignmentsData.settings.lastErrorAt && (
            <span className="ml-2 text-red-700">
              ({formatIstDate(assignmentsData.settings.lastErrorAt)})
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Next in Rotation</div>
          <div className="text-lg font-bold text-slate-900 capitalize mt-1">
            {assignmentsData.settings.nextAssigneeName ?? "None active"}
          </div>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Pending Write</div>
          <div className="text-lg font-bold text-amber-700 mt-1">
            {assignmentsData.counts.pendingWrite}
          </div>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Written</div>
          <div className="text-lg font-bold text-emerald-700 mt-1">
            {assignmentsData.counts.written}
          </div>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Failed</div>
          <div className="text-lg font-bold text-red-700 mt-1">{assignmentsData.counts.failed}</div>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Reassigned</div>
          <div className="text-lg font-bold text-slate-600 mt-1">
            {assignmentsData.counts.reassigned}
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800">
            <input
              type="checkbox"
              disabled={isActionBusy("assign_writes_enabled")}
              checked={assignmentsData.settings.writesEnabled}
              onChange={(e) => {
                const checked = e.target.checked;
                void runAction("assign_writes_enabled", async () => {
                  const res = await fetch("/api/admin/assignments", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "update_settings", writesEnabled: checked }),
                  });
                  if (!res.ok) {
                    const j = await readApiJson(res);
                    throw new Error(
                      String(j.error || `Failed to update setting (HTTP ${res.status})`)
                    );
                  }
                  await reload();
                });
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
              type="button"
              disabled={isActionBusy("assign_start_time") || !startFromDraft}
              onClick={() =>
                void runAction("assign_start_time", async () => {
                  if (!startFromDraft) return;
                  const res = await fetch("/api/admin/assignments", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "update_settings",
                      startFrom: new Date(startFromDraft).toISOString(),
                    }),
                  });
                  const j = await readApiJson(res);
                  if (!res.ok) {
                    throw new Error(
                      String(j.error || `Failed to save start time (HTTP ${res.status})`)
                    );
                  }
                  setMessage("Updated start-assigning-from timestamp.");
                  await reload();
                })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 text-white rounded text-xs disabled:opacity-50 cursor-pointer"
            >
              {isActionBusy("assign_start_time") && <Loader2 className="w-3 h-3 animate-spin" />}
              {isActionBusy("assign_start_time") ? "Saving..." : "Save Start Time"}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isActionBusy("assign_reset_order")}
            onClick={() =>
              void runAction("assign_reset_order", async () => {
                const res = await fetch("/api/admin/assignments", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "reset_order" }),
                });
                const j = await readApiJson(res);
                if (!res.ok) {
                  throw new Error(
                    String(j.error || `Failed to reset order (HTTP ${res.status})`)
                  );
                }
                setMessage("Rotation order reset to start from first active person.");
                await reload();
              })
            }
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs border border-slate-300 rounded bg-white hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            {isActionBusy("assign_reset_order") && <Loader2 className="w-3 h-3 animate-spin" />}
            {isActionBusy("assign_reset_order") ? "Resetting..." : "Reset Order"}
          </button>
          <button
            type="button"
            disabled={isActionBusy("assign_rewrite_links")}
            onClick={() =>
              void runAction("assign_rewrite_links", async () => {
                const res = await fetch("/api/admin/assignments", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "rewrite_links", onlyStale: false }),
                });
                const d = await readApiJson(res);
                if (!res.ok) {
                  throw new Error(
                    String(d.error || `Update sheet links failed (HTTP ${res.status})`)
                  );
                }
                const rewritten = Number(d.rewritten ?? 0);
                setMessage(
                  `Updated ${rewritten} Sheet Column D link(s) to ${String(d.baseUrl || "current app URL")}.`
                );
                await reload();
              })
            }
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs border border-slate-300 rounded bg-white hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            {isActionBusy("assign_rewrite_links") && <Loader2 className="w-3 h-3 animate-spin" />}
            {isActionBusy("assign_rewrite_links") ? "Updating Links..." : "Update Sheet Links"}
          </button>
          <button
            type="button"
            disabled={isActionBusy("assign_flush_pending")}
            onClick={() =>
              void runAction("assign_flush_pending", async () => {
                const res = await fetch("/api/admin/assignments", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "flush_pending" }),
                });
                const d = await readApiJson(res);
                if (!res.ok) {
                  throw new Error(
                    String(d.error || `Flush pending failed (HTTP ${res.status})`)
                  );
                }
                const errorsArr = Array.isArray(d.errors)
                  ? (d.errors as Array<{ error?: string }>)
                  : [];
                const firstErr = errorsArr[0]?.error;
                const writtenCount = Number(d.written ?? 0);
                const failedCount = Number(d.failed ?? 0);
                applyFlushResultToState(d);
                setMessage(
                  failedCount > 0
                    ? `Flush pending: written=${writtenCount}, failed=${failedCount}${
                        firstErr ? ` (${firstErr})` : ""
                      }`
                    : d.skipped
                      ? `Flush pending skipped: ${String(d.reason || "disabled")}`
                      : `Flush pending: written=${writtenCount}, failed=0`,
                  failedCount > 0
                );
                await reload();
              })
            }
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-sky-600 text-white rounded hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
          >
            {isActionBusy("assign_flush_pending") && <Loader2 className="w-3 h-3 animate-spin" />}
            {isActionBusy("assign_flush_pending") ? "Writing..." : "Write Pending Now"}
          </button>
          <button
            type="button"
            disabled={isActionBusy("assign_retry_failed")}
            onClick={() =>
              void runAction("assign_retry_failed", async () => {
                const res = await fetch("/api/admin/assignments", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "retry_failed" }),
                });
                const d = await readApiJson(res);
                if (!res.ok) {
                  throw new Error(String(d.error || `Retry failed (HTTP ${res.status})`));
                }
                const errorsArr = Array.isArray(d.errors)
                  ? (d.errors as Array<{ error?: string }>)
                  : [];
                const firstErr = errorsArr[0]?.error;
                const writtenCount = Number(d.written ?? 0);
                const failedCount = Number(d.failed ?? 0);
                applyFlushResultToState(d);
                setMessage(
                  `Retry complete: written=${writtenCount}, failed=${failedCount}${
                    d.reason ? ` (${String(d.reason)})` : firstErr ? ` (${firstErr})` : ""
                  }`,
                  failedCount > 0
                );
                await reload();
              })
            }
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-amber-600 text-white rounded hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
          >
            {isActionBusy("assign_retry_failed") && <Loader2 className="w-3 h-3 animate-spin" />}
            {isActionBusy("assign_retry_failed") ? "Retrying..." : "Retry Failed"}
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
        <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider text-slate-600 uppercase">
          People &amp; Rotation Order
        </div>
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider uppercase text-slate-500">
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
                    disabled={isActionBusy(`assignee_user_${p.id}`)}
                    value={p.userId ?? ""}
                    onChange={(e) => {
                      const val = e.target.value ? Number(e.target.value) : null;
                      void runAction(`assignee_user_${p.id}`, async () => {
                        const res = await fetch("/api/admin/assignments", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "update_assignee", id: p.id, userId: val }),
                        });
                        if (!res.ok) {
                          const j = await readApiJson(res);
                          throw new Error(
                            String(j.error || `Failed to link user (HTTP ${res.status})`)
                          );
                        }
                        await reload();
                      });
                    }}
                    className="border border-slate-300 rounded px-2 py-1 text-xs disabled:opacity-50"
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
                    disabled={isActionBusy(`assignee_active_${p.id}`)}
                    checked={p.isActive}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      void runAction(`assignee_active_${p.id}`, async () => {
                        const res = await fetch("/api/admin/assignments", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "update_assignee",
                            id: p.id,
                            isActive: checked,
                          }),
                        });
                        if (!res.ok) {
                          const j = await readApiJson(res);
                          throw new Error(
                            String(j.error || `Failed to update active flag (HTTP ${res.status})`)
                          );
                        }
                        await reload();
                      });
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
        <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider text-slate-600 uppercase">
          Assignments ({assignmentsData.pagination?.total ?? assignmentsData.assignments.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider uppercase text-slate-500">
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
                    <td className="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">
                      {a.assignedDateIst}
                    </td>
                    <td className="px-3 py-2 text-xs font-medium capitalize">{a.assigneeName}</td>
                    <td className="px-3 py-2 text-xs">{a.schoolName}</td>
                    <td className="px-3 py-2 font-mono text-xs">{a.rfpNumber || "—"}</td>
                    <td className="px-3 py-2 text-xs max-w-xs truncate" title={a.rfpTitle}>
                      {a.rfpTitle}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[11px] ${
                          a.status === "written"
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
                        <div
                          className="text-[11px] text-red-700 mt-0.5 max-w-xs truncate"
                          title={a.lastError}
                        >
                          {a.lastError}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {a.status !== "reassigned" && a.status !== "withdrawn" && (
                        <div className="flex items-center gap-1">
                          <select
                            disabled={isActionBusy(`reassign_${a.id}`)}
                            value={reassignDrafts[a.id] ?? ""}
                            onChange={(e) =>
                              setReassignDrafts((prev) => ({ ...prev, [a.id]: e.target.value }))
                            }
                            className="border border-slate-300 rounded px-1.5 py-0.5 text-xs disabled:opacity-50"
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
                            type="button"
                            disabled={isActionBusy(`reassign_${a.id}`) || !reassignDrafts[a.id]}
                            onClick={() => {
                              const targetId = Number(reassignDrafts[a.id]);
                              if (!targetId) {
                                setMessage("Select an assignee before clicking Move.", true);
                                return;
                              }
                              void runAction(`reassign_${a.id}`, async () => {
                                const res = await fetch("/api/admin/assignments", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    action: "reassign",
                                    assignmentId: a.id,
                                    targetAssigneeId: targetId,
                                  }),
                                });
                                const data = await readApiJson(res);
                                if (!res.ok) {
                                  throw new Error(
                                    typeof data.error === "string"
                                      ? data.error
                                      : `Failed to reassign RFP (HTTP ${res.status})`
                                  );
                                }
                                setReassignDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[a.id];
                                  return next;
                                });
                                const flush = data.flush as
                                  | {
                                      skipped?: boolean;
                                      reason?: string;
                                      written?: number;
                                      failed?: number;
                                      errors?: Array<{ error?: string }>;
                                    }
                                  | undefined;
                                const assignmentObj = data.assignment as
                                  | { assigneeName?: string }
                                  | undefined;
                                const targetName = assignmentObj?.assigneeName || "assignee";
                                if (flush?.failed && flush.failed > 0) {
                                  const firstErr = flush.errors?.[0]?.error || "Sheet write failed";
                                  setMessage(
                                    `Reassigned to ${targetName}, but sheet write failed: ${firstErr}`,
                                    true
                                  );
                                } else if (flush?.skipped) {
                                  setMessage(
                                    `Reassigned to ${targetName} (sheet write skipped: ${
                                      flush.reason || "disabled"
                                    }).`
                                  );
                                } else {
                                  setMessage(
                                    `Reassigned RFP to ${targetName} (written=${flush?.written ?? 0}).`
                                  );
                                }
                                await reload();
                              });
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-800 text-white rounded text-[11px] disabled:opacity-50 cursor-pointer"
                          >
                            {isActionBusy(`reassign_${a.id}`) && (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            )}
                            {isActionBusy(`reassign_${a.id}`) ? "Moving..." : "Move"}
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
        {onPageChange && (
          <Pagination
            page={assignmentsData.pagination?.page ?? 1}
            totalPages={assignmentsData.pagination?.totalPages ?? 1}
            total={assignmentsData.pagination?.total ?? assignmentsData.assignments.length}
            onPageChange={onPageChange}
            itemLabel="assignments"
          />
        )}
      </div>
    </div>
  );
}
