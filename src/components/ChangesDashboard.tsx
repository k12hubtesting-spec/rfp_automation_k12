"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, Clock, FileText, ChevronDown, ChevronRight, RefreshCw, Radio, ClipboardCheck } from "lucide-react";
import { CHANGE_TYPES } from "@/config/classifier";
import { formatIstDate } from "@/lib/formatDate";
import {
  formatUpdateSummaryLine,
  getPrimaryDisplayBadge,
  isShownUpdateType,
  SOURCE_DISPLAY_BADGES,
} from "@/lib/pipeline/updateLabels";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { setShowOtherChangesPref } from "@/store/slices/userSlice";
import Skeleton from "react-loading-skeleton";
import { ChangeDetailDrawer } from "./ChangeDetailDrawer";
import { PageHeader } from "./PageHeader";
import { SearchInput } from "./SearchInput";
import { FilterBarSkeleton, StatsRowSkeleton, TableRowsSkeleton } from "./Skeletons";
import { Pagination } from "./Pagination";
import { useToast } from "./Toaster";
import { useDebouncedSearch } from "@/lib/useDebouncedSearch";
import { getCachedList, invalidateCachedList, setCachedList } from "@/lib/clientListCache";

interface ChangeItemRow {
  id: number;
  schoolId: number | null;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  sourceKey?: string;
  agencyName?: string;
  isEducation?: boolean;
  postedDate?: string;
  sourceNotice?: string;
  detectedAt: string;
  changeType: string;
  rfpTitle: string;
  rfpId: string;
  dueDate: string;
  oldValue?: string;
  newValue?: string;
  summary: string;
  confidence: number;
  needsReview: boolean;
  isImportant: boolean;
  tags: string[];
  linksUnavailable?: boolean;
  detailUrl?: string;
  documents?: Array<{ url: string; label: string; file_type: string }>;
  ownerEmail?: string;
  reviewStatus: string;
  notes?: string;
  updateOneLiner?: string;
}

interface ChangeEntryRow {
  entryKey: string;
  id: number;
  schoolId: number | null;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  dayIst?: string;
  detectedAt: string;
  changeCount: number;
  summaryLine: string;
  sources: string[];
  docsCount: number;
  isImportant: boolean;
  needsReview: boolean;
  reviewStatus: string;
  ownerEmail?: string;
  assignedTo?: string[];
  items: Array<ChangeItemRow & { assigneeName?: string }>;
}

interface OwnerOption {
  id: number;
  email: string;
}

interface StatsData {
  changesToday: number;
  updatedToday?: number;
  newRfpsThisWeek: number;
  closingSoon: number;
  needsReviewCount: number;
}

const SOURCE_BADGES: Record<string, { label: string; cls: string }> = {
  pagecrawl: { label: "PageCrawl", cls: "bg-slate-100 text-slate-700" },
  nc_evp: { label: "NC eVP", cls: "bg-emerald-100 text-emerald-800" },
  crw: { label: "CRW", cls: "bg-indigo-100 text-indigo-800" },
  demandstar: { label: "DemandStar", cls: "bg-amber-100 text-amber-800" },
  bidnet: { label: "BidNet", cls: "bg-purple-100 text-purple-800" },
};

const BADGE_COLORS: Record<string, string> = {
  new_rfp: "bg-emerald-100 text-emerald-800",
  due_date_changed: "bg-amber-100 text-amber-800",
  status_changed: "bg-blue-100 text-blue-800",
  closed_or_awarded: "bg-slate-200 text-slate-800",
  addendum: "bg-purple-100 text-purple-800",
  title_or_id_changed: "bg-indigo-100 text-indigo-800",
  removed: "bg-red-100 text-red-800",
  other: "bg-slate-100 text-slate-700",
};

