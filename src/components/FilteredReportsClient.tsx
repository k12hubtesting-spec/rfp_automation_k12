"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ExternalLink,
  FilterX,
  RefreshCw,
  Search,
  AlertCircle,
  Clock,
  CheckCircle2,
  XCircle,
  PanelRightOpen,
  RotateCcw,
  GitMerge,
} from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { SOURCE_DISPLAY_BADGES } from "@/lib/pipeline/updateLabels";
import { ChangeDetail, ChangeDetailDrawer } from "./ChangeDetailDrawer";
import { DiffPreviewBox, type DiffPreviewSummary } from "./DiffPreviewBox";
import { PageHeader } from "./PageHeader";
import { FilterBarSkeleton, FilteredCardsSkeleton, StatsRowSkeleton } from "./Skeletons";
import { LoadingSpinner } from "./LoadingSpinner";
import { Pagination } from "./Pagination";
import { useToast } from "./Toaster";
import { readApiJson } from "./admin/types";

interface DuplicateMatchInfo {
  pairId: number;
  rfpTitle: string;
  rfpNumber: string;
  schoolName: string;
  sourceKey: string;
  similarity: number;
  matchedChangeId?: number | null;
  matchedLocation?: string;
  matchedDetectedAt?: string;
}

interface FilteredReportItem {
  uid: string;
  refKind: "check_ledger" | "rfp_change" | "webhook_attempt" | "processing_log" | "possible_duplicate";
  refId: number;
  inspectChangeId?: number | null;
  schoolId: number | null;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  sourceKey: string;
  sourcePath: string;
  captureLabel: string;
  pageId: string;
  checkId: string;
  timestamp: string;
  category:
  | "duplicate"
  | "not_relevant"
  | "filtered_noise"
  | "no_content_change"
  | "unreadable_content"
  | "baseline"
  | "past_due"
  | "non_new_rfp"
  | "rejected_webhook";
  reason: string;
  duplicateOf?: DuplicateMatchInfo;
  diffLines: string;
  diffSummary?: DiffPreviewSummary;
  rfpId: string;
  rfpTitle: string;
  dueDate: string;
  hasProcurementSignal: boolean;
  canRestore: boolean;
  userTrainedNotRelevant?: boolean;
  reviewStatus?: "new" | "reviewed" | "flagged";
}

interface ReportSummary {
  totalChecked: number;
  acceptedWebhooks: number;
  rejectedWebhooks: number;
  savedChecks: number;
  filteredOutCount: number;
  pastDueHiddenCount: number;
  nonNewRfpCount: number;
  duplicateCount: number;
}

const CATEGORY_BADGES: Record<
  FilteredReportItem["category"],
  { label: string; cls: string }
