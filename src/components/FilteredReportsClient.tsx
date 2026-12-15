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
import { type DuplicatePairRow, type HiddenItemRow, readApiJson } from "./admin/types";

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
  const [drawerChangeId, setDrawerChangeId] = useState<number | null>(null);
  const [drawerInitialDetail, setDrawerInitialDetail] = useState<ChangeDetail | null>(null);
  const [drawerOpening, setDrawerOpening] = useState(false);

  const [activeSection, setActiveSection] = useState<"reports" | "duplicates" | "hidden">("reports");
  const [duplicates, setDuplicates] = useState<DuplicatePairRow[]>([]);
  const [duplicatesLoaded, setDuplicatesLoaded] = useState(false);
  const [duplicatesLoading, setDuplicatesLoading] = useState(false);
  const [hiddenItems, setHiddenItems] = useState<HiddenItemRow[]>([]);
  const [hiddenLoaded, setHiddenLoaded] = useState(false);
  const [hiddenLoading, setHiddenLoading] = useState(false);
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});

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

  const loadDuplicates = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setDuplicatesLoading(true);
    try {
      const res = await fetch("/api/admin/duplicates", { cache: "no-store" });
      const data = await readApiJson(res);
      if (!res.ok) {
        toast.error(String(data.error ?? "Failed to load possible duplicates"));
        return;
      }
      setDuplicates((data.items as DuplicatePairRow[]) ?? []);
      setDuplicatesLoaded(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load possible duplicates");
    } finally {
      if (!opts?.silent) setDuplicatesLoading(false);
    }
  }, [toast]);

  const loadHiddenItems = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setHiddenLoading(true);
    try {
      const res = await fetch("/api/admin/hidden", { cache: "no-store" });
      const data = await readApiJson(res);
      if (!res.ok) {
        toast.error(String(data.error ?? "Failed to load hidden items"));
        return;
      }
      setHiddenItems((data.items as HiddenItemRow[]) ?? []);
      setHiddenLoaded(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load hidden items");
    } finally {
      if (!opts?.silent) setHiddenLoading(false);
    }
  }, [toast]);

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

  return (
    <div className="space-y-5">
      {((activeSection === "reports" && loading) || drawerOpening) && (
        <LoadingSpinner
          fullScreen
          label={drawerOpening ? "Loading RFP diff details..." : "Loading filtered reports..."}
        />
      )}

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
          {activeSection === "reports" && (
            <button
              type="button"
              onClick={() => setShowRawIso((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg shadow-xs hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5" />
              {showRawIso ? "UTC (ISO)" : "IST"}
            </button>
          )}
        </div>
      </div>

      {activeSection === "duplicates" && (
        duplicatesLoading && !duplicatesLoaded ? (
          <div className="p-8 rounded-2xl bg-white border border-slate-200/90 text-center text-sm text-slate-500">
            Loading possible duplicate pairs...
          </div>
        ) : (
          <DuplicatesTab
            duplicates={duplicates}
            isActionBusy={isActionBusy}
            runAction={runAction}
            setMessage={setMessage}
            reload={() => {
              void loadDuplicates({ silent: true });
            }}
          />
        )
      )}

      {activeSection === "hidden" && (
        hiddenLoading && !hiddenLoaded ? (
          <div className="p-8 rounded-2xl bg-white border border-slate-200/90 text-center text-sm text-slate-500">
            Loading hidden items...
          </div>
        ) : (
          <HiddenTab
            hiddenItems={hiddenItems}
            setHiddenItems={setHiddenItems}
            isActionBusy={isActionBusy}
            runAction={runAction}
            setMessage={setMessage}
            onInspectChange={(changeId) => {
              setDrawerItem(null);
              setDrawerInitialDetail(null);
              setDrawerChangeId(changeId);
            }}
            reload={() => {
              void loadHiddenItems({ silent: true });
            }}
          />
        )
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
        hideStatusTabs={drawerItem?.refKind === "check_ledger"}
        onDecisionOverride={
          drawerItem && drawerItem.refKind !== "webhook_attempt"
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
        onUpdated={() => {
          loadReports();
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
