"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, Globe, RefreshCw, Clock, Building2, ArrowUpRight } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { FilterBarSkeleton, TableRowsSkeleton } from "@/components/Skeletons";
import { Pagination } from "@/components/Pagination";
import { formatIstDate } from "@/lib/formatDate";
import { useDebouncedSearch } from "@/lib/useDebouncedSearch";
import { useAppSelector } from "@/store/hooks";
import { getCachedList, setCachedList } from "@/lib/clientListCache";

interface SchoolRow {
  id: number;
  name: string;
  pageUrl: string;
  pagecrawlLink: string;
  contentState: string;
  contentStateReason?: string;
  changeCount: number;
  rfpCount: number;
  latestChangeAt: string | null;
  assignedTo?: string[];
}

const STATE_OPTIONS = [
  { key: "", label: "All States" },
  { key: "active", label: "Active" },
  { key: "quiet", label: "Quiet" },
  { key: "unreadable", label: "Unreadable" },
  { key: "stale", label: "Stale" },
  { key: "no_data", label: "No Data" },
];

const STATE_STYLES: Record<string, { pill: string; dot: string }> = {
  active: {
    pill: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dot: "bg-emerald-500",
  },
  quiet: {
    pill: "bg-sky-50 text-sky-700 border-sky-200",
    dot: "bg-sky-500",
  },
  unreadable: {
    pill: "bg-rose-50 text-rose-700 border-rose-200",
    dot: "bg-rose-500",
  },
  stale: {
    pill: "bg-amber-50 text-amber-800 border-amber-200",
    dot: "bg-amber-500",
  },
  no_data: {
    pill: "bg-slate-100 text-slate-600 border-slate-200",
    dot: "bg-slate-400",
  },
};

export default function AllSchoolsPage() {
  const user = useAppSelector((s) => s.user);
  const isAdmin = !user.loaded || user.effectiveRole === "admin";
  const [items, setItems] = useState<SchoolRow[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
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
  const [status, setStatus] = useState("");
  const [showRawIso, setShowRawIso] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const loadSchools = useCallback((opts?: { force?: boolean }) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError("");
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (debouncedQ) params.set("q", debouncedQ);
    if (status) params.set("contentState", status);

    const cacheKey = `schools:${params.toString()}`;
    const cached = !opts?.force
      ? getCachedList<{ items: SchoolRow[]; total: number; totalPages: number }>(cacheKey)
      : null;
    if (cached) {
      setItems(cached.data.items);
      setTotal(cached.data.total);
      setTotalPages(cached.data.totalPages);
      setHasLoaded(true);
      setLoading(false);
    } else {
      setLoading(true);
    }

    fetch(`/api/schools?${params.toString()}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        const nextItems = (d.items ?? []) as SchoolRow[];
        const nextTotal = d.total ?? 0;
        const nextTotalPages = d.totalPages ?? 1;
        setItems(nextItems);
        setTotal(nextTotal);
        setTotalPages(nextTotalPages);
        setCachedList(cacheKey, { items: nextItems, total: nextTotal, totalPages: nextTotalPages });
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
  }, [page, debouncedQ, status]);

  useEffect(() => {
    loadSchools();
    return () => abortRef.current?.abort();
  }, [loadSchools]);

  return (
    <AppShell>
      <div className="space-y-5">
        <PageHeader
          icon={Globe}
          title={isAdmin ? "All Schools" : "My Schools"}
          badge={total}
          subtitle={
            isAdmin
              ? "Monitor procurement portal health, crawl activity, and detected solicitations per school."
              : "Monitor school procurement pages and solicitations allocated to your account."
          }
          actions={
            <>
              <button
                type="button"
                onClick={() => loadSchools({ force: true })}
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
              {STATE_OPTIONS.map((opt) => (
                <button
                  key={opt.key || "all"}
                  type="button"
                  onClick={() => {
                    setPage(1);
                    setStatus(opt.key);
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-all ${status === opt.key
                      ? "bg-white text-slate-900 shadow-xs font-semibold"
                      : "text-slate-600 hover:text-slate-900"
                    }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <SearchInput
              value={q}
              onChange={setQ}
              onClear={resetSearch}
              onSubmit={flushSearch}
              isPending={searchPending}
              placeholder="Search school name or URL..."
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
                  <th className="px-4 py-3">School / Portal</th>
                  <th className="px-4 py-3">Assigned To</th>
                  <th className="px-4 py-3">Content State</th>
                  <th className="px-4 py-3">Changes</th>
                  <th className="px-4 py-3">RFPs</th>
                  <th className="px-4 py-3">Latest Change</th>
                  <th className="px-4 py-3 text-right">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading ? (
                  <TableRowsSkeleton cols={7} rows={8} />
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center text-sm text-slate-500">
                      No schools match the current filter.
                    </td>
                  </tr>
                ) : (
                  items.map((s) => {
                    const stateKey = s.contentState || "no_data";
                    const stStyle = STATE_STYLES[stateKey] ?? STATE_STYLES.no_data;
                    return (
                      <tr key={s.id} className="hover:bg-sky-50/35 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200/80 flex items-center justify-center text-slate-500 shrink-0">
                              <Building2 className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <Link
                                href={`/schools/${s.id}`}
                                className="font-semibold text-slate-900 hover:text-sky-700 hover:underline inline-flex items-center gap-1"
                              >
                                {s.name}
                                <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
                              </Link>
                              <div className="text-xs text-slate-500 truncate max-w-md">{s.pageUrl}</div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {s.assignedTo && s.assignedTo.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {s.assignedTo.map((name) => (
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
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            title={s.contentStateReason || ""}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${stStyle.pill}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${stStyle.dot}`} />
                            {stateKey.replace(/_/g, " ")}
                          </span>
                        </td>
                        <td className="px-4 py-3 tabular-nums font-medium text-slate-700">
                          {s.changeCount}
                        </td>
                        <td className="px-4 py-3 tabular-nums font-semibold text-slate-900">
                          {s.rfpCount ?? 0}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                          {formatIstDate(s.latestChangeAt, showRawIso)}
                        </td>
                        <td className="px-4 py-3 text-xs text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {s.pageUrl && (
                              <a
                                href={s.pageUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-sky-700 font-medium"
                              >
                                Site <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                            {s.pagecrawlLink && (
                              <a
                                href={s.pagecrawlLink}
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
            itemLabel="schools"
          />
        </div>
      </div>
    </AppShell>
  );
}

