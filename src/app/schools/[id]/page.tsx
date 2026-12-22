"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ExternalLink, Building2, FileText, History, Clock } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { SchoolDetailSkeleton } from "@/components/Skeletons";
import { Pagination } from "@/components/Pagination";
import { formatIstDate } from "@/lib/formatDate";
import { getCachedList, setCachedList } from "@/lib/clientListCache";
import { getDisplayStatusLabel, isShownUpdateType } from "@/lib/pipeline/updateLabels";
import { useAppSelector } from "@/store/hooks";

interface SchoolDetailData {
  school: {
    id: number;
    name: string;
    pageUrl: string;
    pagecrawlLink: string;
    status: string;
    labels: string[];
  };
  changes: Array<{
    id: number;
    detectedAt: string;
    changeType: string;
    rfpTitle: string;
    rfpId: string;
    dueDate: string;
    summary: string;
    reviewStatus: string;
    confidence: number;
    needsReview?: boolean;
    updateOneLiner?: string;
    sourceNotice?: string;
  }>;
  currentListings?: Array<{
    id: number;
    rfpNumber: string;
    title: string;
    dueDate: string;
    status: string;
    isBaseline: boolean;
    detailUrl: string;
    documents: Array<{ url: string; label: string; file_type: string; size?: string }>;
    firstSeenAt: string;
    lastSeenAt: string;
  }>;
  changesPagination?: { page: number; limit: number; total: number; totalPages: number };
  listingsPagination?: { page: number; limit: number; total: number; totalPages: number };
}

