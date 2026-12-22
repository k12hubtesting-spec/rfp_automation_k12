"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArchiveRestore,
  CheckCircle2,
  Clock,
  ExternalLink,
  PanelRightOpen,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import { ChangeDetailDrawer } from "./ChangeDetailDrawer";
import { PageHeader } from "./PageHeader";
import { Pagination } from "./Pagination";
import { SearchInput } from "./SearchInput";
import { FilterBarSkeleton, FilteredCardsSkeleton } from "./Skeletons";
import { useToast } from "./Toaster";
import { formatIstDate } from "@/lib/formatDate";
import { useDebouncedSearch } from "@/lib/useDebouncedSearch";
import { getCachedList, invalidateCachedList, setCachedList } from "@/lib/clientListCache";
import { useAppSelector } from "@/store/hooks";

interface DismissedItem {
  id: number;
  refKind: "rfp_change" | "check_ledger" | "processing_log";
  refId: number;
  sourceSection: "new_rfps" | "manual_review" | "filtered_records" | string;
  schoolId: number | null;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  sourceKey: string;
  rfpTitle: string;
  rfpId: string;
  dueDate: string;
  summary: string;
  diffLines: string;
  dismissedByUserId: number | null;
  dismissedByEmail: string;
  dismissedAt: string;
  expiresAt: string;
  daysRemaining: number;
  isOwn: boolean;
}

interface SourceCounts {
  all: number;
  new_rfps: number;
  manual_review: number;
  filtered_records: number;
}

interface DismissedUserOption {
  userId: number;
  email: string;
  count: number;
}

