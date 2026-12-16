"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { Pagination } from "@/components/Pagination";
import { formatIstDate } from "@/lib/formatDate";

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

export default function CrawlErrorsPage() {
  const [items, setItems] = useState<ErrorRow[]>([]);
  const [statusCounts, setStatusCounts] = useState<StatusCount[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (statusFilter) params.set("status", statusFilter);
    if (debouncedQ) params.set("q", debouncedQ);

    fetch(`/api/errors?${params.toString()}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        setItems(d.items ?? []);
        setStatusCounts(d.statusCounts ?? []);
        setTotal(d.total ?? 0);
        setTotalPages(d.totalPages ?? 1);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load"))
      .finally(() => setLoading(false));
  }, [page, statusFilter, debouncedQ]);

  return (
    <AppShell>
      <div className="space-y-4">
        {loading && <LoadingSpinner fullScreen label="Loading crawl errors..." />}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Crawl Errors ({total})
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              School &amp; agency websites with crawl errors, unreadable pages, or stale content.
            </p>
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setPage(1);
                setQ(e.target.value);
              }}
              placeholder="Search school, URL, or error..."
              className="w-full h-9 pl-9 pr-3 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value);
            }}
            className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
          >
            <option value="">All Content States</option>
            {statusCounts.map((s) => (
              <option key={s.status} value={s.status}>
                {formatStatusLabel(s.status)} ({s.count})
              </option>
            ))}
          </select>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          {error && <div className="p-4 text-sm text-red-700 bg-red-50">{error}</div>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">School / Agency Site</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Error</th>
                  <th className="px-4 py-3">First Seen</th>
                  <th className="px-4 py-3">Last Seen</th>
                  <th className="px-4 py-3">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      {loading ? "Loading..." : "No crawl errors recorded."}
                    </td>
                  </tr>
                ) : (
                  items.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{row.schoolName}</div>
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
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-red-50 text-red-700 border border-red-200 capitalize">
                          {formatStatusLabel(row.status)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-700">{row.errorMessage || "—"}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {formatIstDate(row.firstSeen)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {formatIstDate(row.lastSeen)}
                      </td>
                      <td className="px-4 py-3 text-xs space-x-3 whitespace-nowrap">
                        <a
                          href={row.schoolUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-sky-600 hover:underline"
                        >
                          Site <ExternalLink className="w-3 h-3" />
                        </a>
                        {row.pagecrawlLink && (
                          <a
                            href={row.pagecrawlLink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-sky-600 hover:underline"
                          >
                            PageCrawl <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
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
            onPageChange={setPage}
          />
        </div>
      </div>
    </AppShell>
  );
}
