"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X, ExternalLink, ChevronDown, ChevronRight, FileText, AlertTriangle } from "lucide-react";
import { acquireScrollLock } from "@/lib/scrollLock";
import { formatIstDate } from "@/lib/formatDate";
import { isDueDatePastIst } from "@/lib/dateUtils";
import { CHANGE_TYPES } from "@/config/classifier";
import {
  formatUpdateSummaryLine,
  getPrimaryDisplayBadge,
  isShownUpdateType,
  SOURCE_DISPLAY_BADGES,
} from "@/lib/pipeline/updateLabels";
import { useAppSelector } from "@/store/hooks";
import { LoadingSpinner } from "./LoadingSpinner";
import { useToast } from "./Toaster";

export interface ChangeDetail {
  id: number;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  sourceKey?: string;
  agencyName?: string;
  postedDate?: string;
  rfpStatus?: string;
  sourceNotice?: string;
  assigneeName?: string;
  detectedAt: string;
  changeType: string;
  rfpTitle: string;
  rfpId: string;
  dueDate: string;
  oldValue: string;
  newValue: string;
  summary: string;
  confidence: number;
  needsReview: boolean;
  isImportant: boolean;
  tags: string[];
  linksUnavailable?: boolean;
  detailUrl?: string;
  documents?: Array<{ url: string; label: string; file_type: string }>;
  rfpDetails?: {
    scope?: string;
    agency?: string;
    contact?: string;
    submission_method?: string;
    estimated_value?: string;
    documents?: string[];
    full_text?: string;
  };
  reviewStatus: "new" | "reviewed" | "flagged";
  adminCorrected?: boolean;
  notes: string;
  rawDiff: Record<string, unknown>;
  aiSummary: string;
  aiPriorityScore: number | null;
  filterReason?: string;
  duplicateMatch?: {
    matchedChangeId?: number | null;
    matchedTitle?: string;
    matchedNumber?: string;
    matchedLocation?: string;
    matchedDetectedAt?: string;
    similarity?: number;
  };
  updateHistory?: Array<{
    id: number;
    detectedAt: string;
    changeType: string;
    oldValue: string;
    newValue: string;
    dueDate: string;
    summary: string;
    sourceNotice?: string;
  }>;
}

