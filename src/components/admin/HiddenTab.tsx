"use client";

import { useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  PanelRightOpen,
  Search,
  XCircle,
} from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { SOURCE_DISPLAY_BADGES } from "@/lib/pipeline/updateLabels";
import { DiffPreviewBox } from "@/components/DiffPreviewBox";
import { type AdminTabActionHelpers, type HiddenItemRow, readApiJson } from "./types";

interface HiddenTabProps extends AdminTabActionHelpers {
  hiddenItems: HiddenItemRow[];
  setHiddenItems: React.Dispatch<React.SetStateAction<HiddenItemRow[]>>;
  showRawIso?: boolean;
  onInspectItem?: (item: HiddenItemRow) => void;
  onDecision?: (
    item: HiddenItemRow,
    action: "mark_new_rfp" | "mark_not_new_rfp"
  ) => Promise<void>;
  busyKey?: string | null;
}

const REASON_CATEGORY_BADGES: Record<string, { label: string; cls: string }> = {
  filtered_noise: { label: "Filtered Noise", cls: "bg-zinc-100 text-zinc-700 border-zinc-200" },
  not_relevant: { label: "Not Relevant", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  baseline: { label: "Baseline", cls: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  non_new_rfp: { label: "Other Change (Hidden)", cls: "bg-purple-50 text-purple-700 border-purple-200" },
};

function renderReviewStatusBadge(status?: "new" | "reviewed" | "flagged") {
  if (status === "reviewed") {
    return (
      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
        ✓ Reviewed
      </span>
    );
  }
  if (status === "flagged") {
    return (
      <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-semibold">
        ⚑ Flagged
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-semibold">
      New
    </span>
  );
}

export function HiddenTab({
  hiddenItems,
  setHiddenItems,
  isActionBusy,
  runAction,
  showRawIso = false,
  onInspectItem,
  onDecision,
  busyKey,
}: HiddenTabProps) {
  const [hiddenReasonFilter, setHiddenReasonFilter] = useState("");
  const [hiddenSchoolFilter, setHiddenSchoolFilter] = useState("");
  const [hiddenSampleMode, setHiddenSampleMode] = useState(false);

  return (
    <div className="space-y-4">
        <div className="p-4 rounded-2xl bg-white border border-slate-200/90 shadow-2xs flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={hiddenSchoolFilter}
              onChange={(e) => setHiddenSchoolFilter(e.target.value)}
              placeholder="Filter by school name..."
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <select
            value={hiddenReasonFilter}
            onChange={(e) => setHiddenReasonFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 font-medium"
          >
            <option value="">All Reasons</option>
            <option value="filtered_noise">Filtered Noise</option>
            <option value="not_relevant">Not Relevant</option>
            <option value="baseline">Baseline</option>
            <option value="non_new_rfp">Other Change (Hidden)</option>
          </select>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 font-medium cursor-pointer">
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-semibold disabled:opacity-50 cursor-pointer shadow-xs"
            >
              {isActionBusy("load_hidden") && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {isActionBusy("load_hidden") ? "Applying..." : "Apply Filters"}
            </button>
        </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Showing {hiddenItems.length} hidden items</span>
              </div>

                <div className="space-y-2.5">
                  {hiddenItems.length === 0 ? (
                      <div className="p-8 rounded-2xl bg-white border border-slate-200/90 text-center text-sm text-slate-500">
                        No hidden items match the selected filter.
                      </div>
                      ) : (
                              hiddenItems.map((h) => {
              const itemKey = `${h.refKind}:${h.id}`;
                            const sourceBadge =
                            SOURCE_DISPLAY_BADGES[h.sourceKey || "pagecrawl"] ?? SOURCE_DISPLAY_BADGES.pagecrawl;
                            const catBadge =
                            REASON_CATEGORY_BADGES[h.reasonCategory] ?? {
                              label: h.reasonCategory,
                            cls: "bg-slate-100 text-slate-700 border-slate-200",
                };
                            const isBusy = busyKey === itemKey;

                            return (
                            <div
                              key={itemKey}
                              onClick={() => onInspectItem?.(h)}
                              className={`p-4 rounded-2xl bg-white border border-slate-200/90 shadow-2xs space-y-2 transition-colors ${onInspectItem ? "cursor-pointer hover:border-sky-300" : ""
                                }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="space-y-1.5 min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    {h.schoolId ? (
                                      <Link
                                        href={`/schools/${h.schoolId}`}
                                        onClick={(e) => e.stopPropagation()}
                                        className="text-sm font-medium text-slate-900 hover:text-sky-700 hover:underline"
                                      >
                                        {h.school}
                                      </Link>
                                    ) : (
                                      <span className="text-sm font-medium text-slate-900">{h.school}</span>
                                    )}
                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${sourceBadge.cls}`}>
                                      {sourceBadge.label}
                                    </span>
                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${catBadge.cls}`}>
                                      {catBadge.label}
                                    </span>
                                    {renderReviewStatusBadge(h.reviewStatus)}
                                    {h.userTrainedNotRelevant ? (
                                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                                        ✓ AI Trained: Not New RFP
                                      </span>
                                    ) : (
                                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-semibold">
                                        Needs Review
                                      </span>
                                    )}
                                    {h.hasProcurementSignal && (
                                      <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[11px] font-semibold">
                                        Procurement Signal
                                      </span>
                                    )}
                                  </div>

                                  {(h.rfpId || h.rfpTitle) && (
                                    <div className="text-xs font-medium text-slate-800">
                                      {h.rfpId ? `${h.rfpId}: ` : ""}
                                      {h.rfpTitle || "—"}
                                      {h.dueDate ? ` (Due: ${h.dueDate})` : ""}
                                    </div>
                                  )}

                                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                                    <span>{formatIstDate(h.time, showRawIso)}</span>
                                    {h.schoolUrl && (
                                      <a
                                        href={h.schoolUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="inline-flex items-center gap-1 text-sky-600 hover:underline max-w-md truncate"
                                      >
                                        School Page <ExternalLink className="w-3 h-3 shrink-0" />
                                      </a>
                                    )}
                                    {h.pagecrawlLink && (
                                      <a
                                        href={h.pagecrawlLink}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="inline-flex items-center gap-1 text-sky-600 hover:underline"
                                      >
                                        PageCrawl <ExternalLink className="w-3 h-3 shrink-0" />
                                      </a>
                                    )}
                                    {onInspectItem && (
                                      <span className="inline-flex items-center gap-1 text-sky-700 font-medium">
                                        <PanelRightOpen className="w-3.5 h-3.5" />
                                        Click to inspect diff &amp; page context
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div
                                  className="flex flex-wrap items-center gap-2 shrink-0"
                                  onClick={(e) => e.stopPropagation()}
                                >
                      {onDecision && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void onDecision(h, "mark_new_rfp")}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                                      >
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        New RFP
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void onDecision(h, "mark_not_new_rfp")}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                                      >
                                        <XCircle className="w-3.5 h-3.5" />
                                        Not New RFP
                                      </button>
                                    </>
                                  )}

                                {(hiddenSampleMode || h.verdict) && (
                                  <>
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
                                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border disabled:opacity-50 cursor-pointer ${h.verdict === "correct_hide"
                                          ? "bg-emerald-600 text-white border-emerald-600"
                                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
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
                                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border disabled:opacity-50 cursor-pointer ${h.verdict === "wrongly_hidden"
                                          ? "bg-red-600 text-white border-red-600"
                                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                                        }`}
                                    >
                                      Wrongly hidden
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>

                            <div className="text-xs text-slate-700">
                              <span className="font-semibold text-slate-900">Filter Reason: </span>
                              {h.reason}
                            </div>

                            <DiffPreviewBox
                              summary={h.diffSummary}
                              fallbackText={h.changedLines}
                            />
                          </div>
                        );
            })
          )}
                      </div>
                    </div>
    </div>
                );
}
