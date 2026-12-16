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
} from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { SOURCE_DISPLAY_BADGES } from "@/lib/pipeline/updateLabels";
import { ChangeDetail, ChangeDetailDrawer } from "./ChangeDetailDrawer";
import { DiffPreviewBox, type DiffPreviewSummary } from "./DiffPreviewBox";
import { LoadingSpinner } from "./LoadingSpinner";
import { Pagination } from "./Pagination";
import { useToast } from "./Toaster";
import { DuplicatesTab } from "./admin/DuplicatesTab";
import { HiddenTab } from "./admin/HiddenTab";
import {
  type DuplicatePairRow,
  type DuplicatePairSide,
  type HiddenItemRow,
  readApiJson,
} from "./admin/types";

interface FilteredReportItem {
  uid: string;
  refKind: "check_ledger" | "rfp_change" | "webhook_attempt";
  refId: number;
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
  | "not_relevant"
  | "filtered_noise"
  | "no_content_change"
  | "unreadable_content"
  | "baseline"
  | "past_due"
  | "non_new_rfp"
  | "rejected_webhook";
  reason: string;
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
}

const CATEGORY_BADGES: Record<
  FilteredReportItem["category"],
  { label: string; cls: string }
> = {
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
  { key: "2h", label: "Last 2 Hours" },
  { key: "24h", label: "Last 24 Hours" },
  { key: "7d", label: "Last 7 Days" },
  { key: "30d", label: "Last 30 Days" },
  { key: "all", label: "All Time" },
];

