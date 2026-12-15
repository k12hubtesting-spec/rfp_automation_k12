"use client";

import { useState } from "react";
import { Loader2, PanelRightOpen } from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { DiffPreviewBox } from "@/components/DiffPreviewBox";
import { type AdminTabActionHelpers, type HiddenItemRow, readApiJson } from "./types";

interface HiddenTabProps extends AdminTabActionHelpers {
  hiddenItems: HiddenItemRow[];
  setHiddenItems: React.Dispatch<React.SetStateAction<HiddenItemRow[]>>;
  onInspectChange?: (changeId: number) => void;
}

export function HiddenTab({
  hiddenItems,
  setHiddenItems,
  isActionBusy,
  runAction,
  setMessage,
  onInspectChange,
}: HiddenTabProps) {
  const [hiddenReasonFilter, setHiddenReasonFilter] = useState("");
  const [hiddenSchoolFilter, setHiddenSchoolFilter] = useState("");
  const [hiddenSampleMode, setHiddenSampleMode] = useState(false);

  return (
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
          disabled={isActionBusy("load_hidden")}
          onClick={() =>
            void runAction("load_hidden", async () => {
              const p = new URLSearchParams();
              if (hiddenReasonFilter) p.set("reason", hiddenReasonFilter);
              if (hiddenSchoolFilter) p.set("school", hiddenSchoolFilter);
              if (hiddenSampleMode) p.set("sample", "20");
              const res = await fetch(`/api/admin/hidden?${p.toString()}`, { cache: "no-store" });
              const j = await readApiJson(res);
              if (!res.ok) {
                throw new Error(
                  String(j.error || `Failed to load hidden items (HTTP ${res.status})`)
                );
              }
              setHiddenItems((j.items as HiddenItemRow[]) ?? []);
            })
          }
          className="inline-flex items-center gap-1 px-3 py-1.5 bg-sky-600 text-white rounded text-xs font-medium disabled:opacity-50 cursor-pointer"
        >
          {isActionBusy("load_hidden") && <Loader2 className="w-3 h-3 animate-spin" />}
          {isActionBusy("load_hidden") ? "Loading..." : "Load Hidden Items"}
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
                    <span className="text-slate-500">
                      ({h.school}, {formatIstDate(h.time)})
                    </span>{" "}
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
                    {h.refKind === "rfp_change" && onInspectChange && (
                      <button
                        type="button"
                        onClick={() => onInspectChange(h.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-100 rounded text-[11px] font-medium cursor-pointer"
                      >
                        <PanelRightOpen className="w-3 h-3" />
                        Inspect diff
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isActionBusy(`hidden_restore_${h.refKind}_${h.id}`)}
                      onClick={() =>
                        void runAction(`hidden_restore_${h.refKind}_${h.id}`, async () => {
                          const res = await fetch("/api/admin/hidden", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ action: "restore", refKind: h.refKind, id: h.id }),
                          });
                          if (!res.ok) {
                            const j = await readApiJson(res);
                            throw new Error(String(j.error || `Restore failed (HTTP ${res.status})`));
                          }
                          setMessage(`Restored ${h.refKind} #${h.id} to Needs Review`);
                          setHiddenItems((prev) =>
                            prev.filter((x) => !(x.refKind === h.refKind && x.id === h.id))
                          );
                        })
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 bg-amber-600 text-white rounded text-[11px] disabled:opacity-50 cursor-pointer"
                    >
                      {isActionBusy(`hidden_restore_${h.refKind}_${h.id}`) && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      Restore
                    </button>
                    <button
                      type="button"
                      disabled={isActionBusy(`hidden_verdict_${h.refKind}_${h.id}`)}
                      onClick={() =>
                        void runAction(`hidden_verdict_${h.refKind}_${h.id}`, async () => {
                          const res = await fetch("/api/admin/hidden", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              action: "verdict",
                              refKind: h.refKind,
                              id: h.id,
                              verdict: "correct_hide",
                            }),
                          });
                          if (!res.ok) {
                            const j = await readApiJson(res);
                            throw new Error(String(j.error || `Save verdict failed (HTTP ${res.status})`));
                          }
                          setHiddenItems((prev) =>
                            prev.map((x) =>
                              x.refKind === h.refKind && x.id === h.id
                                ? { ...x, verdict: "correct_hide" }
                                : x
                            )
                          );
                        })
                      }
                      className={`px-2 py-1 rounded text-[11px] border disabled:opacity-50 cursor-pointer ${h.verdict === "correct_hide"
                        ? "bg-emerald-600 text-white"
                        : "bg-white text-slate-700"
                        }`}
                    >
                      Correct hide
                    </button>
                    <button
                      type="button"
                      disabled={isActionBusy(`hidden_verdict_${h.refKind}_${h.id}`)}
                      onClick={() =>
                        void runAction(`hidden_verdict_${h.refKind}_${h.id}`, async () => {
                          const res = await fetch("/api/admin/hidden", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              action: "verdict",
                              refKind: h.refKind,
                              id: h.id,
                              verdict: "wrongly_hidden",
                            }),
                          });
                          if (!res.ok) {
                            const j = await readApiJson(res);
                            throw new Error(String(j.error || `Save verdict failed (HTTP ${res.status})`));
                          }
                          setHiddenItems((prev) =>
                            prev.map((x) =>
                              x.refKind === h.refKind && x.id === h.id
                                ? { ...x, verdict: "wrongly_hidden" }
                                : x
                            )
                          );
                        })
                      }
                      className={`px-2 py-1 rounded text-[11px] border disabled:opacity-50 cursor-pointer ${h.verdict === "wrongly_hidden"
                        ? "bg-red-600 text-white"
                        : "bg-white text-slate-700"
                        }`}
                    >
                      Wrongly hidden
                    </button>
                  </div>
                </div>
                <div className="text-slate-600">Reason: {h.reason}</div>
                <DiffPreviewBox fallbackText={h.changedLines} compact />
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