> = {
  duplicate: { label: "Duplicate", cls: "bg-orange-50 text-orange-800 border-orange-200" },
  not_relevant: { label: "Not Relevant", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  filtered_noise: { label: "Filtered Noise", cls: "bg-zinc-100 text-zinc-700 border-zinc-200" },
  no_content_change: { label: "No Content Change", cls: "bg-sky-50 text-sky-700 border-sky-200" },
  unreadable_content: { label: "Unreadable Content", cls: "bg-rose-50 text-rose-700 border-rose-200" },
  baseline: { label: "Baseline", cls: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  past_due: { label: "Past Due (Hidden)", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  non_new_rfp: { label: "Other Change (Hidden)", cls: "bg-purple-50 text-purple-700 border-purple-200" },
  rejected_webhook: { label: "Webhook Rejected", cls: "bg-red-100 text-red-800 border-red-200" },
};

const WINDOW_OPTIONS = [
  { key: "all", label: "All Time" },
  { key: "2h", label: "Last 2 Hours" },
  { key: "24h", label: "Last 24 Hours" },
  { key: "7d", label: "Last 7 Days" },
  { key: "30d", label: "Last 30 Days" },
];

export function FilteredReportsClient() {
  const [items, setItems] = useState<FilteredReportItem[]>([]);
  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [windowKey, setWindowKey] = useState("all");
  const [category, setCategory] = useState("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [showRawIso, setShowRawIso] = useState(false);

  const [drawerItem, setDrawerItem] = useState<FilteredReportItem | null>(null);
  const [drawerChangeId, setDrawerChangeId] = useState<number | null>(null);
  const [drawerInitialDetail, setDrawerInitialDetail] = useState<ChangeDetail | null>(null);
  const [drawerOpening, setDrawerOpening] = useState(false);

  const [undoableDismissCount, setUndoableDismissCount] = useState(0);
  const [bulkRestoreBusy, setBulkRestoreBusy] = useState(false);

  const toast = useToast();

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const reportsAbortRef = useRef<AbortController | null>(null);

  const loadReports = useCallback(
    (opts?: { silent?: boolean }) => {
      reportsAbortRef.current?.abort();
      const controller = new AbortController();
      reportsAbortRef.current = controller;
      if (!opts?.silent) setLoading(true);
      setError("");
      const params = new URLSearchParams({
        window: windowKey,
        category,
        page: String(page),
        limit: "25",
      });
      if (debouncedQ) params.set("q", debouncedQ);

      fetch(`/api/filtered-reports?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((data) => {
          setItems(data.items ?? []);
          setSummary(data.summary ?? null);
          setUndoableDismissCount(Number(data.undoableDismissCount ?? 0));
          setTotal(data.total ?? 0);
          setTotalPages(data.totalPages ?? 1);
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setError(err instanceof Error ? err.message : "Failed to load filtered records");
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setHasLoaded(true);
            if (!opts?.silent) setLoading(false);
          }
        });
    },
    [windowKey, category, debouncedQ, page]
  );

  useEffect(() => {
    loadReports();
    return () => reportsAbortRef.current?.abort();
  }, [loadReports]);

  async function handleOpenDrawer(item: FilteredReportItem) {
    if (item.refKind === "webhook_attempt") return;

    if (item.refKind === "rfp_change") {
      setDrawerItem(item);
      setDrawerInitialDetail(null);
      setDrawerChangeId(item.refId);
      return;
    }

    if (item.refKind === "possible_duplicate") {
      if (!item.inspectChangeId) {
        toast.info("No change record available to inspect for this duplicate.");
        return;
      }
      setDrawerItem(item);
      setDrawerInitialDetail(null);
      setDrawerChangeId(item.inspectChangeId);
      return;
    }

    setDrawerOpening(true);
    try {
      const endpoint =
        item.refKind === "processing_log"
          ? `/api/admin/hidden?refKind=processing_log&id=${item.refId}`
          : `/api/filtered-reports?refKind=check_ledger&id=${item.refId}`;
      const res = await fetch(endpoint, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { detail: ChangeDetail };
      setDrawerItem(item);
      setDrawerInitialDetail(json.detail);
      setDrawerChangeId(item.refId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load details");
    } finally {
      setDrawerOpening(false);
    }
  }

  async function handleBulkChangeRestore(
    ids: number[],
    action: "restore" | "restore_undo_snapshots" | "promote_new_rfp"
  ) {
    setBulkRestoreBusy(true);
    try {
      const res = await fetch("/api/changes/bulk-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(ids.length > 0 ? { ids } : {}),
          action,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
        updatedCount?: number;
      };
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : `Bulk restore failed (HTTP ${res.status})`
        );
      }
      const count = Number(data.updatedCount ?? 0);
      if (action === "promote_new_rfp") {
        toast.success(`Promoted ${count} item(s) to Confirmed New RFP.`);
      } else {
        toast.success(`Restored ${count} item(s) back to their previous state.`);
      }
      loadReports({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk restore failed");
    } finally {
      setBulkRestoreBusy(false);
    }
  }

  async function handleDecision(
    item: FilteredReportItem,
    action: "mark_new_rfp" | "mark_not_new_rfp"
  ) {
    if (item.refKind === "webhook_attempt" || item.refKind === "possible_duplicate") return;
    setBusyUid(item.uid);
    try {
      const endpoint =
        item.refKind === "processing_log" ? "/api/admin/hidden" : "/api/filtered-reports";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          refKind: item.refKind,
          id: item.refId,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json().catch(() => null)) as {
        assignmentInfo?: {
          assignments?: Array<{ assigneeName: string; tabName: string; status: string }>;
          sheetWritten?: number;
        };
      } | null;

      if (action === "mark_new_rfp") {
        const assigned = payload?.assignmentInfo?.assignments?.[0];
        if (assigned && (payload?.assignmentInfo?.sheetWritten ?? 0) > 0) {
          toast.success(
            `Moved to New RFPs — assigned to ${assigned.assigneeName}, written to sheet, and AI trained.`
          );
        } else if (assigned) {
          toast.success(
            `Moved to New RFPs — assigned to ${assigned.assigneeName} and AI trained.`
          );
        } else {
          toast.success("Moved to New RFPs and saved for AI learning.");
        }
      } else {
        toast.info("Confirmed Not New RFP — AI updated to remember similar diffs.");
      }

      loadReports({ silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save decision";
      toast.error(msg);
      throw err;
    } finally {
      setBusyUid(null);
    }
  }

  async function handleDuplicateAction(
    item: FilteredReportItem,
    action: "merge" | "dismiss"
  ) {
    setBusyUid(item.uid);
    try {
      const res = await fetch("/api/admin/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.refId, action }),
      });
      const data = await readApiJson(res);
      if (!res.ok) {
        throw new Error(String(data.error ?? `Failed to update duplicate (HTTP ${res.status})`));
      }
      if (action === "merge") {
        toast.success("Duplicate confirmed & merged cleanly.");
      } else {
        toast.info("Marked as Not a Duplicate — record kept separate.");
      }
      loadReports({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to resolve duplicate");
    } finally {
      setBusyUid(null);
    }
  }

  return (
    <div className="space-y-5">
      {drawerOpening && <LoadingSpinner fullScreen label="Loading RFP diff details..." />}

      <PageHeader
        icon={FilterX}
        title="Filtered-Out Records"
        badge={total}
        subtitle="Inspect all filtered checks, hidden items, past-due RFPs, and duplicates in one unified list."
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                loadReports();
                toast.info("Refreshing filtered records...");
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-sky-600" : ""}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setShowRawIso((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5" />
              {showRawIso ? "UTC (ISO)" : "IST"}
            </button>
          </>
        }
      />

      {undoableDismissCount > 0 && (
        <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <RotateCcw className="w-4 h-4 text-sky-700 shrink-0" />
            <span>
              <strong>{undoableDismissCount} recently dismissed item(s)</strong> have saved undo
              snapshots and can be restored back to New RFPs in one click.
            </span>
          </div>
          <button
            type="button"
            disabled={bulkRestoreBusy}
            onClick={() => void handleBulkChangeRestore([], "restore_undo_snapshots")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-semibold cursor-pointer shadow-xs"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {bulkRestoreBusy
              ? "Restoring..."
              : `Restore All ${undoableDismissCount} Dismissed Item(s)`}
          </button>
        </div>
      )}

      {
        summary ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3" >
            <StatBox label="Accepted Webhooks" value={summary.acceptedWebhooks} tone="emerald" />
            <StatBox
              label="Rejected Webhooks"
              value={summary.rejectedWebhooks}
              tone={summary.rejectedWebhooks > 0 ? "red" : "default"}
            />
            <StatBox label="Filtered Out (Noise/NR)" value={summary.filteredOutCount} />
            <StatBox label="Duplicates" value={summary.duplicateCount} tone="orange" />
            <StatBox label="Past Due Hidden" value={summary.pastDueHiddenCount} tone="amber" />
            <StatBox label="Other Changes Hidden" value={summary.nonNewRfpCount} />
          </div>
        ) : loading ? (
          <StatsRowSkeleton count={6} />
        ) : null}

      {
        summary && summary.rejectedWebhooks > 0 && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <strong>
                {summary.rejectedWebhooks} webhook request{summary.rejectedWebhooks === 1 ? "" : "s"} rejected
              </strong>{" "}
              in this time window (e.g. signature mismatch / HTTP 401). Filter by &quot;Webhook Rejected&quot; below to inspect timestamps and rejection reasons.
            </div>
          </div>
        )
      }

      {/* Filter bar */}
      {!hasLoaded && loading ? (
        <FilterBarSkeleton pillTabs />
      ) : (
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100 p-1">
              {WINDOW_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setPage(1);
                    setWindowKey(opt.key);
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-all ${windowKey === opt.key
                    ? "bg-white text-slate-900 shadow-xs font-semibold"
                    : "text-slate-600 hover:text-slate-900"
                    }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial">
              <div className="relative flex-1 min-w-[210px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => {
                    setPage(1);
                    setQ(e.target.value);
                  }}
                  placeholder="Search school, URL, reason, or diff..."
                  className="w-full h-9 pl-9 pr-3 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                />
              </div>

              <select
                value={category}
                onChange={(e) => {
                  setPage(1);
                  setCategory(e.target.value);
                }}
                aria-label="Filter by category"
                className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                <option value="all">All</option>
                <option value="duplicate">Duplicates</option>
                <option value="not_relevant">Not Relevant</option>
                <option value="filtered_noise">Filtered Noise</option>
                <option value="past_due">Past Due (Hidden)</option>
                <option value="non_new_rfp">Other Changes (Hidden)</option>
                <option value="no_content_change">No Content Change</option>
                <option value="unreadable_content">Unreadable Content</option>
                <option value="rejected_webhook">Webhook Rejected</option>
                <option value="baseline">Baseline</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {
        error && (
          <div className="p-3 bg-red-50 text-red-700 border border-red-200 rounded-xl text-xs">
            {error}
          </div>
        )
      }

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        {loading ? (
          <FilteredCardsSkeleton rows={6} />
        ) : (
          <div className="divide-y divide-slate-200">
            {items.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No filtered checks, hidden items, or duplicates found.
              </div>
            ) : (
              items.map((item) => {
                const badge = CATEGORY_BADGES[item.category];
                const sourceBadge = SOURCE_DISPLAY_BADGES[item.sourceKey] ?? {
                  label: "PageCrawl",
                  cls: "bg-slate-100 text-slate-700",
                };
                const isActionableDecision =
                  item.refKind !== "webhook_attempt" &&
                  item.refKind !== "possible_duplicate" &&
                  item.canRestore;
                const isDuplicateRow = item.refKind === "possible_duplicate";
                const isInspectable =
                  item.refKind !== "webhook_attempt" &&
                  (item.refKind !== "possible_duplicate" || Boolean(item.inspectChangeId));

                return (
                  <div
                    key={item.uid}
                    onClick={() => isInspectable && void handleOpenDrawer(item)}
                    className={`p-4 transition-colors space-y-2.5 ${isInspectable
                      ? "hover:bg-sky-50/40 cursor-pointer border-l-4 border-l-transparent hover:border-l-sky-500"
                      : "hover:bg-slate-50/70"
                      }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {item.schoolId ? (
                            <Link
                              href={`/schools/${item.schoolId}`}
                              onClick={(e) => e.stopPropagation()}
                              className="text-sm font-medium text-slate-900 hover:text-sky-700 hover:underline"
                            >
                              {item.schoolName}
                            </Link>
                          ) : (
                            <span className="text-sm font-medium text-slate-900">
                              {item.schoolName}
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${sourceBadge.cls}`}
                          >
                            {sourceBadge.label}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          {item.captureLabel && item.captureLabel !== sourceBadge.label && (
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]">
                              {item.captureLabel}
                            </span>
                          )}
                          {isInspectable && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${item.reviewStatus === "reviewed"
                                ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                                : item.reviewStatus === "flagged"
                                  ? "bg-amber-50 text-amber-800 border-amber-200"
                                  : "bg-sky-50 text-sky-800 border-sky-200"
                                }`}
                            >
                              {item.reviewStatus === "reviewed"
                                ? "✓ Reviewed"
                                : item.reviewStatus === "flagged"
                                  ? "⚑ Flagged"
                                  : "New"}
                            </span>
                          )}
                          {isActionableDecision && !item.userTrainedNotRelevant && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-semibold">
                              Needs Review
                            </span>
                          )}
                          {item.userTrainedNotRelevant && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                              ✓ AI Trained: Not New RFP
                            </span>
                          )}
                          {item.hasProcurementSignal && (
                            <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[11px] font-semibold">
                              Procurement Signal
                            </span>
                          )}
                        </div>

                        {(item.rfpId || item.rfpTitle) && (
                          <div className="text-xs font-medium text-slate-800">
                            {item.rfpId ? `${item.rfpId}: ` : ""}
                            {item.rfpTitle || "—"}
                            {item.dueDate ? ` (Due: ${item.dueDate})` : ""}
                          </div>
                        )}

                        {item.duplicateOf && (
                          <div className="text-xs px-2.5 py-1.5 rounded-lg bg-orange-50/80 border border-orange-200/80 text-orange-950 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <GitMerge className="w-3.5 h-3.5 text-orange-700 shrink-0" />
                              <span className="font-semibold">Duplicates with:</span>
                              <span className="font-medium">
                                {item.duplicateOf.rfpTitle || item.duplicateOf.rfpNumber || "Existing RFP"}
                              </span>
                              {item.duplicateOf.rfpNumber && (
                                <span className="text-orange-800">({item.duplicateOf.rfpNumber})</span>
                              )}
                              <span className="text-orange-700">
                                · {Math.round(item.duplicateOf.similarity * 100)}% match
                                {item.duplicateOf.schoolName ? ` · ${item.duplicateOf.schoolName}` : ""}
                              </span>
                              {item.duplicateOf.matchedLocation && (
                                <span className="px-2 py-0.5 rounded-full bg-white/90 border border-orange-200 text-[11px] font-medium text-orange-900">
                                  In: {item.duplicateOf.matchedLocation}
                                </span>
                              )}
                            </div>
                            {item.duplicateOf.matchedChangeId && (
                              <Link
                                href={`/rfp/${item.duplicateOf.matchedChangeId}`}
                                target="_blank"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-orange-300 text-[11px] font-semibold text-orange-900 hover:bg-orange-100 shrink-0"
                              >
                                Inspect Original Entry
                                <ExternalLink className="w-3 h-3" />
                              </Link>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                          <span>{formatIstDate(item.timestamp, showRawIso)}</span>
                          {item.schoolUrl && (
                            <a
                              href={item.schoolUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-sky-600 hover:underline max-w-md truncate"
                            >
                              School Page <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          )}
                          {item.pagecrawlLink && (
                            <a
                              href={item.pagecrawlLink}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-sky-600 hover:underline"
                            >
                              PageCrawl <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          )}
                          {isInspectable && (
                            <span className="inline-flex items-center gap-1 text-sky-700 font-medium">
                              <PanelRightOpen className="w-3.5 h-3.5" />
                              Click to inspect diff &amp; page context
                            </span>
                          )}
                        </div>
                      </div>

                      {isActionableDecision && (
                        <div
                          className="flex flex-wrap items-center gap-2 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={busyUid === item.uid}
                            onClick={() => handleDecision(item, "mark_new_rfp")}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            New RFP
                          </button>
                          <button
                            type="button"
                            disabled={busyUid === item.uid}
                            onClick={() => handleDecision(item, "mark_not_new_rfp")}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Not New RFP
                          </button>
                        </div>
                      )}

                      {isDuplicateRow && (
                        <div
                          className="flex flex-wrap items-center gap-2 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={busyUid === item.uid}
                            onClick={() => handleDuplicateAction(item, "merge")}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                          >
                            <GitMerge className="w-3.5 h-3.5" />
                            Confirm &amp; Merge Duplicate
                          </button>
                          <button
                            type="button"
                            disabled={busyUid === item.uid}
                            onClick={() => handleDuplicateAction(item, "dismiss")}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer shadow-xs"
                          >
                            Not a Duplicate
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="text-xs text-slate-700">
                      <span className="font-semibold text-slate-900">Filter Reason: </span>
                      {item.reason}
                    </div>

                    <DiffPreviewBox
                      summary={item.diffSummary}
                      fallbackText={item.diffLines}
                    />
                  </div>
                );
              })
            )}
          </div>
        )}

        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          loading={loading}
          onPageChange={setPage}
        />
      </div>

      <ChangeDetailDrawer
        changeId={drawerChangeId}
        initialDetail={drawerInitialDetail}
        showRawIso={showRawIso}
        showOtherChanges={true}
        filterReason={drawerItem?.reason}
        onStatusOverride={
          drawerItem?.refKind === "check_ledger"
            ? async (nextStatus) => {
              const res = await fetch("/api/filtered-reports", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "set_status",
                  refKind: "check_ledger",
                  id: drawerItem.refId,
                  reviewStatus: nextStatus,
                }),
              });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              setItems((prev) =>
                prev.map((x) =>
                  x.uid === drawerItem.uid ? { ...x, reviewStatus: nextStatus } : x
                )
              );
              setDrawerItem((prev) =>
                prev ? { ...prev, reviewStatus: nextStatus } : prev
              );
            }
            : drawerItem?.refKind === "processing_log"
              ? async (nextStatus) => {
                const res = await fetch("/api/admin/hidden", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "set_status",
                    refKind: "processing_log",
                    id: drawerItem.refId,
                    reviewStatus: nextStatus,
                  }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                setItems((prev) =>
                  prev.map((x) =>
                    x.uid === drawerItem.uid ? { ...x, reviewStatus: nextStatus } : x
                  )
                );
                setDrawerItem((prev) =>
                  prev ? { ...prev, reviewStatus: nextStatus } : prev
                );
              }
              : undefined
        }
        onDecisionOverride={
          drawerItem &&
            drawerItem.refKind !== "webhook_attempt" &&
            drawerItem.refKind !== "possible_duplicate"
            ? async (nextType) => {
              await handleDecision(
                drawerItem,
                nextType === "new_rfp" ? "mark_new_rfp" : "mark_not_new_rfp"
              );
            }
            : undefined
        }
        onClose={() => {
          setDrawerChangeId(null);
          setDrawerInitialDetail(null);
          setDrawerItem(null);
        }}
        onUpdated={() => loadReports({ silent: true })}
      />
    </div >
  );
}

function StatBox({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number;
  tone?: "default" | "emerald" | "red" | "sky" | "amber" | "orange";
}) {
  const cls =
    tone === "emerald"
      ? "border-l-4 border-l-emerald-500"
      : tone === "red"
        ? "border-l-4 border-l-red-500 bg-red-50/40"
        : tone === "sky"
          ? "border-l-4 border-l-sky-500"
          : tone === "amber"
            ? "border-l-4 border-l-amber-500"
            : tone === "orange"
              ? "border-l-4 border-l-orange-500"
              : "";

  return (
    <div className={`p-3 rounded-xl bg-white border border-slate-200/90 shadow-2xs ${cls}`}>
      <div className="text-[11px] font-medium text-slate-500">{label}</div>
      <div className="text-xl font-bold text-slate-900 mt-0.5">{value}</div>
    </div>
  );
}
