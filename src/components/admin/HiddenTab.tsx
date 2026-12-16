"use client";

import { useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ExternalLink,
  PanelRightOpen,
  RotateCcw,
  Search,
  XCircle,
} from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { SOURCE_DISPLAY_BADGES } from "@/lib/pipeline/updateLabels";
import { DiffPreviewBox } from "@/components/DiffPreviewBox";
import { Pagination } from "@/components/Pagination";
import { type AdminTabActionHelpers, type HiddenItemRow, readApiJson } from "./types";

interface HiddenTabProps extends AdminTabActionHelpers {
  hiddenItems: HiddenItemRow[];
  setHiddenItems: React.Dispatch<React.SetStateAction<HiddenItemRow[]>>;
  total: number;
  page: number;
  totalPages: number;
  reasonFilter: string;
  schoolFilter: string;
  sampleMode: boolean;
  onFilterChange: (next: { reason: string; school: string; sample: boolean }) => void;
  onPageChange: (page: number) => void;
  showRawIso?: boolean;
  onInspectItem?: (item: HiddenItemRow) => void;
  onDecision?: (
    item: HiddenItemRow,
    action: "mark_new_rfp" | "mark_not_new_rfp"
  ) => Promise<void>;
  onBulkRestore?: (ids: number[], action: "restore" | "promote_new_rfp") => Promise<void>;
  bulkBusy?: boolean;
  busyKey?: string | null;
}

const REASON_CATEGORY_BADGES: Record<string, { label: string; cls: string }> = {
  filtered_noise: { label: "Filtered Noise", cls: "bg-zinc-100 text-zinc-700 border-zinc-200" },
  not_relevant: { label: "Not Relevant", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  baseline: { label: "Baseline", cls: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  past_due: { label: "Past Due (Hidden)", cls: "bg-amber-50 text-amber-800 border-amber-200" },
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
  total,
  page,
  totalPages,
  reasonFilter,
  schoolFilter,
  sampleMode,
  onFilterChange,
  onPageChange,
  isActionBusy,
  runAction,
  showRawIso = false,
  onInspectItem,
  onDecision,
  onBulkRestore,
  bulkBusy = false,
  busyKey,
}: HiddenTabProps) {
  const [draftSchool, setDraftSchool] = useState(schoolFilter);
  const [draftReason, setDraftReason] = useState(reasonFilter);
  const [draftSample, setDraftSample] = useState(sampleMode);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const selectableIds = hiddenItems
    .filter((h) => h.refKind === "rfp_change")
    .map((h) => h.id);
  const activeSelectedIds = selectedIds.filter((id) => selectableIds.includes(id));
  const allVisibleSelected =
    selectableIds.length > 0 && selectableIds.every((id) => activeSelectedIds.includes(id));

  return (
    <div className="space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onFilterChange({ reason: draftReason, school: draftSchool, sample: draftSample });
          }}
          className="p-4 rounded-2xl bg-white border border-slate-200/90 shadow-2xs flex flex-wrap items-center gap-3"
        >
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={draftSchool}
              onChange={(e) => setDraftSchool(e.target.value)}
              placeholder="Filter by school, RFP title, or number..."
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <select
            value={draftReason}
            onChange={(e) => {
              const val = e.target.value;
              setDraftReason(val);
              onFilterChange({ reason: val, school: draftSchool, sample: draftSample });
            }}
            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 font-medium"
          >
            <option value="">All Hidden Reasons</option>
            <option value="not_relevant">Not Relevant</option>
            <option value="filtered_noise">Filtered Noise</option>
            <option value="past_due">Past Due (Hidden)</option>
            <option value="non_new_rfp">Other Change (Hidden)</option>
            <option value="baseline">Baseline</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={draftSample}
              onChange={(e) => {
                const checked = e.target.checked;
                setDraftSample(checked);
                onFilterChange({ reason: draftReason, school: draftSchool, sample: checked });
              }}
            />
            Weekly 20-Item Sample
          </label>

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs"
          >
            Apply Filters
          </button>
        </form>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <div className="flex flex-wrap items-center gap-3">
              {onBulkRestore && selectableIds.length > 0 && (
                <label className="inline-flex items-center gap-1.5 font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={(e) =>
                      setSelectedIds(e.target.checked ? selectableIds : [])
                    }
                  />
                  Select all on page ({selectableIds.length})
                </label>
              )}
              <span>
                Showing {hiddenItems.length} of {total} hidden items
              </span>
            </div>
            <span>
              Page {page} of {totalPages}
            </span>
          </div>

          {onBulkRestore && activeSelectedIds.length > 0 && (
            <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-sky-900">
                {activeSelectedIds.length} item(s) selected
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={async () => {
                    await onBulkRestore(activeSelectedIds, "restore");
                    setSelectedIds([]);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {bulkBusy ? "Restoring..." : "Restore Previous State"}
                </button>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={async () => {
                    await onBulkRestore(activeSelectedIds, "promote_new_rfp");
                    setSelectedIds([]);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Mark Selected as New RFP
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="px-2 py-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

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
                                {onBulkRestore && h.refKind === "rfp_change" && (
                                  <input
                                    type="checkbox"
                                    checked={activeSelectedIds.includes(h.id)}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      setSelectedIds((prev) =>
                                        e.target.checked
                                          ? Array.from(new Set([...prev, h.id]))
                                          : prev.filter((id) => id !== h.id)
                                      );
                                    }}
                                    aria-label={`Select hidden item ${h.id}`}
                                  />
                                )}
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

                          {(sampleMode || h.verdict) && (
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

        <Pagination page={page} totalPages={totalPages} total={total} onPageChange={onPageChange} />
      </div>
    </div>
  );
}