export function ChangesDashboard({
  defaultNeedsReview = false,
  title = "New RFPs",
}: {
  defaultNeedsReview?: boolean;
  title?: string;
}) {
  const [items, setItems] = useState<ChangeEntryRow[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedEntry, setSelectedEntry] = useState<ChangeEntryRow | null>(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const [stats, setStats] = useState<StatsData | null>(null);

  const {
    value: q,
    setValue: setQ,
    debouncedValue: debouncedQ,
    isPending: searchPending,
    flush: flushSearch,
    reset: resetSearch,
  } = useDebouncedSearch({
    onDebouncedChange: () => setPage(1),
  });
  const [kind, setKind] = useState<"all" | "new" | "updated">("all");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const dispatch = useAppDispatch();
  const toast = useToast();
  const user = useAppSelector((s) => s.user);
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [assigneesList, setAssigneesList] = useState<Array<{ id: number; name: string }>>([]);
  const showOtherChanges = defaultNeedsReview ? false : user.showOtherChanges;
  const role = user.role;
  const isAdmin = user.role === "admin" && user.effectiveRole === "admin";
  const effectiveAssigneeFilter = !isAdmin
    ? defaultNeedsReview
      ? ""
      : user.assigneeName || ""
    : assigneeFilter;
  const queryAssigneeFilter = isAdmin ? assigneeFilter : "";
  const [pendingEvents, setPendingEvents] = useState<
    Array<{ id: number; schoolName: string; receivedAt: string; processStatus: string; statusLabel: string }>
  >([]);
  const [pendingTotalCount, setPendingTotalCount] = useState(0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [sort, setSort] = useState<"detected_at" | "due_date">("detected_at");
  const [showRawIso, setShowRawIso] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedChangeIds, setSelectedChangeIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [lastDismissedIds, setLastDismissedIds] = useState<number[]>([]);

  const statsAbortRef = useRef<AbortController | null>(null);
  const changesAbortRef = useRef<AbortController | null>(null);

  const loadStats = useCallback((opts?: { force?: boolean }) => {
    if (!user.loaded || defaultNeedsReview) return;
    statsAbortRef.current?.abort();
    const controller = new AbortController();
    statsAbortRef.current = controller;
    const params = new URLSearchParams();
    params.set("educationOnly", "true");
    if (showOtherChanges) params.set("showOtherChanges", "true");
    params.set("hidePastDue", "true");
    if (queryAssigneeFilter) params.set("assignee", queryAssigneeFilter);
    const statsCacheKey = `stats:${params.toString()}`;
    const cachedStats = !opts?.force ? getCachedList<StatsData>(statsCacheKey) : null;
    if (cachedStats) {
      setStats(cachedStats.data);
    }
    fetch(`/api/stats?${params.toString()}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) {
          setStats(d);
          setCachedList(statsCacheKey, d);
        }
      })
      .catch(() => { });
  }, [user.loaded, defaultNeedsReview, showOtherChanges, queryAssigneeFilter]);

  const loadChanges = useCallback(
    (opts?: { silent?: boolean; force?: boolean }) => {
      if (!user.loaded) {
        if (user.error) {
          setLoading(false);
          setHasLoaded(true);
        }
        return;
      }
      changesAbortRef.current?.abort();
      const controller = new AbortController();
      changesAbortRef.current = controller;
      setError("");
      const params = new URLSearchParams({
        page: String(page),
        limit: "25",
        sort,
        order: "desc",
      });
      if (debouncedQ) params.set("q", debouncedQ);
      if (!defaultNeedsReview && kind !== "all") params.set("kind", kind);
      if (!defaultNeedsReview && type) params.set("type", type);
      if (!defaultNeedsReview && status) params.set("status", status);
      if (defaultNeedsReview) {
        params.set("needsReview", "true");
      } else {
        params.set("needsReview", "false");
      }
      if (sourceFilter) params.set("source", sourceFilter);
      if (queryAssigneeFilter && queryAssigneeFilter !== "all") {
        params.set("assignee", queryAssigneeFilter);
      }
      params.set("educationOnly", "true");
      if (!defaultNeedsReview && showOtherChanges) params.set("showOtherChanges", "true");
      params.set("hidePastDue", "true");
      if (from) params.set("from", from);
      if (to) params.set("to", to);

      const cacheKey = `changes:${params.toString()}`;
      const cached = !opts?.force
        ? getCachedList<{
            items: ChangeEntryRow[];
            total: number;
            totalPages: number;
            assignees?: Array<{ id: number; name: string }>;
            pendingEvents?: Array<{ id: number; schoolName: string; receivedAt: string; processStatus: string; statusLabel: string }>;
            pendingTotalCount?: number;
          }>(cacheKey)
        : null;

      if (cached && !opts?.silent) {
        setItems(cached.data.items);
        setTotal(cached.data.total);
        setTotalPages(cached.data.totalPages);
        if (cached.data.assignees) setAssigneesList(cached.data.assignees);
        if (page === 1 && cached.data.pendingEvents) {
          setPendingEvents(cached.data.pendingEvents);
          setPendingTotalCount(cached.data.pendingTotalCount ?? cached.data.pendingEvents.length);
        }
        setHasLoaded(true);
        setLoading(false);
      } else if (!opts?.silent) {
        setLoading(true);
      }

      fetch(`/api/changes?${params.toString()}`, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((data) => {
          const nextItems = (data.items ?? []) as typeof items;
          const nextTotal = data.total ?? 0;
          const nextTotalPages = data.totalPages ?? 1;
          setItems(nextItems);
          if (page === 1 && Array.isArray(data.pendingEvents)) {
            setPendingEvents(data.pendingEvents);
            setPendingTotalCount(
              typeof data.pendingTotalCount === "number"
                ? data.pendingTotalCount
                : data.pendingEvents.length
            );
          }
          setTotal(nextTotal);
          setTotalPages(nextTotalPages);
          if (Array.isArray(data.assignees)) setAssigneesList(data.assignees);
          setCachedList(cacheKey, {
            items: nextItems,
            total: nextTotal,
            totalPages: nextTotalPages,
            assignees: Array.isArray(data.assignees) ? data.assignees : undefined,
            pendingEvents: page === 1 && Array.isArray(data.pendingEvents) ? data.pendingEvents : undefined,
            pendingTotalCount:
              page === 1 && Array.isArray(data.pendingEvents)
                ? typeof data.pendingTotalCount === "number"
                  ? data.pendingTotalCount
                  : data.pendingEvents.length
                : undefined,
          });
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (!cached) {
            setError(err instanceof Error ? err.message : "Failed to load changes");
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setHasLoaded(true);
            setLoading(false);
          }
        });
    },
    [
      user.loaded,
      user.error,
      page,
      sort,
      debouncedQ,
      kind,
      type,
      status,
      sourceFilter,
      queryAssigneeFilter,
      defaultNeedsReview,
      showOtherChanges,
      from,
      to,
    ]
  );

  useEffect(() => {
    loadStats();
    return () => statsAbortRef.current?.abort();
  }, [loadStats]);

  useEffect(() => {
    loadChanges();
    return () => changesAbortRef.current?.abort();
  }, [loadChanges]);

  useEffect(() => {
    if (!user.loaded) return;
    const intervalMs = pendingEvents.length > 0 ? 10_000 : 120_000;
    const timer = setInterval(() => {
      loadChanges({ silent: true });
      loadStats();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [user.loaded, pendingEvents.length, loadChanges, loadStats]);

  const allVisibleIds = items.flatMap((entry) => entry.items.map((i) => i.id));
  const allVisibleSelected =
    allVisibleIds.length > 0 && allVisibleIds.every((id) => selectedChangeIds.includes(id));

  async function handleBulkDismiss() {
    if (selectedChangeIds.length === 0) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        `Dismiss ${selectedChangeIds.length} selected item(s) as not relevant? You can restore them anytime from Filtered Reports.`
      )
    ) {
      return;
    }
    setBulkBusy(true);
    try {
      const res = await fetch("/api/changes/bulk-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: selectedChangeIds, action: "dismiss_not_relevant" }),
      });
      if (!res.ok) throw new Error(`Bulk dismiss failed (HTTP ${res.status})`);
      const data = (await res.json()) as { ids?: number[] };
      const count = (data.ids ?? selectedChangeIds).length;
      setLastDismissedIds(data.ids ?? selectedChangeIds);
      setSelectedChangeIds([]);
      toast.info(`Moved ${count} item(s) to Dismissed Records (auto-deletes in 7 days).`);
      invalidateCachedList("changes:");
      invalidateCachedList("stats:");
      invalidateCachedList("dismissed:");
      invalidateCachedList("filtered");
      loadChanges({ force: true });
      loadStats({ force: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed bulk dismiss";
      setError(msg);
      toast.error(msg);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleUndoDismiss() {
    if (lastDismissedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/changes/bulk-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: lastDismissedIds, action: "restore" }),
      });
      if (!res.ok) throw new Error(`Undo dismiss failed (HTTP ${res.status})`);
      setLastDismissedIds([]);
      toast.success("Restored dismissed item(s) to Needs Review.");
      invalidateCachedList("changes:");
      invalidateCachedList("stats:");
      invalidateCachedList("dismissed:");
      invalidateCachedList("filtered");
      loadChanges({ force: true });
      loadStats({ force: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed undo dismiss";
      setError(msg);
      toast.error(msg);
    } finally {
      setBulkBusy(false);
    }
  }

  const hasActiveFilters = Boolean(
    q || kind !== "all" || type || status || sourceFilter || (isAdmin && assigneeFilter) || from || to
  );

  return (
    <div className="space-y-5">
      <PageHeader
        icon={defaultNeedsReview ? ClipboardCheck : Radio}
        title={title}
        badge={total}
        subtitle={
          defaultNeedsReview
            ? "Review uncertain procurement detections and confirm or dismiss them."
            : "Confirmed new and updated procurement solicitations across all connected sources."
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                loadChanges({ force: true });
                loadStats({ force: true });
                toast.info("Refreshing list...");
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-sky-600" : ""}`} />
              Refresh
            </button>
            {/* <button
              type="button"
              onClick={() => setShowRawIso((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer transition-colors"
            >
              <Clock className="w-3.5 h-3.5" />
              {showRawIso ? "UTC (ISO)" : "IST"}
            </button> */}
          </>
        }
      />

      {!defaultNeedsReview &&
        (stats ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <StatCard label="New RFPs Today" value={stats.changesToday} accent="emerald" />
            <StatCard label="Updated RFPs Today" value={stats.updatedToday ?? 0} accent="sky" />
            <StatCard label="New RFPs This Week" value={stats.newRfpsThisWeek} />
            <Link href="/manual-review" className="block">
              <StatCard
                label="Manual Review Today"
                value={stats.needsReviewCount}
                highlight={stats.needsReviewCount > 0}
                interactive
              />
            </Link>
            <StatCard label="Closing Soon (7d)" value={stats.closingSoon} />
          </div>
        ) : (
          <StatsRowSkeleton count={5} />
        ))}

      {/* Compact Filters */}
      {!hasLoaded && loading ? (
        <FilterBarSkeleton showSecondaryRow={!defaultNeedsReview} />
      ) : (
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              value={q}
              onChange={setQ}
              onClear={resetSearch}
              onSubmit={flushSearch}
              isPending={searchPending}
              placeholder="Search school, RFP title, or ID..."
              className="flex-1 min-w-[220px]"
            />

            {!defaultNeedsReview && (
              <select
                value={kind}
                onChange={(e) => {
                  setPage(1);
                  setKind(e.target.value as "all" | "new" | "updated");
                }}
                className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                <option value="all">New / Updated: All</option>
                <option value="new">New RFPs Only</option>
                <option value="updated">Updated RFPs Only</option>
              </select>
            )}

            {!defaultNeedsReview && showOtherChanges && (
              <select
                value={type}
                onChange={(e) => {
                  setPage(1);
                  setType(e.target.value);
                }}
                className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                <option value="">All Change Types</option>
                {CHANGE_TYPES.filter((t) => t !== "not_relevant").map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}

            <select
              value={sourceFilter}
              onChange={(e) => {
                setPage(1);
                setSourceFilter(e.target.value);
              }}
              className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            >
              <option value="">All Sources</option>
              <option value="pagecrawl">PageCrawl</option>
              <option value="nc_evp">NC eVP</option>
              <option value="crw">CRW Consulting</option>
              <option value="demandstar">DemandStar</option>
              <option value="bidnet">BidNet Direct</option>
            </select>

            {isAdmin && assigneesList.length > 0 && (
              <select
                value={effectiveAssigneeFilter}
                onChange={(e) => {
                  setPage(1);
                  setAssigneeFilter(e.target.value);
                }}
                className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                <option value="">All Assignees</option>
                {assigneesList.map((a) => (
                  <option key={a.id} value={a.name}>
                    Assigned: {a.name}
                  </option>
                ))}
              </select>
            )}

            {!defaultNeedsReview && (
              <select
                value={status}
                onChange={(e) => {
                  setPage(1);
                  setStatus(e.target.value);
                }}
                className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                <option value="">All Review Statuses</option>
                <option value="new">New</option>
                <option value="reviewed">Reviewed</option>
                <option value="flagged">Flagged</option>
              </select>
            )}

            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as "detected_at" | "due_date")}
              className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            >
              <option value="detected_at">Sort: Detected</option>
              <option value="due_date">Sort: Due Date</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-4">
              {!defaultNeedsReview && (
                <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showOtherChanges}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setPage(1);
                      dispatch(setShowOtherChangesPref(next));
                      if (!next) setType("");
                      fetch("/api/user/preferences", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ showOtherChanges: next }),
                      })
                        .then((r) => {
                          if (!r.ok) toast.error("Failed to save preference");
                        })
                        .catch(() => toast.error("Failed to save preference"));
                    }}
                    className="rounded border-slate-300"
                  />
                  <span className="font-medium">Show other changes (removed, status, due date, addenda)</span>
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-500">From</span>
              <input
                type="date"
                value={from}
                onChange={(e) => {
                  setPage(1);
                  setFrom(e.target.value);
                }}
                className="h-8 px-2 border border-slate-200 rounded-lg text-xs text-slate-700"
              />
              <span className="text-slate-500">To</span>
              <input
                type="date"
                value={to}
                onChange={(e) => {
                  setPage(1);
                  setTo(e.target.value);
                }}
                className="h-8 px-2 border border-slate-200 rounded-lg text-xs text-slate-700"
              />
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setPage(1);
                    resetSearch();
                    setKind("all");
                    setType("");
                    setStatus("");
                    setSourceFilter("");
                    setAssigneeFilter("");
                    setFrom("");
                    setTo("");
                  }}
                  className="h-8 px-2.5 text-xs font-medium text-sky-700 hover:bg-sky-50 rounded-lg cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Pending classification live events */}
      {pendingEvents.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2">
          <div className="text-xs font-semibold text-amber-900">
            Pending classification ({pendingTotalCount || pendingEvents.length} newly received event{(pendingTotalCount || pendingEvents.length) === 1 ? "" : "s"}
            {pendingTotalCount > pendingEvents.length ? ` — showing latest ${pendingEvents.length}` : ""})
          </div>
          <div className="flex flex-wrap gap-2">
            {pendingEvents.map((pe) => (
              <span
                key={pe.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white border border-amber-200 text-xs text-slate-800"
              >
                <span className="font-medium">{pe.schoolName}</span>
                <span className="text-slate-500">({formatIstDate(pe.receivedAt)})</span>
                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-medium">
                  {pe.statusLabel}
                </span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        {(selectedChangeIds.length > 0 || lastDismissedIds.length > 0) && (
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-sm">
            {selectedChangeIds.length > 0 ? (
              <div className="flex items-center gap-3">
                <span className="text-slate-700 font-medium">
                  {selectedChangeIds.length} item(s) selected
                </span>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={handleBulkDismiss}
                  className="px-3 py-1 bg-slate-800 text-white rounded text-xs font-medium hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                >
                  {bulkBusy ? "Dismissing..." : "Dismiss as not relevant"}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedChangeIds([])}
                  className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Clear
                </button>
              </div>
            ) : (
              <div />
            )}
            {lastDismissedIds.length > 0 && role === "admin" && (
              <div className="flex items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1 rounded">
                <span>Dismissed {lastDismissedIds.length} item(s) as not relevant.</span>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={handleUndoDismiss}
                  className="font-semibold underline hover:text-amber-950 cursor-pointer"
                >
                  Undo dismiss
                </button>
              </div>
            )}
          </div>
        )}
        {error && (
          <div className="p-4 text-sm text-red-700 bg-red-50 border-b border-red-200">
            {error}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider uppercase text-slate-500">
              <tr>
                <th className="px-3 py-3 w-10">
                  {loading && items.length === 0 ? (
                    <Skeleton width={16} height={16} borderRadius={4} />
                  ) : (
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedChangeIds(allVisibleIds);
                        } else {
                          setSelectedChangeIds([]);
                        }
                      }}
                      className="w-4 h-4 rounded border-slate-300 accent-sky-600 cursor-pointer align-middle"
                      aria-label="Select all visible"
                    />
                  )}
                </th>
                <th className="px-4 py-3">School / Agency</th>
                <th className="px-4 py-3">Sources</th>
                <th className="px-4 py-3">Assigned To</th>
                <th className="px-4 py-3">Summary &amp; RFP Titles</th>
                <th className="px-4 py-3">Count</th>
                {defaultNeedsReview && <th className="px-4 py-3">Due Date</th>}
                <th className="px-4 py-3">Detected (IST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {
                loading ? (
                  <TableRowsSkeleton cols={defaultNeedsReview ? 8 : 7} rows={8} hasCheckboxCol />
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={defaultNeedsReview ? 8 : 7} className="px-4 py-10 text-center text-slate-500">
                      No RFP entries match the current filters.
                    </td>
                  </tr>
                ) : (
                  items.map((entry) => {
                    const isExp = Boolean(expanded[entry.entryKey]);
                    const titles = entry.items
                      .map((i) => i.rfpTitle)
                      .filter(Boolean)
                      .slice(0, 3);
                    const reviewedCount = entry.items.filter((i) => i.reviewStatus === "reviewed").length;
                    const flaggedCount = entry.items.filter((i) => i.reviewStatus === "flagged").length;
                    const entryDueDates = Array.from(
                      new Set(entry.items.map((i) => i.dueDate?.trim()).filter(Boolean))
                    );
                    const rowHighlightCls =
                      entry.reviewStatus === "reviewed"
                        ? "bg-emerald-50/50 hover:bg-emerald-50/90 border-l-4 border-l-emerald-500"
                        : entry.reviewStatus === "flagged"
                          ? "bg-amber-50/60 hover:bg-amber-50/90 border-l-4 border-l-amber-500"
                          : reviewedCount > 0 || flaggedCount > 0
                            ? "bg-sky-50/25 hover:bg-slate-50 border-l-4 border-l-sky-400"
                            : "hover:bg-slate-50 border-l-4 border-l-transparent";

                    return (
                      <Fragment key={entry.entryKey}>
                        <tr
                          onClick={() => {
                            setSelectedEntry(entry);
                            setSelectedId(entry.items[0]?.id ?? entry.id);
                          }}
                          className={`${rowHighlightCls} cursor-pointer transition-colors`}
                        >
                          <td
                            className="px-3 py-3"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={entry.items.every((i) => selectedChangeIds.includes(i.id))}
                              onChange={(e) => {
                                const entryIds = entry.items.map((i) => i.id);
                                if (e.target.checked) {
                                  setSelectedChangeIds((prev) =>
                                    Array.from(new Set([...prev, ...entryIds]))
                                  );
                                } else {
                                  setSelectedChangeIds((prev) =>
                                    prev.filter((id) => !entryIds.includes(id))
                                  );
                                }
                              }}
                              className="w-4 h-4 rounded border-slate-300 accent-sky-600 cursor-pointer align-middle"
                              aria-label={`Select ${entry.schoolName}`}
                            />
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-900">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpanded((prev) => ({
                                    ...prev,
                                    [entry.entryKey]: !prev[entry.entryKey],
                                  }));
                                }}
                                className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                                title="Expand changes"
                              >
                                {isExp ? (
                                  <ChevronDown className="w-4 h-4" />
                                ) : (
                                  <ChevronRight className="w-4 h-4" />
                                )}
                              </button>
                              <div>
                                <div>{entry.schoolName}</div>
                                {entry.schoolUrl && (
                                  <a
                                    href={entry.schoolUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="text-xs text-sky-600 hover:underline truncate max-w-[200px] block"
                                  >
                                    {entry.schoolUrl}
                                  </a>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex flex-wrap gap-1">
                              {(entry.sources ?? ["pagecrawl"]).map((sk) => {
                                const badge = SOURCE_DISPLAY_BADGES[sk] ?? {
                                  label: sk,
                                  cls: "bg-slate-100 text-slate-700",
                                };
                                return (
                                  <span
                                    key={sk}
                                    className={`px-2 py-0.5 rounded-full text-xs font-medium ${badge.cls}`}
                                  >
                                    {badge.label}
                                  </span>
                                );
                              })}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {entry.assignedTo && entry.assignedTo.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {entry.assignedTo.map((name) => (
                                  <span
                                    key={name}
                                    className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 text-xs font-medium capitalize"
                                  >
                                    {name}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-slate-800">
                                {entry.summaryLine}
                              </span>
                              {entry.reviewStatus === "reviewed" ? (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                  ✓ Reviewed
                                </span>
                              ) : entry.reviewStatus === "flagged" ? (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 border border-amber-200">
                                  ⚑ Flagged
                                </span>
                              ) : reviewedCount > 0 ? (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  {reviewedCount}/{entry.items.length} reviewed
                                </span>
                              ) : null}
                              {entry.isImportant && (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900">
                                  ★ Important
                                </span>
                              )}
                              {entry.docsCount > 0 && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-xs">
                                  <FileText className="w-3 h-3" />
                                  {entry.docsCount}
                                </span>
                              )}
                            </div>
                            {titles.length > 0 && (
                              <div className="text-xs text-slate-600 mt-0.5 truncate max-w-md">
                                {titles.join(" · ")}
                                {entry.items.length > 3 ? ` (+${entry.items.length - 3} more)` : ""}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 text-xs font-semibold">
                              {entry.changeCount}
                            </span>
                          </td>
                          {defaultNeedsReview && (
                            <td className="px-4 py-3 whitespace-nowrap text-xs text-slate-600">
                              {entryDueDates.length === 0
                                ? "—"
                                : entryDueDates.length === 1
                                  ? entryDueDates[0]
                                  : `${entryDueDates[0]} (+${entryDueDates.length - 1})`}
                            </td>
                          )}
                          <td className="px-4 py-3 whitespace-nowrap text-xs text-slate-600">
                            {formatIstDate(entry.detectedAt, showRawIso)}
                          </td>
                        </tr>
                        {isExp &&
                          entry.items.map((child) => {
                            const childHighlightCls =
                              child.reviewStatus === "reviewed"
                                ? "bg-emerald-50/50 hover:bg-emerald-50/90 border-l-4 border-l-emerald-500"
                                : child.reviewStatus === "flagged"
                                  ? "bg-amber-50/60 hover:bg-amber-50/90 border-l-4 border-l-amber-500"
                                  : "bg-slate-50/80 hover:bg-sky-50/50 border-l-4 border-l-transparent";
                            return (
                              <tr
                                key={`child-${child.id}`}
                                onClick={() => {
                                  setSelectedEntry(entry);
                                  setSelectedId(child.id);
                                }}
                                className={`${childHighlightCls} cursor-pointer text-xs transition-colors`}
                              >
                                <td className="pl-10 pr-4 py-2 text-slate-500">↳</td>
                                <td className="px-4 py-2">
                                  {(() => {
                                    const childBadge = getPrimaryDisplayBadge({
                                      changeType: child.changeType,
                                      needsReview: child.needsReview,
                                      showOtherChanges,
                                    });
                                    return (
                                      <span
                                        className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${childBadge.cls}`}
                                      >
                                        {childBadge.label}
                                      </span>
                                    );
                                  })()}
                                  {(child as { isPastDue?: boolean }).isPastDue && (
                                    <span className="ml-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-rose-100 text-rose-800">
                                      Past due
                                    </span>
                                  )}
                                </td>
                                <td className="px-4 py-2 whitespace-nowrap">
                                  {(() => {
                                    const sk = child.sourceKey || "pagecrawl";
                                    const badge = SOURCE_DISPLAY_BADGES[sk] ?? {
                                      label: sk,
                                      cls: "bg-slate-100 text-slate-700",
                                    };
                                    return (
                                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${badge.cls}`}>
                                        {badge.label}
                                      </span>
                                    );
                                  })()}
                                </td>
                                <td className="px-4 py-2 whitespace-nowrap">
                                  {child.assigneeName ? (
                                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 text-[11px] font-medium capitalize">
                                      {child.assigneeName}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </td>
                                <td className="px-4 py-2">
                                  <span className="font-medium text-slate-800">
                                    {child.rfpId
                                      ? `${child.rfpId}: ${child.rfpTitle || child.summary || "—"}`
                                      : child.rfpTitle || child.summary || "—"}
                                  </span>
                                  {child.reviewStatus === "reviewed" && (
                                    <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                      ✓ Reviewed
                                    </span>
                                  )}
                                  {child.reviewStatus === "flagged" && (
                                    <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-900 border border-amber-200">
                                      ⚑ Flagged
                                    </span>
                                  )}
                                  {isShownUpdateType(child.changeType) && (
                                    <div className="text-[11px] text-sky-800 font-medium mt-0.5">
                                      {child.updateOneLiner || formatUpdateSummaryLine(child)}
                                      {child.sourceNotice === "first seen as an update" && (
                                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-normal">
                                          first seen as an update
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  {defaultNeedsReview && Array.isArray((child as { changedLinesPreview?: string[] }).changedLinesPreview) &&
                                    ((child as { changedLinesPreview?: string[] }).changedLinesPreview?.length ?? 0) > 0 && (
                                      <div className="mt-1 text-[11px] font-mono text-slate-600 bg-white border border-slate-200 rounded px-2 py-1 space-y-0.5 max-w-md">
                                        {(child as { changedLinesPreview?: string[] }).changedLinesPreview!.slice(0, 5).map((ln, i) => (
                                          <div key={i} className="truncate">{ln}</div>
                                        ))}
                                      </div>
                                    )}
                                  {defaultNeedsReview && (
                                    <div className="mt-1 flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          try {
                                            const res = await fetch(`/api/changes/${child.id}`, {
                                              method: "PATCH",
                                              headers: { "Content-Type": "application/json" },
                                              body: JSON.stringify({ changeType: "new_rfp", needsReview: false, reviewStatus: "reviewed" }),
                                            });
                                            if (!res.ok) throw new Error(`HTTP ${res.status}`);
                                            const payload = (await res.json().catch(() => null)) as {
                                              assignmentInfo?: {
                                                assignments?: Array<{ assigneeName: string; tabName: string; status: string }>;
                                                sheetWritten?: number;
                                                skippedReasons?: string[];
                                              };
                                            } | null;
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
                                            invalidateCachedList("changes:");
                                            invalidateCachedList("stats:");
                                            invalidateCachedList("filtered");
                                            loadChanges({ force: true });
                                            loadStats({ force: true });
                                          } catch (err) {
                                            toast.error(err instanceof Error ? err.message : "Failed to confirm New RFP");
                                          }
                                        }}
                                        className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium cursor-pointer"
                                      >
                                        New RFP
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          try {
                                            const res = await fetch(`/api/changes/${child.id}`, {
                                              method: "PATCH",
                                              headers: { "Content-Type": "application/json" },
                                              body: JSON.stringify({ changeType: "not_relevant", needsReview: false, reviewStatus: "reviewed" }),
                                            });
                                            if (!res.ok) throw new Error(`HTTP ${res.status}`);
                                            setLastDismissedIds([child.id]);
                                            toast.info("Marked as Not New RFP — AI updated for future checks.");
                                            invalidateCachedList("changes:");
                                            invalidateCachedList("stats:");
                                            invalidateCachedList("dismissed:");
                                            invalidateCachedList("filtered");
                                            loadChanges({ force: true });
                                            loadStats({ force: true });
                                          } catch (err) {
                                            toast.error(err instanceof Error ? err.message : "Failed to dismiss item");
                                          }
                                        }}
                                        className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium cursor-pointer"
                                      >
                                        Not New RFP
                                      </button>
                                    </div>
                                  )}
                                  {child.needsReview && child.summary && (
                                    <div className="mt-1 text-[11px] text-slate-500 max-w-md truncate">
                                      {child.summary.split(" | Changed lines:")[0].slice(0, 90)}
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-2 text-slate-400 whitespace-nowrap">—</td>
                                {defaultNeedsReview ? (
                                  <>
                                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                                      {child.dueDate || "—"}
                                    </td>
                                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                                      {formatIstDate(child.detectedAt, showRawIso)}
                                    </td>
                                  </>
                                ) : (
                                  <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                                    <div>{formatIstDate(child.detectedAt, showRawIso)}</div>
                                    {child.dueDate && (
                                      <div className="text-[11px] text-slate-500">Due: {child.dueDate}</div>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                      </Fragment>
                    );
                  })
                )}
            </tbody>
          </table>
        </div>

        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          loading={loading}
          onPageChange={setPage}
        />
      </div>

      <ChangeDetailDrawer
        changeId={selectedId}
        entryItems={(selectedEntry ? (items.find((e) => e.entryKey === selectedEntry.entryKey) ?? selectedEntry) : null)?.items}
        onSelectItemId={(id) => setSelectedId(id)}
        showRawIso={showRawIso}
        showOtherChanges={showOtherChanges}
        assigneeFilter={effectiveAssigneeFilter}
        onClose={() => {
          setSelectedId(null);
          setSelectedEntry(null);
        }}
        onUpdated={() => {
          invalidateCachedList("changes:");
          invalidateCachedList("stats:");
          invalidateCachedList("dismissed:");
          invalidateCachedList("filtered");
          loadChanges({ force: true });
          loadStats({ force: true });
        }}
      />
    </div>
  );
}

function StatCard({
  label,
  value,
  highlight = false,
  accent,
  interactive = false,
}: {
  label: string;
  value: number;
  highlight?: boolean;
  accent?: "emerald" | "sky";
  interactive?: boolean;
}) {
  const cardCls = highlight
    ? "bg-gradient-to-br from-amber-50 to-orange-50/60 border-amber-200/90"
    : accent === "emerald"
      ? "bg-white border-slate-200/90 border-l-4 border-l-emerald-500"
      : accent === "sky"
        ? "bg-white border-slate-200/90 border-l-4 border-l-sky-500"
        : "bg-white border-slate-200/90";

  return (
    <div
      className={`p-4 rounded-2xl border shadow-xs transition-all ${cardCls} ${interactive ? "hover:border-amber-300 hover:shadow-md hover:-translate-y-0.5 cursor-pointer" : ""
        }`}
    >
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</div>
      <div className="text-2xl font-bold tracking-tight text-slate-900 mt-1.5">{value}</div>
    </div>
  );
}