export function ChangeDetailView({
  changeId,
  initialDetail,
  entryItems,
  onSelectItemId,
  showRawIso = false,
  showOtherChanges = false,
  assigneeFilter = "",
  hideStatusTabs = false,
  filterReason,
  onStatusOverride,
  onDecisionOverride,
  onClose,
  onUpdated,
}: {
  changeId: number | null;
  initialDetail?: ChangeDetail | null;
  entryItems?: Array<{
    id: number;
    rfpId?: string;
    rfpTitle: string;
    changeType: string;
    needsReview?: boolean;
    reviewStatus: string;
    assigneeName?: string;
  }>;
  onSelectItemId?: (id: number) => void;
  showRawIso?: boolean;
  showOtherChanges?: boolean;
  assigneeFilter?: string;
  hideStatusTabs?: boolean;
  filterReason?: string;
  onStatusOverride?: (nextStatus: "new" | "reviewed" | "flagged") => Promise<void>;
  onDecisionOverride?: (nextType: "new_rfp" | "not_relevant") => Promise<void>;
  onClose?: () => void;
  onUpdated?: () => void;
}) {
  const [detail, setDetail] = useState<ChangeDetail | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reviewStatus, setReviewStatus] = useState<"new" | "reviewed" | "flagged">(
    initialDetail?.reviewStatus ?? "new"
  );
  const [changeType, setChangeType] = useState<string>(initialDetail?.changeType ?? "other");
  const [saving, setSaving] = useState(false);
  const [showRawDiff, setShowRawDiff] = useState(false);
  const [contextTab, setContextTab] = useState<"current" | "previous">("current");
  const [itemStatusOverrides, setItemStatusOverrides] = useState<Record<number, string>>({});
  const toast = useToast();
  const user = useAppSelector((s) => s.user);
  const isAdmin = user.role === "admin" && user.effectiveRole === "admin";

  useEffect(() => {
    if (initialDetail && initialDetail.id === changeId) {
      setDetail(initialDetail);
      setReviewStatus(initialDetail.reviewStatus);
      setChangeType(initialDetail.changeType);
      setError("");
      return;
    }
    if (!changeId) {
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(`/api/changes/${changeId}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as ChangeDetail;
      })
      .then((data) => {
        setDetail(data);
        setReviewStatus(data.reviewStatus);
        setChangeType(data.changeType);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [changeId, initialDetail]);

  if (!changeId) return null;

  async function handleQuickStatus(nextStatus: "new" | "reviewed" | "flagged") {
    if (!detail) return;
    setSaving(true);
    setError("");
    try {
      let updated: Partial<ChangeDetail> | null = null;
      if (onStatusOverride) {
        await onStatusOverride(nextStatus);
      } else {
        const res = await fetch(`/api/changes/${detail.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reviewStatus: nextStatus,
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        updated = (await res.json()) as Partial<ChangeDetail>;
      }
      setReviewStatus(nextStatus);
      setItemStatusOverrides((prev) => ({ ...prev, [detail.id]: nextStatus }));
      setDetail((prev) =>
        prev
          ? {
            ...prev,
            ...(updated ?? {}),
            reviewStatus: nextStatus,
            needsReview: prev.needsReview,
          }
          : prev
      );
      toast.success(`Status updated to ${nextStatus}.`);
      onUpdated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update status";
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleChangeTypeUpdate(nextType: string) {
    if (!detail) return;
    setChangeType(nextType);
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/changes/${detail.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changeType: nextType }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const updated = (await res.json()) as Partial<ChangeDetail> & {
        assignmentInfo?: {
          assignments?: Array<{ assigneeName: string; tabName: string; status: string }>;
          sheetWritten?: number;
        };
      };
      setDetail((prev) => (prev ? { ...prev, ...updated, changeType: nextType } : prev));
      const assigned = updated.assignmentInfo?.assignments?.[0];
      if (nextType === "new_rfp" && assigned) {
        toast.success(
          (updated.assignmentInfo?.sheetWritten ?? 0) > 0
            ? `Updated to New RFP — assigned to ${assigned.assigneeName} and written to sheet.`
            : `Updated to New RFP — assigned to ${assigned.assigneeName}.`
        );
      } else {
        toast.success(`Change type updated to ${nextType}.`);
      }
      onUpdated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update change type";
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleNeedsReviewDecision(nextType: "new_rfp" | "not_relevant") {
    if (!detail) return;
    setSaving(true);
    setError("");
    try {
      if (onDecisionOverride) {
        await onDecisionOverride(nextType);
        onUpdated?.();
        onClose?.();
        return;
      }
      const res = await fetch(`/api/changes/${detail.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          changeType: nextType,
          needsReview: false,
          reviewStatus: "reviewed",
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json().catch(() => null)) as {
        assignmentInfo?: {
          assignments?: Array<{ assigneeName: string; tabName: string; status: string }>;
          sheetWritten?: number;
        };
      } | null;
      setDetail((prev) =>
        prev
          ? {
            ...prev,
            changeType: nextType,
            needsReview: false,
            reviewStatus: "reviewed",
          }
          : prev
      );
      if (nextType === "new_rfp") {
        const assigned = payload?.assignmentInfo?.assignments?.[0];
        if (assigned && (payload?.assignmentInfo?.sheetWritten ?? 0) > 0) {
          toast.success(
            `Confirmed as New RFP — assigned to ${assigned.assigneeName}, written to sheet, and AI trained.`
          );
        } else if (assigned) {
          toast.success(
            `Confirmed as New RFP — assigned to ${assigned.assigneeName} and AI trained.`
          );
        } else {
          toast.success("Confirmed as New RFP and saved for AI learning.");
        }
      } else {
        toast.info("Moved to Filtered-Out Records — AI updated for future checks.");
      }
      onUpdated?.();
      onClose?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed";
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  const visibleEntryItems =
    entryItems && assigneeFilter && assigneeFilter !== "all"
      ? entryItems.filter(
        (it) =>
          !it.assigneeName ||
          it.assigneeName.trim().toLowerCase() === assigneeFilter.trim().toLowerCase()
      )
      : entryItems;

  return (
    <div className="relative p-6 pb-12 space-y-5 flex-1 min-h-[360px]">
      {loading && detail && <LoadingSpinner overlay label="Loading RFP details..." />}
      {loading && !detail && (
        <div role="status" aria-live="polite" className="space-y-5 animate-pulse">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200/80">
            <div className="space-y-2 flex-1">
              <div className="flex items-center gap-2">
                <div className="h-3.5 w-14 rounded bg-slate-200" />
                <div className="h-5 w-20 rounded-full bg-emerald-100/80" />
                <div className="h-5 w-24 rounded-full bg-indigo-100/80" />
              </div>
              <div className="h-6 w-2/3 rounded-lg bg-slate-200" />
              <div className="h-3.5 w-40 rounded bg-slate-200/80" />
            </div>
            <div className="h-9 w-48 rounded-xl bg-slate-100 border border-slate-200/70 shrink-0" />
          </div>

          <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200/80 flex items-center justify-between gap-3">
            <div className="space-y-1.5 flex-1">
              <div className="h-3.5 w-32 rounded bg-amber-200/70" />
              <div className="h-3 w-72 max-w-full rounded bg-amber-200/50" />
            </div>
            <div className="h-8 w-24 rounded-lg bg-slate-200/80 shrink-0" />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50/80 p-4 rounded-2xl border border-slate-200/90">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="h-3 w-16 rounded bg-slate-200" />
                <div className="h-4 w-28 rounded bg-slate-200/90" />
              </div>
            ))}
          </div>

          <div className="p-4 rounded-2xl border border-slate-200/90 bg-white space-y-2.5">
            <div className="h-3 w-20 rounded bg-slate-200" />
            <div className="h-5 w-3/4 rounded bg-slate-200" />
            <div className="pt-2 space-y-2">
              <div className="h-3 w-16 rounded bg-slate-200" />
              <div className="h-3.5 w-full rounded bg-slate-100" />
              <div className="h-3.5 w-11/12 rounded bg-slate-100" />
              <div className="h-3.5 w-2/3 rounded bg-slate-100" />
            </div>
          </div>

          <div className="flex items-center justify-center pt-1">
            <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-full bg-slate-100 border border-slate-200/80 text-xs font-medium text-slate-600">
              <span className="w-3.5 h-3.5 rounded-full border-2 border-sky-600 border-t-transparent animate-spin" />
              Loading RFP details...
            </div>
          </div>
        </div>
      )}
      {visibleEntryItems && visibleEntryItems.length > 1 && (
        <div className="rounded-2xl border border-slate-200/90 bg-slate-50/70 overflow-hidden shadow-2xs">
          <div className="px-4 py-2.5 border-b border-slate-200/80 flex items-center justify-between gap-2 bg-white/80">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Changes in this entry ({visibleEntryItems.length})
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              {
                visibleEntryItems.filter(
                  (it) => (itemStatusOverrides[it.id] ?? it.reviewStatus) === "reviewed"
                ).length
              }
              /{visibleEntryItems.length} reviewed
            </span>
          </div>
          <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 bg-white">
            {visibleEntryItems.map((it, idx) => {
              const active = it.id === changeId;
              const st = (itemStatusOverrides[it.id] ?? it.reviewStatus) || "new";
              const itemBadge = getPrimaryDisplayBadge({
                changeType: it.changeType,
                needsReview: it.needsReview,
                showOtherChanges,
              });
              const labelText =
                it.rfpTitle ||
                (!showOtherChanges && it.needsReview && it.changeType !== "new_rfp"
                  ? "Needs review"
                  : it.changeType);
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => onSelectItemId?.(it.id)}
                  className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left text-xs transition-colors cursor-pointer ${active
                    ? "bg-sky-50/90 border-l-4 border-l-sky-600"
                    : "hover:bg-slate-50 border-l-4 border-l-transparent"
                    }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="text-[11px] font-semibold text-slate-400 w-5 shrink-0 tabular-nums">
                      {idx + 1}.
                    </span>
                    {it.rfpId && (
                      <span
                        className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold shrink-0 ${active
                          ? "bg-sky-600 text-white"
                          : "bg-slate-100 text-slate-700"
                          }`}
                      >
                        {it.rfpId}
                      </span>
                    )}
                    <span
                      className={`truncate ${active ? "font-semibold text-slate-900" : "font-medium text-slate-700"
                        }`}
                    >
                      {labelText}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {it.assigneeName && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 text-indigo-800 capitalize">
                        {it.assigneeName}
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${itemBadge.cls}`}
                    >
                      {itemBadge.label}
                    </span>
                    {st === "reviewed" && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                        ✓ Reviewed
                      </span>
                    )}
                    {st === "flagged" && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-900">
                        ⚑ Flagged
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 text-sm bg-red-50 text-red-700 border border-red-200 rounded-md">
          {error}
        </div>
      )}

      {detail && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-4 pb-3 border-b border-slate-200/80">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <div className="text-xs uppercase tracking-wide text-slate-500 font-medium">
                  School
                </div>
                {(() => {
                  const primaryBadge = getPrimaryDisplayBadge({
                    changeType: detail.changeType,
                    needsReview: detail.needsReview,
                    showOtherChanges,
                  });
                  const extraTags = Array.isArray(detail.tags)
                    ? Array.from(
                        new Set(
                          detail.tags
                            .map((t) => String(t ?? "").trim())
                            .filter(
                              (t) =>
                                t.length > 0 &&
                                t.toLowerCase() !== primaryBadge.label.toLowerCase() &&
                                t.toLowerCase() !== detail.changeType.toLowerCase()
                            )
                        )
                      )
                    : [];
                  return (
                    <>
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${primaryBadge.cls}`}>
                        {primaryBadge.label}
                      </span>
                      {extraTags.map((tag) => {
                        const isDupTag = tag.toLowerCase() === "duplicate";
                        return (
                          <span
                            key={tag}
                            className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                              isDupTag
                                ? "bg-orange-100 text-orange-800 border border-orange-200"
                                : "bg-slate-100 text-slate-700 border border-slate-200"
                            }`}
                          >
                            {isDupTag ? "Duplicate" : tag}
                          </span>
                        );
                      })}
                    </>
                  );
                })()}
                {detail.sourceNotice === "first seen as an update" && (
                  <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700">
                    first seen as an update
                  </span>
                )}
                {isDueDatePastIst(detail.dueDate) && (
                  <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-800">
                    Past due
                  </span>
                )}
                {detail.isImportant && (
                  <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-900">
                    ★ Important
                  </span>
                )}
                {detail.assigneeName && (
                  <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200 capitalize">
                    Assigned: {detail.assigneeName}
                  </span>
                )}
              </div>
              <h3 className="text-lg font-bold text-slate-900 mt-1">{detail.schoolName}</h3>
              {(detail.detailUrl || detail.schoolUrl || detail.pagecrawlLink) && (
                <div className="flex flex-wrap gap-3 mt-1.5 text-xs">
                  {(detail.detailUrl || detail.schoolUrl) && (
                    <a
                      href={detail.detailUrl || detail.schoolUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sky-600 hover:underline font-medium"
                    >
                      Open Solicitation Page <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  {detail.pagecrawlLink && (
                    <a
                      href={detail.pagecrawlLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sky-600 hover:underline font-medium"
                    >
                      PageCrawl <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              )}
            </div>

            {!hideStatusTabs && (
              <div className="shrink-0 flex flex-col items-end gap-2">
                <div
                  role="tablist"
                  aria-label="Review status"
                  className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 shadow-2xs"
                >
                  {(["new", "reviewed", "flagged"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      role="tab"
                      aria-selected={reviewStatus === st}
                      disabled={saving}
                      onClick={() => handleQuickStatus(st)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize cursor-pointer transition-all disabled:opacity-50 ${reviewStatus === st
                        ? st === "reviewed"
                          ? "bg-emerald-600 text-white shadow-xs"
                          : st === "flagged"
                            ? "bg-amber-600 text-white shadow-xs"
                            : "bg-sky-600 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                        }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {(filterReason || detail.filterReason) && (
            <div className="p-3.5 rounded-xl bg-slate-100/90 border border-slate-300/80 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="text-xs">
                  <div className="font-semibold text-slate-900">Filter / Hidden Reason</div>
                  <div className="text-slate-700 mt-0.5 leading-relaxed">{filterReason || detail.filterReason}</div>
                  {detail.duplicateMatch && (
                    <div className="flex flex-wrap items-center gap-2 mt-2">
                      {detail.duplicateMatch.matchedLocation && (
                        <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-900 border border-orange-200 text-[11px] font-semibold">
                          Original record in: {detail.duplicateMatch.matchedLocation}
                        </span>
                      )}
                      {detail.duplicateMatch.matchedDetectedAt && (
                        <span className="text-[11px] text-slate-500">
                          Originally detected: {formatIstDate(detail.duplicateMatch.matchedDetectedAt, showRawIso)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {detail.duplicateMatch?.matchedChangeId && (
                <a
                  href={`/rfp/${detail.duplicateMatch.matchedChangeId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-orange-300 text-xs font-semibold text-orange-900 hover:bg-orange-50 shrink-0 shadow-2xs"
                >
                  Inspect Original Entry <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          {(detail.needsReview || Boolean(onDecisionOverride)) ? (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-amber-900">
                  {detail.needsReview ? "Needs Review Decision" : "Classification Decision"}
                </div>
                <div className="text-[11px] text-amber-800/90">
                  Confirm whether this detection is a valid New RFP or discard it.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleNeedsReviewDecision("new_rfp")}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                >
                  New RFP
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleNeedsReviewDecision("not_relevant")}
                  className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                >
                  Not New RFP
                </button>
              </div>
            </div>
          ) : (
            detail.changeType !== "not_relevant" &&
            detail.changeType !== "filtered_noise" && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-amber-900">Not a New RFP?</div>
                  <div className="text-[11px] text-amber-800/90">
                    Move this record to Filtered-Out Records and train the AI to skip similar entries.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleNeedsReviewDecision("not_relevant")}
                  className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                >
                  Not New RFP
                </button>
              </div>
            )
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50/80 p-4 rounded-2xl border border-slate-200/90 text-xs">
            <div>
              <span className="text-[11px] text-slate-500 block">RFP ID</span>
              <span className="font-semibold text-slate-900 mt-0.5 block">{detail.rfpId || "—"}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-500 block">Due Date</span>
              <span className="font-semibold text-slate-900 mt-0.5 block">{detail.dueDate || "—"}</span>
            </div>
            {detail.agencyName && (
              <div>
                <span className="text-[11px] text-slate-500 block">Agency</span>
                <span className="font-semibold text-slate-900 mt-0.5 block">{detail.agencyName}</span>
              </div>
            )}
            {detail.sourceKey && (
              <div>
                <span className="text-[11px] text-slate-500 block">Source</span>
                <span
                  className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${SOURCE_DISPLAY_BADGES[detail.sourceKey]?.cls ?? "bg-slate-100 text-slate-700"
                    }`}
                >
                  {SOURCE_DISPLAY_BADGES[detail.sourceKey]?.label ?? detail.sourceKey}
                </span>
              </div>
            )}
            {detail.postedDate && (
              <div>
                <span className="text-[11px] text-slate-500 block">Posted Date</span>
                <span className="font-semibold text-slate-900 mt-0.5 block">{detail.postedDate}</span>
              </div>
            )}
            <div>
              <span className="text-[11px] text-slate-500 block">Detected At</span>
              <span className="font-semibold text-slate-900 mt-0.5 block">
                {formatIstDate(detail.detectedAt, showRawIso)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-500 block">Assigned To</span>
              {detail.assigneeName ? (
                <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-800 capitalize">
                  {detail.assigneeName}
                </span>
              ) : (
                <span className="font-medium text-slate-400 mt-0.5 block">Unassigned</span>
              )}
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-white border border-slate-200/90 shadow-2xs space-y-3">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold mb-1">
                RFP Title
              </div>
              <div className="text-base font-semibold text-slate-900">
                {detail.rfpTitle || "—"}
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100">
              <div className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold mb-1">
                Summary
              </div>
              <p className="text-sm text-slate-700 leading-relaxed">{detail.summary || "—"}</p>
            </div>
          </div>

          {(detail.documents?.length || detail.detailUrl || detail.schoolUrl || detail.pagecrawlLink) && (
            <div className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200/90 space-y-2.5 text-xs">
              <div className="font-semibold text-slate-800 uppercase tracking-wide">
                Documents &amp; RFP Links
              </div>
              {detail.documents && detail.documents.length > 0 && (
                <div className="space-y-1.5">
                  {detail.documents.map((doc, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 bg-white p-2 rounded border border-slate-200"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="truncate font-medium text-slate-800">{doc.label}</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 uppercase text-[10px] font-semibold shrink-0">
                          {doc.file_type}
                          {(doc as { size?: string }).size ? ` · ${(doc as { size?: string }).size}` : ""}
                        </span>
                      </div>
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-sky-600 hover:bg-sky-700 text-white rounded text-xs font-medium shrink-0"
                      >
                        Open <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  ))}
                </div>
              )}
              {(detail.detailUrl || detail.schoolUrl || detail.pagecrawlLink) && (
                <div className="flex flex-wrap items-center gap-4 pt-1">
                  {(detail.detailUrl || detail.schoolUrl) && (
                    <a
                      href={detail.detailUrl || detail.schoolUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-sky-600 hover:underline font-medium"
                    >
                      Open Solicitation Page <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  {detail.pagecrawlLink && (
                    <a
                      href={detail.pagecrawlLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-sky-600 hover:underline font-medium"
                    >
                      Open PageCrawl <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              )}
              {detail.sourceNotice && (
                <div className="text-[11px] text-slate-500">
                  ({detail.sourceNotice})
                </div>
              )}
            </div>
          )}

          {detail.rfpDetails &&
            (detail.rfpDetails.scope ||
              detail.rfpDetails.agency ||
              detail.rfpDetails.contact ||
              detail.rfpDetails.submission_method ||
              detail.rfpDetails.estimated_value ||
              (detail.rfpDetails.documents && detail.rfpDetails.documents.length > 0)) && (
              <div className="p-4 rounded-2xl bg-sky-50/70 border border-sky-200/90 space-y-2 text-xs">
                <div className="font-semibold text-sky-900 uppercase tracking-wide">
                  Full RFP Details
                </div>
                {detail.rfpDetails.scope && (
                  <div>
                    <span className="font-medium text-slate-700">Scope: </span>
                    <span className="text-slate-900">{detail.rfpDetails.scope}</span>
                  </div>
                )}
                {detail.rfpDetails.agency && (
                  <div>
                    <span className="font-medium text-slate-700">Agency / District: </span>
                    <span className="text-slate-900">{detail.rfpDetails.agency}</span>
                  </div>
                )}
                {detail.rfpDetails.contact && (
                  <div>
                    <span className="font-medium text-slate-700">Contact: </span>
                    <span className="text-slate-900">{detail.rfpDetails.contact}</span>
                  </div>
                )}
                {detail.rfpDetails.submission_method && (
                  <div>
                    <span className="font-medium text-slate-700">Submission: </span>
                    <span className="text-slate-900">{detail.rfpDetails.submission_method}</span>
                  </div>
                )}
                {detail.rfpDetails.estimated_value && (
                  <div>
                    <span className="font-medium text-slate-700">Estimated Value: </span>
                    <span className="text-slate-900">{detail.rfpDetails.estimated_value}</span>
                  </div>
                )}
                {detail.rfpDetails.documents && detail.rfpDetails.documents.length > 0 && (
                  <div>
                    <span className="font-medium text-slate-700">Documents: </span>
                    <ul className="list-disc list-inside mt-0.5 text-slate-900">
                      {detail.rfpDetails.documents.map((doc, idx) => (
                        <li key={idx}>{doc}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

          {(() => {
            const rd = (detail.rawDiff ?? {}) as {
              added_lines?: unknown;
              removed_lines?: unknown;
              edited_lines?: unknown;
              full_contents?: unknown;
              previous_contents?: unknown;
              context?: unknown;
              markdown_difference?: unknown;
            };
            const addedLines = Array.isArray(rd.added_lines)
              ? rd.added_lines.map((l) => String(l ?? "").trim()).filter(Boolean)
              : [];
            const removedLines = Array.isArray(rd.removed_lines)
              ? rd.removed_lines.map((l) => String(l ?? "").trim()).filter(Boolean)
              : [];
            const editedLines = Array.isArray(rd.edited_lines)
              ? (rd.edited_lines as Array<{ old?: unknown; new?: unknown }>)
                .map((e) => ({
                  old: String(e?.old ?? "").trim(),
                  new: String(e?.new ?? "").trim(),
                }))
                .filter((e) => e.old || e.new)
              : [];
            const hasDiff = addedLines.length > 0 || removedLines.length > 0 || editedLines.length > 0;
            const currentContext =
              (typeof rd.full_contents === "string" && rd.full_contents.trim()) ||
              detail.rfpDetails?.full_text?.trim() ||
              (typeof rd.context === "string" && rd.context.trim()) ||
              (typeof rd.markdown_difference === "string" && rd.markdown_difference.trim()) ||
              "";
            const previousContext =
              typeof rd.previous_contents === "string" && rd.previous_contents.trim()
                ? rd.previous_contents.trim()
                : "";

            if (!hasDiff && !currentContext && !previousContext) return null;

            return (
              <div className="p-4 rounded-2xl bg-white border border-slate-200/90 shadow-2xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs uppercase tracking-wide text-slate-700 font-semibold">
                    What Changed vs Unchanged Page Context
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {addedLines.length} added · {editedLines.length} edited · {removedLines.length} removed
                  </span>
                </div>

                {hasDiff ? (
                  <div className="space-y-2 text-xs font-mono">
                    {addedLines.length > 0 && (
                      <div className="p-2.5 rounded-xl bg-emerald-50/80 border border-emerald-200 space-y-1">
                        <div className="font-sans text-[11px] font-semibold uppercase tracking-wide text-emerald-900">
                          Added ({addedLines.length})
                        </div>
                        {addedLines.map((ln, idx) => (
                          <div key={idx} className="text-emerald-900 break-words">
                            + {ln}
                          </div>
                        ))}
                      </div>
                    )}
                    {editedLines.length > 0 && (
                      <div className="p-2.5 rounded-xl bg-amber-50/80 border border-amber-200 space-y-1.5">
                        <div className="font-sans text-[11px] font-semibold uppercase tracking-wide text-amber-900">
                          Edited ({editedLines.length})
                        </div>
                        {editedLines.map((ed, idx) => (
                          <div key={idx} className="space-y-0.5 break-words">
                            {ed.old && <div className="text-red-800 line-through">- {ed.old}</div>}
                            {ed.new && <div className="text-emerald-900">+ {ed.new}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                    {removedLines.length > 0 && (
                      <div className="p-2.5 rounded-xl bg-red-50/80 border border-red-200 space-y-1">
                        <div className="font-sans text-[11px] font-semibold uppercase tracking-wide text-red-900">
                          Removed ({removedLines.length})
                        </div>
                        {removedLines.map((ln, idx) => (
                          <div key={idx} className="text-red-900 break-words">
                            - {ln}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                    No added, edited, or removed diff lines in this check.
                  </div>
                )}

                {(currentContext || previousContext) && (
                  <div className="space-y-1.5 pt-1 border-t border-slate-100">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                        Unchanged / Full Page Content
                      </span>
                      {previousContext && (
                        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setContextTab("current")}
                            className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${contextTab === "current" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
                              }`}
                          >
                            Current Page
                          </button>
                          <button
                            type="button"
                            onClick={() => setContextTab("previous")}
                            className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${contextTab === "previous" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
                              }`}
                          >
                            Previous Check
                          </button>
                        </div>
                      )}
                    </div>
                    <pre className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800 whitespace-pre-wrap max-h-64 overflow-y-auto font-sans">
                      {contextTab === "previous" && previousContext ? previousContext : currentContext}
                    </pre>
                  </div>
                )}
              </div>
            );
          })()}

          {((detail.oldValue && detail.oldValue.trim() !== "—") ||
            (detail.newValue && detail.newValue.trim() !== "—")) && (
              <div>
                <div className="text-xs uppercase tracking-wide text-slate-500 font-medium mb-1.5">
                  {detail.oldValue && detail.oldValue.trim() !== "—"
                    ? "Old Value → New Value"
                    : "Update Value"}
                </div>
                <div className="space-y-2 text-sm">
                  {detail.oldValue && detail.oldValue.trim() !== "—" && (
                    <div className="p-2.5 rounded bg-red-50 border border-red-200 text-red-900">
                      <span className="font-semibold mr-1.5">Previous:</span>
                      <span className="line-through">{detail.oldValue}</span>
                    </div>
                  )}
                  {detail.newValue && detail.newValue.trim() !== "—" && (
                    <div className="p-2.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900">
                      <span className="font-semibold mr-1.5">Updated:</span>
                      <span>{detail.newValue}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

          {detail.updateHistory && detail.updateHistory.length > 0 && (
            <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/70 space-y-2 text-xs">
              <div className="font-semibold text-slate-800 uppercase tracking-wide">
                RFP Update History ({detail.updateHistory.length})
              </div>
              <div className="space-y-1.5">
                {detail.updateHistory.map((h) => (
                  <div
                    key={h.id}
                    className={`p-2 rounded border ${h.id === detail.id ? "bg-sky-50 border-sky-200" : "bg-white border-slate-200"
                      }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        {h.changeType === "new_rfp"
                          ? "New RFP"
                          : isShownUpdateType(h.changeType)
                            ? formatUpdateSummaryLine(h)
                            : h.changeType}
                      </span>
                      <span className="text-slate-500">{formatIstDate(h.detectedAt, showRawIso)}</span>
                    </div>
                    {((h.oldValue && h.oldValue.trim() !== "—") ||
                      (h.newValue && h.newValue.trim() !== "—")) && (
                        <div className="mt-1 font-mono text-[11px] text-slate-700">
                          {h.oldValue && h.oldValue.trim() !== "—" ? (
                            <span className="text-red-700 line-through mr-2">- {h.oldValue}</span>
                          ) : null}
                          {h.newValue && h.newValue.trim() !== "—" ? (
                            <span className="text-emerald-700">+ {h.newValue}</span>
                          ) : null}
                        </div>
                      )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {!detail.needsReview &&
            !onDecisionOverride &&
            detail.changeType !== "not_relevant" &&
            detail.changeType !== "filtered_noise" && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-slate-900">Not a New RFP?</div>
                  <div className="text-[11px] text-slate-600">
                    Move this record to Filtered-Out Records and train the AI to skip similar entries.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleNeedsReviewDecision("not_relevant")}
                  className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                >
                  Not New RFP
                </button>
              </div>
            )}

          {isAdmin && (
            <>
              <details className="border border-slate-200 rounded-2xl p-3.5 bg-slate-50/70 text-xs">
                <summary className="font-semibold text-slate-700 cursor-pointer select-none">
                  Details for admins (internal ID #{detail.id}, confidence {(detail.confidence * 100).toFixed(0)}%, type: {detail.changeType})
                </summary>
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <span className="text-slate-500 block">Internal Row ID</span>
                      <span className="font-mono font-medium">#{detail.id}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Confidence</span>
                      <span className="font-medium">{(detail.confidence * 100).toFixed(0)}%</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Needs Review</span>
                      <span className="font-medium">{detail.needsReview ? "Yes" : "No"}</span>
                    </div>
                  </div>
                  {detail.aiSummary && (
                    <div className="p-2.5 rounded bg-white border border-slate-200 text-slate-700">
                      <span className="font-semibold text-slate-800">PageCrawl Reference Summary: </span>
                      {detail.aiSummary}
                      {detail.aiPriorityScore != null && ` (Priority score: ${detail.aiPriorityScore})`}
                    </div>
                  )}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-medium text-slate-700">
                        Change Type
                      </label>
                      {detail.adminCorrected && (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                          Admin corrected
                        </span>
                      )}
                    </div>
                    <select
                      value={changeType}
                      disabled={saving}
                      onChange={(e) => void handleChangeTypeUpdate(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm bg-white disabled:opacity-50"
                    >
                      {CHANGE_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </details>

              <div className="border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowRawDiff((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  {showRawDiff ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  Raw Diff Payload
                </button>
                {showRawDiff && (
                  <pre className="mt-2 p-3 bg-slate-900 text-slate-100 rounded-xl text-xs overflow-x-auto">
                    {JSON.stringify(detail.rawDiff, null, 2)}
                  </pre>
                )}
              </div>
            </>
          )}
          <div className="h-4 shrink-0" aria-hidden="true" />
        </>
      )}
    </div>
  );
}

export function ChangeDetailDrawer({
  changeId,
  initialDetail,
  entryItems,
  onSelectItemId,
  showRawIso,
  showOtherChanges = false,
  assigneeFilter = "",
  hideStatusTabs = false,
  filterReason,
  onStatusOverride,
  onDecisionOverride,
  onClose,
  onUpdated,
}: {
  changeId: number | null;
  initialDetail?: ChangeDetail | null;
  entryItems?: Array<{
    id: number;
    rfpId?: string;
    rfpTitle: string;
    changeType: string;
    needsReview?: boolean;
    reviewStatus: string;
    assigneeName?: string;
  }>;
  onSelectItemId?: (id: number) => void;
  showRawIso: boolean;
  showOtherChanges?: boolean;
  assigneeFilter?: string;
  hideStatusTabs?: boolean;
  filterReason?: string;
  onStatusOverride?: (nextStatus: "new" | "reviewed" | "flagged") => Promise<void>;
  onDecisionOverride?: (nextType: "new_rfp" | "not_relevant") => Promise<void>;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!changeId) return;
    const releaseLock = acquireScrollLock();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      releaseLock();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [changeId, onClose]);

  if (!changeId) return null;

  const drawer = (
    <div
      onClick={onClose}
      className="!m-0 fixed inset-0 z-50 w-screen h-dvh flex justify-end bg-slate-950/45 backdrop-blur-[1px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl bg-white h-full overflow-y-auto shadow-2xl flex flex-col border-l border-slate-200"
      >
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between sticky top-0 bg-white/95 backdrop-blur-xs z-10">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Change Details</h2>
            <p className="text-[11px] text-slate-500">Inspect documents, update history, and review status</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close details"
            className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-800 cursor-pointer transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <ChangeDetailView
          changeId={changeId}
          initialDetail={initialDetail}
          entryItems={entryItems}
          onSelectItemId={onSelectItemId}
          showRawIso={showRawIso}
          showOtherChanges={showOtherChanges}
          assigneeFilter={assigneeFilter}
          hideStatusTabs={hideStatusTabs}
          filterReason={filterReason}
          onStatusOverride={onStatusOverride}
          onDecisionOverride={onDecisionOverride}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      </div>
    </div>
  );

  return mounted && typeof document !== "undefined"
    ? createPortal(drawer, document.body)
    : drawer;
}