const SOURCE_SECTION_BADGES: Record<string, { label: string; cls: string }> = {
  new_rfps: { label: "From New RFPs", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  manual_review: { label: "From Manual Review", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  filtered_records: {
    label: "From Filtered-Out Records",
    cls: "bg-slate-100 text-slate-700 border-slate-200",
  },
};

export function DismissedRecordsClient() {
  const user = useAppSelector((s) => s.user);
  const isAdmin = user.role === "admin" && user.effectiveRole === "admin";
  const toast = useToast();

  const [items, setItems] = useState<DismissedItem[]>([]);
  const [sourceCounts, setSourceCounts] = useState<SourceCounts>({
    all: 0,
    new_rfps: 0,
    manual_review: 0,
    filtered_records: 0,
  });
  const [userOptions, setUserOptions] = useState<DismissedUserOption[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [page, setPage] = useState(1);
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
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState("");

  const [drawerItem, setDrawerItem] = useState<DismissedItem | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadDismissed = useCallback(
    (opts?: { silent?: boolean; force?: boolean }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setError("");

      const params = new URLSearchParams({
        source: sourceFilter,
        page: String(page),
        limit: "25",
      });
      if (debouncedQ) params.set("q", debouncedQ);
      if (isAdmin && selectedUserId) params.set("userId", selectedUserId);

      const cacheKey = `dismissed:${params.toString()}`;
      const cached = !opts?.force
        ? getCachedList<{
            items: DismissedItem[];
            total: number;
            totalPages: number;
            sourceCounts?: { all: number; new_rfps: number; manual_review: number; filtered_records: number };
            users?: DismissedUserOption[];
          }>(cacheKey)
        : null;

      if (cached && !opts?.silent) {
        setItems(cached.data.items);
        setTotal(cached.data.total);
        setTotalPages(cached.data.totalPages);
        if (cached.data.sourceCounts) setSourceCounts(cached.data.sourceCounts);
        if (cached.data.users) setUserOptions(cached.data.users);
        setHasLoaded(true);
        setLoading(false);
      } else if (!opts?.silent) {
        setLoading(true);
      }

      fetch(`/api/dismissed-records?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((data) => {
          const nextItems = (data.items ?? []) as DismissedItem[];
          const nextTotal = Number(data.total ?? 0);
          const nextTotalPages = Number(data.totalPages ?? 1);
          setItems(nextItems);
          setTotal(nextTotal);
          setTotalPages(nextTotalPages);
          if (data.sourceCounts) setSourceCounts(data.sourceCounts);
          if (Array.isArray(data.users)) setUserOptions(data.users);
          setCachedList(cacheKey, {
            items: nextItems,
            total: nextTotal,
            totalPages: nextTotalPages,
            sourceCounts: data.sourceCounts,
            users: Array.isArray(data.users) ? data.users : undefined,
          });
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (!cached) {
            setError(err instanceof Error ? err.message : "Failed to load dismissed records");
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setHasLoaded(true);
            setLoading(false);
          }
        });
    },
    [sourceFilter, page, debouncedQ, isAdmin, selectedUserId]
  );

  useEffect(() => {
    loadDismissed();
    return () => abortRef.current?.abort();
  }, [loadDismissed]);

  async function handleAction(item: DismissedItem, action: "mark_new_rfp" | "soft_delete") {
    setBusyId(item.id);
    try {
      const res = await fetch("/api/dismissed-records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, action }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: unknown };
        throw new Error(typeof j.error === "string" ? j.error : `HTTP ${res.status}`);
      }
      const payload = (await res.json().catch(() => null)) as {
        assignmentInfo?: {
          assignments?: Array<{ assigneeName: string; tabName: string; status: string }>;
          skippedReasons?: string[];
          sheetWritten?: number;
          sheetSkippedReason?: string;
          sheetError?: string;
        };
      } | null;

      if (action === "mark_new_rfp") {
        const info = payload?.assignmentInfo;
        const assigned = info?.assignments?.[0];
        if (assigned && (info?.sheetWritten ?? 0) > 0) {
          toast.success(
            `Restored to New RFPs — assigned to ${assigned.assigneeName}, written to sheet, and AI trained.`
          );
        } else if (assigned && assigned.status === "written") {
          toast.success(
            `Restored to New RFPs — already written to ${assigned.assigneeName}'s sheet, and AI trained.`
          );
        } else if (assigned && (info?.sheetError || info?.sheetSkippedReason)) {
          toast.info(
            `Restored to New RFPs — assigned to ${assigned.assigneeName}, sheet write pending (${info.sheetError || info.sheetSkippedReason}).`
          );
        } else if (assigned) {
          toast.success(
            `Restored to New RFPs — assigned to ${assigned.assigneeName} and AI trained.`
          );
        } else if (info?.skippedReasons?.length) {
          toast.info(
            `Restored to New RFPs — sheet write skipped (${info.skippedReasons.join(", ")}).`
          );
        } else {
          toast.success("Restored to New RFPs and saved for AI learning.");
        }
      } else {
        toast.info("Confirmed Not New RFP — soft-deleted from Dismissed Records.");
      }

      invalidateCachedList("dismissed:");
      invalidateCachedList("filtered");
      invalidateCachedList("changes:");
      invalidateCachedList("stats:");
      loadDismissed({ silent: true, force: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Action failed";
      toast.error(msg);
      throw err;
    } finally {
      setBusyId(null);
    }
  }

  function handleOpenDrawer(item: DismissedItem) {
    setDrawerItem(item);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        icon={ArchiveRestore}
        title="Dismissed Records"
        badge={total}
        subtitle="Review entries you marked as Not New RFP. Restore mistakes to New RFPs or confirm Not New RFP to soft-delete (items auto-delete after 7 days)."
        actions={
          <button
            type="button"
            onClick={() => loadDismissed({ force: true })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        }
      />

      {/* Filter bar (shared segmented pill tabs + right-aligned SearchInput) */}
      {!hasLoaded && loading ? (
        <FilterBarSkeleton pillTabs />
      ) : (
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100/90 p-1 gap-0.5">
            {[
              { key: "all", label: `All (${sourceCounts.all})` },
              { key: "new_rfps", label: `From New RFPs (${sourceCounts.new_rfps})` },
              { key: "manual_review", label: `From Manual Review (${sourceCounts.manual_review})` },
              {
                key: "filtered_records",
                label: `From Filtered-Out (${sourceCounts.filtered_records})`,
              },
            ].map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setSourceFilter(opt.key);
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-all ${sourceFilter === opt.key
                  ? "bg-white text-slate-900 shadow-xs font-semibold"
                  : "text-slate-600 hover:text-slate-900"
                  }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
            <SearchInput
              value={q}
              onChange={setQ}
              onSubmit={() => {
                flushSearch();
                setPage(1);
              }}
              onClear={() => {
                resetSearch();
                setPage(1);
              }}
              isPending={searchPending}
              placeholder="Search school, RFP title, ID, or diff..."
              ariaLabel="Search dismissed records"
              className="flex-1 min-w-[230px] max-w-md"
              inputClassName="rounded-xl"
            />

            {isAdmin && userOptions.length > 0 && (
              <select
                value={selectedUserId}
                onChange={(e) => {
                  setSelectedUserId(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by user"
                className="h-9 px-2.5 border border-slate-200 rounded-xl text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                <option value="">All Team Members</option>
                {userOptions.map((u) => (
                  <option key={u.userId} value={String(u.userId)}>
                    {u.email}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 bg-red-50 text-red-700 border border-red-200 rounded-xl text-xs">
          {error}
        </div>
      )}

      {/* List */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        {loading ? (
          <FilteredCardsSkeleton rows={6} />
        ) : (
          <div className="divide-y divide-slate-200">
            {items.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-2">
                <Trash2 className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="text-sm font-medium text-slate-700">No active dismissed records</div>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Entries you mark as Not New RFP from New RFPs, Manual Review, or Filtered-Out Records
                  appear here for 7 days before being automatically soft-deleted.
                </p>
              </div>
            ) : (
              items.map((item) => {
                const originBadge =
                  SOURCE_SECTION_BADGES[item.sourceSection] ?? SOURCE_SECTION_BADGES.new_rfps;
                const isBusy = busyId === item.id;

                return (
                  <div
                    key={item.id}
                    onClick={() => handleOpenDrawer(item)}
                    className="p-4 hover:bg-sky-50/40 cursor-pointer border-l-4 border-l-transparent hover:border-l-sky-500 transition-colors space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {item.schoolName}
                          </span>

                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${originBadge.cls}`}
                          >
                            {originBadge.label}
                          </span>

                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200">
                            <Clock className="w-3 h-3" />
                            Auto-deletes in {item.daysRemaining}d
                          </span>

                          {isAdmin && item.dismissedByEmail && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-50 text-indigo-800 border border-indigo-200">
                              By {item.dismissedByEmail}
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

                        {item.diffLines && (
                          <pre className="text-[11px] font-mono text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5 whitespace-pre-wrap break-words max-h-24 overflow-hidden">
                            {item.diffLines}
                          </pre>
                        )}

                        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                          <span>Dismissed: {formatIstDate(item.dismissedAt)}</span>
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
                          <span className="inline-flex items-center gap-1 text-sky-700 font-medium">
                            <PanelRightOpen className="w-3.5 h-3.5" />
                            Click to inspect details
                          </span>
                        </div>
                      </div>

                      <div
                        className="flex flex-wrap items-center gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAction(item, "mark_new_rfp")}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          New RFP
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAction(item, "soft_delete")}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shadow-xs"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Not New RFP
                        </button>
                      </div>
                    </div>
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
          onPageChange={setPage}
          itemLabel="dismissed records"
          loading={loading}
        />
      </div>

      {drawerItem && (
        <ChangeDetailDrawer
          changeId={drawerItem.id}
          detailUrl={`/api/dismissed-records?detailId=${drawerItem.id}`}
          showRawIso={false}
          hideStatusTabs
          onDecisionOverride={async (nextType) => {
            await handleAction(
              drawerItem,
              nextType === "new_rfp" ? "mark_new_rfp" : "soft_delete"
            );
          }}
          onClose={() => {
            setDrawerItem(null);
          }}
          onUpdated={() => loadDismissed({ silent: true })}
        />
      )}
    </div>
  );
}
