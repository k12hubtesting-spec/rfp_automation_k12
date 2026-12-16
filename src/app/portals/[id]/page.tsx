"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { Pagination } from "@/components/Pagination";
import { formatIstDate } from "@/lib/formatDate";
import { getDisplayStatusLabel, isShownUpdateType } from "@/lib/pipeline/updateLabels";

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

export default function PortalDetailPage() {
  const params = useParams<{ id: string }>();
  const [data, setData] = useState<SchoolDetailData | null>(null);
  const [changesPage, setChangesPage] = useState(1);
  const [listingsPage, setListingsPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setLoading(true);
    fetch(`/api/schools/${params.id}?changesPage=${changesPage}&listingsPage=${listingsPage}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load"))
      .finally(() => setLoading(false));
  }, [params.id, changesPage, listingsPage]);

  return (
    <AppShell>
      <div className="space-y-4">
        <Link href="/portals" className="inline-flex items-center gap-1.5 text-sm text-sky-600 hover:underline">
          <ArrowLeft className="w-4 h-4" /> Back to Tracked Portals
        </Link>

        {loading && <LoadingSpinner fullScreen label="Loading portal details..." />}
        {error && <div className="p-4 bg-red-50 text-red-700 rounded-xl border border-red-200 text-sm">{error}</div>}

        {data && (
          <>
            <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs">
              <h1 className="text-2xl font-bold text-slate-900">{data.school.name}</h1>
              <div className="flex flex-wrap gap-4 mt-2 text-sm">
                <a
                  href={data.school.pageUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-sky-600 hover:underline"
                >
                  Portal Page <ExternalLink className="w-3.5 h-3.5" />
                </a>
                {data.school.pagecrawlLink && (
                  <a
                    href={data.school.pagecrawlLink}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-600 hover:underline"
                  >
                    PageCrawl Timeline <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm">
                Current RFPs on this page ({data.listingsPagination?.total ?? data.currentListings?.length ?? 0})
              </div>
              {!data.currentListings || data.currentListings.length === 0 ? (
                <div className="p-6 text-sm text-slate-500 text-center">
                  No current listings extracted for this portal yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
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
                        ? "bg-slate-100 text-slate-500"
                        : r.isBaseline
                          ? "bg-slate-100 text-slate-700"
                          : "bg-emerald-100 text-emerald-800";
                    return (
                      <div key={r.id} className="p-4 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${badgeCls}`}>
                              {badgeText}
                            </span>
                            <span className="font-medium text-slate-900">
                              {r.rfpNumber ? `${r.rfpNumber}: ${r.title}` : r.title}
                            </span>
                          </div>
                          {bestUrl && (
                            <a
                              href={bestUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-sky-600 hover:underline"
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
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700"
                              >
                                <span>{doc.label}</span>
                                <span className="text-[10px] uppercase text-slate-500">
                                  ({doc.file_type}{doc.size ? ` · ${doc.size}` : ""})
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
                  onPageChange={setListingsPage}
                  itemLabel="listings"
                />
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm">
                Change History ({data.changesPagination?.total ?? data.changes.length})
              </div>
              {data.changes.length === 0 ? (
                <div className="p-6 text-sm text-slate-500 text-center">
                  No RFP changes recorded for this portal yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
                  {data.changes.map((c) => (
                    <div key={c.id} className="p-4 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-900">
                          {c.rfpId
                            ? `${c.rfpId}: ${c.rfpTitle || getDisplayStatusLabel(c.changeType, c.needsReview)}`
                            : c.rfpTitle || getDisplayStatusLabel(c.changeType, c.needsReview)}
                        </span>
                        <span className="text-xs text-slate-500">
                          {formatIstDate(c.detectedAt)}
                        </span>
                      </div>
                      <p className="text-sm text-slate-700">
                        {isShownUpdateType(c.changeType) && c.updateOneLiner ? c.updateOneLiner : c.summary}
                      </p>
                      <div className="text-xs text-slate-500 flex flex-wrap gap-3 items-center">
                        <span
                          className={`px-2 py-0.5 rounded-full font-medium ${
                            c.needsReview && c.changeType !== "new_rfp"
                              ? "bg-amber-100 text-amber-900"
                              : c.changeType === "new_rfp"
                                ? "bg-emerald-100 text-emerald-800"
                                : isShownUpdateType(c.changeType)
                                  ? "bg-sky-100 text-sky-800"
                                  : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {getDisplayStatusLabel(c.changeType, c.needsReview)}
                        </span>
                        {c.sourceNotice === "first seen as an update" && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                            first seen as an update
                          </span>
                        )}
                        <span>ID: {c.rfpId || "—"}</span>
                        <span>Due: {c.dueDate || "—"}</span>
                        <span>Status: {c.reviewStatus}</span>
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
