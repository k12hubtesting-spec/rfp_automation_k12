"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Search, ExternalLink, Globe, RefreshCw, Clock, Building2, ArrowUpRight } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageHeader";
import { FilterBarSkeleton, TableRowsSkeleton } from "@/components/Skeletons";
import { Pagination } from "@/components/Pagination";
import { formatIstDate } from "@/lib/formatDate";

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
  const [items, setItems] = useState<SchoolRow[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [status, setStatus] = useState("");
  const [showRawIso, setShowRawIso] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const loadSchools = useCallback(() => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (debouncedQ) params.set("q", debouncedQ);
    if (status) params.set("contentState", status);

    fetch(`/api/schools?${params.toString()}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        setItems(d.items ?? []);
        setTotal(d.total ?? 0);
        setTotalPages(d.totalPages ?? 1);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load"))
      .finally(() => {
        setHasLoaded(true);
        setLoading(false);
      });
  }, [page, debouncedQ, status]);

  useEffect(() => {
    loadSchools();
  }, [loadSchools]);

  return (
    <AppShell>
      <div className="space-y-5">
        <PageHeader
          icon={Globe}
          title="All Schools"
          badge={total}
          subtitle="Monitor procurement portal health, crawl activity, and detected solicitations per school."
          actions={
            <>
              <button
                type="button"
                onClick={loadSchools}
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
                className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-all ${
                  status === opt.key
                    ? "bg-white text-slate-900 shadow-xs font-semibold"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[230px] max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setPage(1);
                setQ(e.target.value);
              }}
              placeholder="Search school name or URL..."
              className="w-full h-9 pl-9 pr-3 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            />
          </div>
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
                  <th className="px-4 py-3">Content State</th>
                  <th className="px-4 py-3">Changes</th>
                  <th className="px-4 py-3">RFPs</th>
                  <th className="px-4 py-3">Latest Change</th>
                  <th className="px-4 py-3 text-right">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading ? (
                  <TableRowsSkeleton cols={6} rows={8} />
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-sm text-slate-500">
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

