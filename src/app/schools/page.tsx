"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Search, ExternalLink } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { LoadingSpinner } from "@/components/LoadingSpinner";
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

export default function AllSchoolsPage() {
  const [items, setItems] = useState<SchoolRow[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (debouncedQ) params.set("q", debouncedQ);
    if (status) params.set("contentState", status);

    fetch(`/api/schools?${params.toString()}`)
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
      .finally(() => setLoading(false));
  }, [page, debouncedQ, status]);

  return (
    <AppShell>
      <div className="space-y-4">
        {loading && <LoadingSpinner fullScreen label="Loading all schools..." />}

        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">All Schools</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Monitor procurement portal status, content state, and detected solicitations per school.
          </p>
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
              placeholder="Search school name or URL..."
              className="w-full h-9 pl-9 pr-3 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            />
          </div>
          <select
            value={status}
            onChange={(e) => {
              setPage(1);
              setStatus(e.target.value);
            }}
            className="h-9 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-700 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30"
          >
            <option value="">All Content States</option>
            <option value="active">active</option>
            <option value="quiet">quiet</option>
            <option value="unreadable">unreadable</option>
            <option value="stale">stale</option>
            <option value="no_data">no data</option>
          </select>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          {error && <div className="p-4 text-sm text-red-700 bg-red-50">{error}</div>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-semibold tracking-wider uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">School / Portal</th>
                  <th className="px-4 py-3">Content State</th>
                  <th className="px-4 py-3">Changes</th>
                  <th className="px-4 py-3">RFPs</th>
                  <th className="px-4 py-3">Latest Change</th>
                  <th className="px-4 py-3">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      {loading ? "Loading schools..." : "No schools found."}
                    </td>
                  </tr>
                ) : (
                  items.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <Link
                          href={`/schools/${s.id}`}
                          className="font-medium text-sky-700 hover:underline"
                        >
                          {s.name}
                        </Link>
                        <div className="text-xs text-slate-500 truncate max-w-md">{s.pageUrl}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          title={s.contentStateReason || ""}
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${
                            s.contentState === "active"
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : s.contentState === "quiet"
                                ? "bg-sky-50 text-sky-700 border-sky-200"
                                : s.contentState === "unreadable"
                                  ? "bg-red-50 text-red-700 border-red-200"
                                  : "bg-amber-50 text-amber-800 border-amber-200"
                          }`}
                        >
                          {(s.contentState || "no_data").replace(/_/g, " ")}
                        </span>
                      </td>
                      <td className="px-4 py-3">{s.changeCount}</td>
                      <td className="px-4 py-3">{s.rfpCount ?? 0}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {formatIstDate(s.latestChangeAt)}
                      </td>
                      <td className="px-4 py-3 text-xs space-x-3">
                        <a
                          href={s.pageUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-sky-600 hover:underline"
                        >
                          Site <ExternalLink className="w-3 h-3" />
                        </a>
                        {s.pagecrawlLink && (
                          <a
                            href={s.pagecrawlLink}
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
            itemLabel="schools"
          />
        </div>
      </div>
    </AppShell>
  );
}