export function FilteredReportsClient() {
  const [items, setItems] = useState<FilteredReportItem[]>([]);
  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [windowKey, setWindowKey] = useState("24h");
  const [category, setCategory] = useState("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [showRawIso, setShowRawIso] = useState(false);

  const [drawerItem, setDrawerItem] = useState<FilteredReportItem | null>(null);
  const [drawerHiddenItem, setDrawerHiddenItem] = useState<HiddenItemRow | null>(null);
  const [drawerDuplicateReason, setDrawerDuplicateReason] = useState("");
  const [drawerChangeId, setDrawerChangeId] = useState<number | null>(null);
  const [drawerInitialDetail, setDrawerInitialDetail] = useState<ChangeDetail | null>(null);
  const [drawerOpening, setDrawerOpening] = useState(false);

  const [activeSection, setActiveSection] = useState<"reports" | "duplicates" | "hidden">("reports");
  const [duplicates, setDuplicates] = useState<DuplicatePairRow[]>([]);
  const [duplicatesLoaded, setDuplicatesLoaded] = useState(false);
  const [duplicatesLoading, setDuplicatesLoading] = useState(false);
  const [duplicatesError, setDuplicatesError] = useState("");
  const [duplicatesPage, setDuplicatesPage] = useState(1);
  const [duplicatesTotal, setDuplicatesTotal] = useState(0);
  const [duplicatesTotalPages, setDuplicatesTotalPages] = useState(1);
  const [hiddenItems, setHiddenItems] = useState<HiddenItemRow[]>([]);
  const [hiddenLoaded, setHiddenLoaded] = useState(false);
  const [hiddenLoading, setHiddenLoading] = useState(false);
  const [hiddenError, setHiddenError] = useState("");
  const [hiddenTotal, setHiddenTotal] = useState(0);
  const [hiddenPage, setHiddenPage] = useState(1);
  const [hiddenTotalPages, setHiddenTotalPages] = useState(1);
  const [hiddenReason, setHiddenReason] = useState("");
  const [hiddenSchool, setHiddenSchool] = useState("");
  const [hiddenSample, setHiddenSample] = useState(false);
  const [hiddenBusyKey, setHiddenBusyKey] = useState<string | null>(null);
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});
  const [undoableDismissCount, setUndoableDismissCount] = useState(0);
  const [selectedReportChangeIds, setSelectedReportChangeIds] = useState<number[]>([]);
  const [bulkRestoreBusy, setBulkRestoreBusy] = useState(false);

  const toast = useToast();

  const isActionBusy = useCallback(
    (key: string) => Boolean(busyActions[key]),
    [busyActions]
  );

  const setMessage = useCallback(
    (msg: string, forceError = false) => {
      if (!msg) return;
      const looksLikeError =
        forceError || /^(error|failed|unable|missing|invalid|forbidden|unauthorized|http\s*[45])/i.test(msg.trim());
      if (looksLikeError) {
        toast.error(msg);
      } else {
        toast.success(msg);
      }
    },
    [toast]
  );

  const runAction = useCallback(
    async (key: string, fn: () => Promise<void>) => {
      setBusyActions((prev) => ({ ...prev, [key]: true }));
      try {
        await fn();
      } catch (err) {
        setMessage(err instanceof Error ? err.message : "Action failed.", true);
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

    const loadDuplicates = useCallback(async (opts?: { silent?: boolean; page?: number }) => {
      const targetPage = opts?.page ?? duplicatesPage;
      if (!opts?.silent) setDuplicatesLoading(true);
      setDuplicatesError("");
      try {
        const res = await fetch(`/api/admin/duplicates?page=${targetPage}&limit=25`, {
          cache: "no-store",
        });
        const data = await readApiJson(res);
        if (!res.ok) {
          const msg = String(data.error ?? `Failed to load possible duplicates (HTTP ${res.status})`);
          setDuplicatesError(msg);
          toast.error(msg);
          return;
        }
        setDuplicates((data.items as DuplicatePairRow[]) ?? []);
        setDuplicatesTotal(Number(data.total ?? 0));
        setDuplicatesPage(Number(data.page ?? targetPage));
        setDuplicatesTotalPages(Number(data.totalPages ?? 1));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to load possible duplicates";
        setDuplicatesError(msg);
        toast.error(msg);
      } finally {
        setDuplicatesLoaded(true);
        if (!opts?.silent) setDuplicatesLoading(false);
      }
  }, [toast, duplicatesPage]);

  const loadHiddenItems = useCallback(
    async (opts?: {
      silent?: boolean;
      page?: number;
      reason?: string;
      school?: string;
      sample?: boolean;
    }) => {
      const targetPage = opts?.page ?? hiddenPage;
      const targetReason = opts?.reason ?? hiddenReason;
      const targetSchool = opts?.school ?? hiddenSchool;
      const targetSample = opts?.sample ?? hiddenSample;
      if (!opts?.silent) setHiddenLoading(true);
      setHiddenError("");
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          limit: "25",
        });
        if (targetReason) params.set("reason", targetReason);
        if (targetSchool) params.set("school", targetSchool);
        if (targetSample) params.set("sample", "20");

        const res = await fetch(`/api/admin/hidden?${params.toString()}`, { cache: "no-store" });
        const data = await readApiJson(res);
        if (!res.ok) {
          const msg = String(data.error ?? `Failed to load hidden items (HTTP ${res.status})`);
          setHiddenError(msg);
          toast.error(msg);
          return;
        }
        setHiddenItems((data.items as HiddenItemRow[]) ?? []);
        setHiddenTotal(Number(data.total ?? 0));
        setHiddenPage(Number(data.page ?? targetPage));
        setHiddenTotalPages(Number(data.totalPages ?? 1));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to load hidden items";
        setHiddenError(msg);
        toast.error(msg);
      } finally {
        setHiddenLoaded(true);
        if (!opts?.silent) setHiddenLoading(false);
      }
    },
    [toast, hiddenPage, hiddenReason, hiddenSchool, hiddenSample]
  );

  useEffect(() => {
    if (activeSection === "duplicates" && !duplicatesLoaded && !duplicatesLoading) {
      void loadDuplicates();
    } else if (activeSection === "hidden" && !hiddenLoaded && !hiddenLoading) {
      void loadHiddenItems();
    }
  }, [activeSection, duplicatesLoaded, duplicatesLoading, hiddenLoaded, hiddenLoading, loadDuplicates, loadHiddenItems]);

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
          setError(err instanceof Error ? err.message : "Failed to load filtered reports");
        })
        .finally(() => {
          if (!controller.signal.aborted && !opts?.silent) setLoading(false);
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
    setDrawerHiddenItem(null);
    setDrawerDuplicateReason("");
    if (item.refKind === "rfp_change") {
      setDrawerItem(item);
      setDrawerInitialDetail(null);
      setDrawerChangeId(item.refId);
      return;
    }

    // check_ledger item -> load full webhook diff & unchanged page context for ChangeDetailDrawer
    setDrawerOpening(true);
    try {
      const res = await fetch(
        `/api/filtered-reports?refKind=check_ledger&id=${item.refId}`,
        { cache: "no-store" }
      );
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

  async function handleOpenHiddenDrawer(item: HiddenItemRow) {
    setDrawerItem(null);
    setDrawerDuplicateReason("");
    setDrawerHiddenItem(item);
    if (item.refKind === "rfp_change") {
      setDrawerInitialDetail(null);
      setDrawerChangeId(item.id);
      return;
    }

    setDrawerOpening(true);
    try {
      const res = await fetch(
        `/api/admin/hidden?refKind=processing_log&id=${item.id}`,
        { cache: "no-store" }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { detail: ChangeDetail };
      setDrawerInitialDetail(json.detail);
      setDrawerChangeId(item.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load hidden item details");
    } finally {
      setDrawerOpening(false);
    }
  }

  function handleOpenDuplicateDrawer(side: DuplicatePairSide, filterReason: string) {
    if (!side.latestChangeId) return;
    setDrawerItem(null);
    setDrawerHiddenItem(null);
    setDrawerInitialDetail(null);
    setDrawerDuplicateReason(filterReason);
    setDrawerChangeId(side.latestChangeId);
  }

  async function handleHiddenDecision(
    item: HiddenItemRow,
    action: "mark_new_rfp" | "mark_not_new_rfp"
  ) {
    const key = `${item.refKind}:${item.id}`;
    setHiddenBusyKey(key);
    try {
      const res = await fetch("/api/admin/hidden", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          refKind: item.refKind,
          id: item.id,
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
            `Moved to Changes as New RFP — assigned to ${assigned.assigneeName}, written to sheet, and AI trained.`
          );
        } else if (assigned) {
          toast.success(
            `Moved to Changes as New RFP — assigned to ${assigned.assigneeName} and AI trained.`
          );
        } else {
          toast.success("Moved to Changes as New RFP and saved for AI learning.");
        }
      } else {
        toast.info("Confirmed Not New RFP — AI updated to remember similar diffs.");
      }

      void loadHiddenItems({ silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save decision";
      toast.error(msg);
      throw err;
    } finally {
      setHiddenBusyKey(null);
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
        restoredAssignments?: number;
      };
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : `Bulk restore failed (HTTP ${res.status})`
        );
      }
      const count = Number(data.updatedCount ?? 0);
      setSelectedReportChangeIds([]);
      if (action === "promote_new_rfp") {
        toast.success(`Promoted ${count} item(s) to Confirmed New RFP.`);
      } else {
        toast.success(`Restored ${count} item(s) back to their previous state.`);
      }
      loadReports({ silent: true });
      if (hiddenLoaded) {
        void loadHiddenItems({ silent: true });
      }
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
    if (item.refKind === "webhook_attempt") return;
    setBusyUid(item.uid);
    try {
      const res = await fetch("/api/filtered-reports", {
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
            `Moved to Changes as New RFP — assigned to ${assigned.assigneeName}, written to sheet, and AI trained.`
          );
        } else if (assigned) {
          toast.success(
            `Moved to Changes as New RFP — assigned to ${assigned.assigneeName} and AI trained.`
          );
        } else {
          toast.success("Moved to Changes as New RFP and saved for AI learning.");
        }
      } else {
        toast.info("Confirmed Not New RFP — AI updated to remember similar diffs.");
      }

      loadReports();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save decision";
      toast.error(msg);
      throw err;
    } finally {
      setBusyUid(null);
    }
  }

  const isTabLoading =
    (activeSection === "reports" && loading) ||
    (activeSection === "duplicates" && duplicatesLoading) ||
    (activeSection === "hidden" && hiddenLoading) ||
    drawerOpening;
  const loadingLabel = drawerOpening
    ? "Loading RFP diff details..."
    : activeSection === "duplicates"
      ? "Loading possible duplicates..."
      : activeSection === "hidden"
        ? "Loading hidden items..."
        : "Loading filtered reports...";

  return (
    <div className="space-y-5">
      {isTabLoading && <LoadingSpinner fullScreen label={loadingLabel} />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
            <FilterX className="w-6 h-6 text-slate-600" />
            Filtered &amp; Webhook Reports
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Inspect filtered checks, possible duplicate RFP pairs, and hidden items in one place.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
            {(
              [
                { id: "reports", label: "Filtered Checks" },
                { id: "duplicates", label: "Possible Duplicates" },
                { id: "hidden", label: "Hidden Items" },
              ] as const
            ).map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => setActiveSection(sec.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-all ${activeSection === sec.id
                  ? "bg-white text-slate-900 shadow-xs font-semibold"
                  : "text-slate-600 hover:text-slate-900"
                  }`}
              >
                {sec.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              if (activeSection === "duplicates") {
                void loadDuplicates();
                toast.info("Refreshing possible duplicates...");
              } else if (activeSection === "hidden") {
                void loadHiddenItems();
                toast.info("Refreshing hidden items...");
              } else {
                loadReports();
                toast.info("Refreshing filtered reports...");
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg shadow-xs hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowRawIso((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg shadow-xs hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5" />
            {showRawIso ? "UTC (ISO)" : "IST"}
          </button>
        </div>
      </div>

      {undoableDismissCount > 0 && (
        <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <RotateCcw className="w-4 h-4 text-sky-700 shrink-0" />
            <span>
              <strong>{undoableDismissCount} recently dismissed item(s)</strong> have saved undo
              snapshots and can be restored back to Changes in one click.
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

      {activeSection === "duplicates" && (
        <div className="space-y-3">
          {duplicatesError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {duplicatesError}
              </span>
              <button
                type="button"
                onClick={() => void loadDuplicates()}
                className="px-2.5 py-1 rounded bg-white border border-red-200 font-semibold hover:bg-red-100 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}
          <DuplicatesTab
            duplicates={duplicates}
            page={duplicatesPage}
            totalPages={duplicatesTotalPages}
            total={duplicatesTotal}
            onPageChange={(nextPage) => {
              setDuplicatesPage(nextPage);
              void loadDuplicates({ page: nextPage });
            }}
            showRawIso={showRawIso}
            isActionBusy={isActionBusy}
            runAction={runAction}
            setMessage={setMessage}
            onInspectDuplicate={handleOpenDuplicateDrawer}
            reload={() => {
              void loadDuplicates({ silent: true });
            }}
          />
        </div>
      )}

      {activeSection === "hidden" && (
        <div className="space-y-3">
          {hiddenError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {hiddenError}
              </span>
              <button
                type="button"
                onClick={() => void loadHiddenItems()}
                className="px-2.5 py-1 rounded bg-white border border-red-200 font-semibold hover:bg-red-100 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}
          <HiddenTab
            hiddenItems={hiddenItems}
            setHiddenItems={setHiddenItems}
            total={hiddenTotal}
            page={hiddenPage}
            totalPages={hiddenTotalPages}
            reasonFilter={hiddenReason}
            schoolFilter={hiddenSchool}
            sampleMode={hiddenSample}
            onFilterChange={(next) => {
              setHiddenReason(next.reason);
              setHiddenSchool(next.school);
              setHiddenSample(next.sample);
              setHiddenPage(1);
              void loadHiddenItems({
                page: 1,
                reason: next.reason,
                school: next.school,
                sample: next.sample,
              });
            }}
            onPageChange={(nextPage) => {
              setHiddenPage(nextPage);
              void loadHiddenItems({ page: nextPage });
            }}
            showRawIso={showRawIso}
            isActionBusy={isActionBusy}
            runAction={runAction}
            setMessage={setMessage}
            busyKey={hiddenBusyKey}
            onInspectItem={(item) => void handleOpenHiddenDrawer(item)}
            onDecision={handleHiddenDecision}
            onBulkRestore={(ids, action) => handleBulkChangeRestore(ids, action)}
            bulkBusy={bulkRestoreBusy}
            reload={() => {
              void loadHiddenItems({ silent: true });
            }}
          />
        </div>
      )}

      {activeSection === "reports" && (
        <>

          {summary && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <StatBox label="Accepted Webhooks" value={summary.acceptedWebhooks} tone="emerald" />
              <StatBox
                label="Rejected Webhooks"
                value={summary.rejectedWebhooks}
                tone={summary.rejectedWebhooks > 0 ? "red" : "default"}
              />
              <StatBox label="Saved RFP Checks" value={summary.savedChecks} tone="sky" />
              <StatBox label="Filtered Out (Noise/NR)" value={summary.filteredOutCount} />
              <StatBox label="Past Due Hidden" value={summary.pastDueHiddenCount} tone="amber" />
              <StatBox label="Other Changes Hidden" value={summary.nonNewRfpCount} />
            </div>
          )}

          {summary && summary.rejectedWebhooks > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <strong>
                  {summary.rejectedWebhooks} webhook request{summary.rejectedWebhooks === 1 ? "" : "s"} rejected
                </strong>{" "}
                in this time window (e.g. signature mismatch / HTTP 401). Filter by &quot;Webhook Rejected&quot; below to inspect timestamps and rejection reasons.
              </div>
            </div>
          )}

          {/* Filter bar */}
          <div className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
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

                {/* <select
                    value={category}
                    onChange={(e) => {
                      setPage(1);
                      setCategory(e.target.value);
                    }}
                    className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                  >
                    <option value="all">All Reasons ({total})</option>
                    <option value="filtered_out">All Filtered Checks</option>
                    <option value="not_relevant">Not Relevant</option>
                    <option value="filtered_noise">Filtered Noise</option>
                    <option value="no_content_change">No Content Change</option>
                    <option value="unreadable_content">Unreadable Content</option>
                    <option value="past_due">Past Due (Hidden)</option>
                    <option value="non_new_rfp">Other Changes (Hidden)</option>
                    <option value="rejected_webhook">Webhook Rejected (401/400)</option>
                    <option value="baseline">Baseline</option>
                  </select> */}
              </div>
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 text-red-700 border border-red-200 rounded-xl text-xs">
              {error}
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
            {(() => {
              const selectableIds = items
                .filter((i) => i.refKind === "rfp_change")
                .map((i) => i.refId);
              const activeSelectedIds = selectedReportChangeIds.filter((id) =>
                selectableIds.includes(id)
              );
              const allSelected =
                selectableIds.length > 0 &&
                selectableIds.every((id) => activeSelectedIds.includes(id));

              if (selectableIds.length === 0) return null;
              return (
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={(e) =>
                        setSelectedReportChangeIds(e.target.checked ? selectableIds : [])
                      }
                    />
                    Select all change items on page ({selectableIds.length})
                  </label>
                  {activeSelectedIds.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {activeSelectedIds.length} selected
                      </span>
                      <button
                        type="button"
                        disabled={bulkRestoreBusy}
                        onClick={() => void handleBulkChangeRestore(activeSelectedIds, "restore")}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white font-semibold cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {bulkRestoreBusy ? "Restoring..." : "Restore Previous State"}
                      </button>
                      <button
                        type="button"
                        disabled={bulkRestoreBusy}
                        onClick={() =>
                          void handleBulkChangeRestore(activeSelectedIds, "promote_new_rfp")
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Mark Selected as New RFP
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedReportChangeIds([])}
                        className="px-2 py-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="divide-y divide-slate-200">
              {items.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  {loading
                    ? "Loading filtered items..."
                    : "No filtered checks or hidden reports found in this time window."}
                </div>
              ) : (
                items.map((item) => {
                  const badge = CATEGORY_BADGES[item.category];
                  const sourceBadge = SOURCE_DISPLAY_BADGES[item.sourceKey] ?? {
                    label: "PageCrawl",
                    cls: "bg-slate-100 text-slate-700",
                  };
                  const isActionable = item.refKind !== "webhook_attempt" && item.canRestore;
                  const isInspectable = item.refKind !== "webhook_attempt";

                  return (
                    <div
                      key={item.uid}
                      onClick={() => isInspectable && handleOpenDrawer(item)}
                      className={`p-4 transition-colors space-y-2.5 ${isInspectable
                        ? "hover:bg-sky-50/40 cursor-pointer border-l-4 border-l-transparent hover:border-l-sky-500"
                        : "hover:bg-slate-50/70"
                        }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {item.refKind === "rfp_change" && (
                              <input
                                type="checkbox"
                                checked={selectedReportChangeIds.includes(item.refId)}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  setSelectedReportChangeIds((prev) =>
                                    e.target.checked
                                      ? Array.from(new Set([...prev, item.refId]))
                                      : prev.filter((id) => id !== item.refId)
                                  );
                                }}
                                aria-label={`Select report ${item.uid}`}
                              />
                            )}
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
                            {isActionable && !item.userTrainedNotRelevant && (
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

                        {isActionable && (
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

            <Pagination page={page} totalPages={totalPages} total={total} onPageChange={setPage} />
          </div>
        </>
      )}

      <ChangeDetailDrawer
        changeId={drawerChangeId}
        initialDetail={drawerInitialDetail}
        showRawIso={showRawIso}
        showOtherChanges={true}
        filterReason={
          drawerDuplicateReason || drawerItem?.reason || drawerHiddenItem?.reason
        }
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
            : drawerHiddenItem?.refKind === "processing_log"
              ? async (nextStatus) => {
                const res = await fetch("/api/admin/hidden", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "set_status",
                    refKind: "processing_log",
                    id: drawerHiddenItem.id,
                    reviewStatus: nextStatus,
                  }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                setHiddenItems((prev) =>
                  prev.map((x) =>
                    x.refKind === "processing_log" && x.id === drawerHiddenItem.id
                      ? { ...x, reviewStatus: nextStatus }
                      : x
                  )
                );
                setDrawerHiddenItem((prev) =>
                  prev ? { ...prev, reviewStatus: nextStatus } : prev
                );
              }
              : undefined
        }
        onDecisionOverride={
          drawerItem && drawerItem.refKind !== "webhook_attempt"
            ? async (nextType) => {
              await handleDecision(
                drawerItem,
                nextType === "new_rfp" ? "mark_new_rfp" : "mark_not_new_rfp"
              );
            }
            : drawerHiddenItem
              ? async (nextType) => {
                await handleHiddenDecision(
                  drawerHiddenItem,
                  nextType === "new_rfp" ? "mark_new_rfp" : "mark_not_new_rfp"
                );
              }
              : undefined
        }
        onClose={() => {
          setDrawerChangeId(null);
          setDrawerInitialDetail(null);
          setDrawerItem(null);
          setDrawerHiddenItem(null);
          setDrawerDuplicateReason("");
        }}
        onUpdated={() => {
          if (activeSection === "duplicates") {
            void loadDuplicates({ silent: true });
          } else if (activeSection === "hidden") {
            void loadHiddenItems({ silent: true });
          } else {
            loadReports({ silent: true });
          }
        }}
      />
    </div>
  );
}

function StatBox({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number;
  tone?: "default" | "emerald" | "red" | "sky" | "amber";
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
            : "";

  return (
    <div className={`p-3 rounded-xl bg-white border border-slate-200/90 shadow-2xs ${cls}`}>
      <div className="text-[11px] font-medium text-slate-500">{label}</div>
      <div className="text-xl font-bold text-slate-900 mt-0.5">{value}</div>
    </div>
  );
}