export default function SchoolDetailPage() {
  const params = useParams<{ id: string }>();
  const user = useAppSelector((s) => s.user);
  const isAdmin = !user.loaded || user.effectiveRole === "admin";
  const [data, setData] = useState<SchoolDetailData | null>(null);
  const [changesPage, setChangesPage] = useState(1);
  const [listingsPage, setListingsPage] = useState(1);
  const [showRawIso, setShowRawIso] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const loadSchoolDetail = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError("");
    const cacheKey = `school-detail:${params.id}:c${changesPage}:l${listingsPage}`;
    const cached = getCachedList<SchoolDetailData>(cacheKey);
    if (cached) {
      setData(cached.data);
      setLoading(false);
    } else {
      setLoading(true);
    }

    fetch(`/api/schools/${params.id}?changesPage=${changesPage}&listingsPage=${listingsPage}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d: SchoolDetailData) => {
        setData(d);
        setCachedList(cacheKey, d);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!cached) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
  }, [params.id, changesPage, listingsPage]);

  useEffect(() => {
    loadSchoolDetail();
    return () => abortRef.current?.abort();
  }, [loadSchoolDetail]);

  const listingsTotal = data?.listingsPagination?.total ?? data?.currentListings?.length ?? 0;
  const changesTotal = data?.changesPagination?.total ?? data?.changes.length ?? 0;

  return (
    <AppShell>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/schools"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-2xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> {isAdmin ? "Back to All Schools" : "Back to My Schools"}
          </Link>
          {/* <button
            type="button"
            onClick={() => setShowRawIso((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5" />
            {showRawIso ? "UTC (ISO)" : "IST"}
          </button> */}
        </div>

        {error && (
          <div className="p-4 bg-red-50 text-red-700 rounded-2xl border border-red-200 text-sm">
            {error}
          </div>
        )}

        {loading && !data && <SchoolDetailSkeleton />}

        {data && (
          <>
            <div className="bg-gradient-to-br from-white via-slate-50/40 to-sky-50/40 p-6 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="w-11 h-11 rounded-2xl bg-sky-600/10 border border-sky-200 flex items-center justify-center shrink-0">
                  <Building2 className="w-5 h-5 text-sky-600" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                    {data.school.name}
                  </h1>
                  <div className="flex flex-wrap gap-2 mt-2.5 text-xs">
                    {data.school.pageUrl && (
                      <a
                        href={data.school.pageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-sky-700 font-medium hover:bg-sky-50 shadow-2xs"
                      >
                        Open Solicitation Page <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                    {data.school.pagecrawlLink && (
                      <a
                        href={data.school.pagecrawlLink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-medium hover:bg-slate-50 shadow-2xs"
                      >
                        PageCrawl Timeline <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="px-4 py-2.5 rounded-xl bg-white border border-slate-200/90 shadow-2xs text-center">
                  <div className="text-[11px] font-medium text-slate-500">Current RFPs</div>
                  <div className="text-lg font-bold text-slate-900 tabular-nums">{listingsTotal}</div>
                </div>
                <div className="px-4 py-2.5 rounded-xl bg-white border border-slate-200/90 shadow-2xs text-center">
                  <div className="text-[11px] font-medium text-slate-500">Change Events</div>
                  <div className="text-lg font-bold text-sky-700 tabular-nums">{changesTotal}</div>
                </div>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/70 flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-semibold text-sm text-slate-900">
                  <FileText className="w-4 h-4 text-sky-600" />
                  Current RFPs on this page ({listingsTotal})
                </span>
              </div>
              {!data.currentListings || data.currentListings.length === 0 ? (
                <div className="p-8 text-sm text-slate-500 text-center">
                  No current listings extracted for this school yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200/80">
                  {data.currentListings.map((r) => {
                    const bestUrl = r.documents?.[0]?.url || r.detailUrl || data.school.pageUrl;
                    const badgeText =
                      r.status === "no longer on page"
                        ? "No longer on page"
                        : r.isBaseline
                          ? "Existing"
                          : "New";
                    const badgeCls =
                      r.status === "no longer on page"
                        ? "bg-slate-100 text-slate-500 border-slate-200"
                        : r.isBaseline
                          ? "bg-slate-100 text-slate-700 border-slate-200"
                          : "bg-emerald-50 text-emerald-700 border-emerald-200";
                    return (
                      <div key={r.id} className="p-4 hover:bg-slate-50/60 transition-colors space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badgeCls}`}
                            >
                              {badgeText}
                            </span>
                            <span className="font-semibold text-slate-900 text-sm">
                              {r.rfpNumber ? `${r.rfpNumber}: ${r.title}` : r.title}
                            </span>
                          </div>
                          {bestUrl && (
                            <a
                              href={bestUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-sky-50 text-xs font-medium text-sky-700"
                            >
                              Open <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 flex flex-wrap gap-3">
                          {r.rfpNumber && <span>ID: {r.rfpNumber}</span>}
                          {r.dueDate && <span>Due: {r.dueDate}</span>}
                        </div>
                        {r.documents && r.documents.length > 0 && (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {r.documents.map((doc, dIdx) => (
                              <a
                                key={dIdx}
                                href={doc.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 font-medium"
                              >
                                <span>{doc.label}</span>
                                <span className="text-[10px] uppercase text-slate-500">
                                  ({doc.file_type}
                                  {doc.size ? ` · ${doc.size}` : ""})
                                </span>
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {data.listingsPagination && (
                <Pagination
                  page={data.listingsPagination.page}
                  totalPages={data.listingsPagination.totalPages}
                  total={data.listingsPagination.total}
                  loading={loading}
                  onPageChange={setListingsPage}
                  itemLabel="listings"
                />
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/70 flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-semibold text-sm text-slate-900">
                  <History className="w-4 h-4 text-slate-600" />
                  Change History ({changesTotal})
                </span>
              </div>
              {data.changes.length === 0 ? (
                <div className="p-8 text-sm text-slate-500 text-center">
                  No RFP changes recorded for this school yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200/80">
                  {data.changes.map((c) => (
                    <div key={c.id} className="p-4 hover:bg-sky-50/35 transition-colors space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Link
                          href={`/rfp/${c.id}`}
                          className="font-semibold text-slate-900 hover:text-sky-700 hover:underline text-sm"
                        >
                          {c.rfpId
                            ? `${c.rfpId}: ${c.rfpTitle || getDisplayStatusLabel(c.changeType, c.needsReview)}`
                            : c.rfpTitle || getDisplayStatusLabel(c.changeType, c.needsReview)}
                        </Link>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-500">
                            {formatIstDate(c.detectedAt, showRawIso)}
                          </span>
                          <Link
                            href={`/rfp/${c.id}`}
                            className="px-2.5 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-sky-700"
                          >
                            View
                          </Link>
                        </div>
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed">
                        {isShownUpdateType(c.changeType) && c.updateOneLiner ? c.updateOneLiner : c.summary}
                      </p>
                      <div className="text-xs text-slate-500 flex flex-wrap gap-2.5 items-center pt-0.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${c.needsReview && c.changeType !== "new_rfp"
                              ? "bg-amber-50 text-amber-900 border-amber-200"
                              : c.changeType === "new_rfp"
                                ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                                : isShownUpdateType(c.changeType)
                                  ? "bg-sky-50 text-sky-800 border-sky-200"
                                  : "bg-slate-100 text-slate-700 border-slate-200"
                            }`}
                        >
                          {getDisplayStatusLabel(c.changeType, c.needsReview)}
                        </span>
                        {c.sourceNotice === "first seen as an update" && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px]">
                            first seen as an update
                          </span>
                        )}
                        <span>ID: {c.rfpId || "—"}</span>
                        <span>Due: {c.dueDate || "—"}</span>
                        <span className="capitalize">Status: {c.reviewStatus}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {data.changesPagination && (
                <Pagination
                  page={data.changesPagination.page}
                  totalPages={data.changesPagination.totalPages}
                  total={data.changesPagination.total}
                  loading={loading}
                  onPageChange={setChangesPage}
                  itemLabel="changes"
                />
              )}
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
