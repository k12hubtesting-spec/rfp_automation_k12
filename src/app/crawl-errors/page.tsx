"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, AlertTriangle, RefreshCw, Clock } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { FilterBarSkeleton, TableRowsSkeleton } from "@/components/Skeletons";
import { Pagination } from "@/components/Pagination";
import { formatIstDate } from "@/lib/formatDate";
import { useDebouncedSearch } from "@/lib/useDebouncedSearch";
import { getCachedList, setCachedList } from "@/lib/clientListCache";

interface ErrorRow {
  id: number;
  schoolName: string;
  schoolUrl: string;
  pagecrawlLink: string;
  status: string;
  errorMessage: string;
  firstSeen: string;
  lastSeen: string;
}

interface StatusCount {
  status: string;
  count: number;
}

function formatStatusLabel(status: string): string {
  return status.replace(/_/g, " ");
}

const ERROR_STATUS_STYLES: Record<string, string> = {
  unreadable: "bg-rose-50 text-rose-700 border-rose-200",
  stale: "bg-amber-50 text-amber-800 border-amber-200",
  no_data: "bg-slate-100 text-slate-700 border-slate-200",
};

export default function CrawlErrorsPage() {
  const [items, setItems] = useState<ErrorRow[]>([]);
  const [statusCounts, setStatusCounts] = useState<StatusCount[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [showRawIso, setShowRawIso] = useState(false);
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
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const loadErrors = useCallback((opts?: { force?: boolean }) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError("");
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (statusFilter) params.set("status", statusFilter);
    if (debouncedQ) params.set("q", debouncedQ);

    const cacheKey = `errors:${params.toString()}`;
    const cached = !opts?.force
      ? getCachedList<{ items: ErrorRow[]; statusCounts: StatusCount[]; total: number; totalPages: number }>(cacheKey)
      : null;
    if (cached) {
      setItems(cached.data.items);
      setStatusCounts(cached.data.statusCounts);
      setTotal(cached.data.total);
      setTotalPages(cached.data.totalPages);
      setHasLoaded(true);
      setLoading(false);
    } else {
      setLoading(true);
    }

    fetch(`/api/errors?${params.toString()}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        const nextItems = (d.items ?? []) as ErrorRow[];
        const nextStatusCounts = (d.statusCounts ?? []) as StatusCount[];
        const nextTotal = d.total ?? 0;
        const nextTotalPages = d.totalPages ?? 1;
        setItems(nextItems);
        setStatusCounts(nextStatusCounts);
        setTotal(nextTotal);
        setTotalPages(nextTotalPages);
        setCachedList(cacheKey, {
          items: nextItems,
          statusCounts: nextStatusCounts,
          total: nextTotal,
          totalPages: nextTotalPages,
        });
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!cached) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setHasLoaded(true);
          setLoading(false);
        }
      });
  }, [page, statusFilter, debouncedQ]);

  useEffect(() => {
    loadErrors();
    return () => abortRef.current?.abort();
  }, [loadErrors]);

  return (
    <AppShell>
      <div className="space-y-5">
        <PageHeader
          icon={AlertTriangle}
          title="Crawl Errors"
          badge={total}
          subtitle="School & agency websites with crawl errors, unreadable pages, or stale content."
          actions={
            <>
              <button
                type="button"
                onClick={() => loadErrors({ force: true })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-sky-600" : ""}`} />
                Refresh
              </button>
              {/* <button
                type="button"
                onClick={() => setShowRawIso((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5" />
                {showRawIso ? "UTC (ISO)" : "IST"}
              </button> */}
            </>
          }
        />

        {!hasLoaded && loading ? (
          <FilterBarSkeleton pillTabs />
        ) : (
          <div className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100/90 p-1 gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setPage(1);
                  setStatusFilter("");
                }}
                className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-all ${statusFilter === ""
                    ? "bg-white text-slate-900 shadow-xs font-semibold"
                    : "text-slate-600 hover:text-slate-900"
                  }`}
              >
                All States
              </button>
              {statusCounts.map((s) => (
                <button
                  key={s.status}
                  type="button"
                  onClick={() => {
                    setPage(1);
                    setStatusFilter(s.status);
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-medium capitalize cursor-pointer transition-all ${statusFilter === s.status
                      ? "bg-white text-slate-900 shadow-xs font-semibold"
                      : "text-slate-600 hover:text-slate-900"
                    }`}
                >
                  {formatStatusLabel(s.status)} ({s.count})
                </button>
              ))}
            </div>

            <SearchInput
              value={q}
              onChange={setQ}
              onClear={resetSearch}
              onSubmit={flushSearch}
              isPending={searchPending}
              placeholder="Search school, URL, or error message..."
              className="flex-1 min-w-[230px] max-w-md"
              inputClassName="rounded-xl"
            />
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          {error && (
            <div className="p-4 text-xs font-medium text-red-700 bg-red-50 border-b border-red-200">
              {error}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">School / Agency Site</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Error Reason</th>
                  <th className="px-4 py-3">First Seen</th>
                  <th className="px-4 py-3">Last Seen</th>
                  <th className="px-4 py-3 text-right">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading ? (
                  <TableRowsSkeleton cols={6} rows={8} />
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-sm text-slate-500">
                      No crawl errors recorded.
                    </td>
                  </tr>
                ) : (
                  items.map((row) => (
                    <tr key={row.id} className="hover:bg-rose-50/25 transition-colors">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{row.schoolName}</div>
                        {row.schoolUrl && (
                          <a
                            href={row.schoolUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-sky-600 hover:underline truncate max-w-xs block"
                          >
                            {row.schoolUrl}
                          </a>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${ERROR_STATUS_STYLES[row.status] ??
                            "bg-rose-50 text-rose-700 border-rose-200"
                            }`}
                        >
                          {formatStatusLabel(row.status)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 max-w-sm">
                        {row.errorMessage || "—"}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                        {formatIstDate(row.firstSeen, showRawIso)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                        {formatIstDate(row.lastSeen, showRawIso)}
                      </td>
                      <td className="px-4 py-3 text-xs text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {row.schoolUrl && (
                            <a
                              href={row.schoolUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-sky-700 font-medium"
                            >
                              Site <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          {row.pagecrawlLink && (
                            <a
                              href={row.pagecrawlLink}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium"
                            >
                              PageCrawl <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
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
            itemLabel="sites"
          />
        </div>
      </div>
    </AppShell>
  );
}
