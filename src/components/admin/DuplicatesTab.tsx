"use client";

import { useState } from "react";
import Link from "next/link";
import { ExternalLink, Loader2, PanelRightOpen, Search } from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { SOURCE_DISPLAY_BADGES } from "@/lib/pipeline/updateLabels";
import { Pagination } from "@/components/Pagination";
import {
  type AdminTabActionHelpers,
  type DuplicatePairRow,
  type DuplicatePairSide,
  readApiJson,
} from "./types";

interface DuplicatesTabProps extends AdminTabActionHelpers {
  duplicates: DuplicatePairRow[];
  page?: number;
  totalPages?: number;
  total?: number;
  onPageChange?: (page: number) => void;
  showRawIso?: boolean;
  onInspectDuplicate?: (side: DuplicatePairSide, filterReason: string) => void;
}

export function DuplicatesTab({
  duplicates,
  page = 1,
  totalPages = 1,
  total,
  onPageChange,
  isActionBusy,
  runAction,
  reload,
  showRawIso = false,
  onInspectDuplicate,
}: DuplicatesTabProps) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const visible = needle
    ? duplicates.filter(
        (d) =>
          d.agencyName.toLowerCase().includes(needle) ||
          d.reason.toLowerCase().includes(needle) ||
          d.rfpA.title.toLowerCase().includes(needle) ||
          d.rfpB.title.toLowerCase().includes(needle) ||
          d.rfpA.rfpNumber.toLowerCase().includes(needle) ||
          d.rfpB.rfpNumber.toLowerCase().includes(needle)
      )
    : duplicates;

  function renderSideBox(
    label: "A" | "B",
    side: DuplicatePairSide,
    filterReason: string
  ) {
    const src = SOURCE_DISPLAY_BADGES[side.sourceKey] ?? {
      label: side.sourceKey || "Direct",
      cls: "bg-slate-100 text-slate-700",
    };
    const canInspect = Boolean(side.latestChangeId && onInspectDuplicate);

    return (
      <div className="p-3 rounded-xl bg-slate-50/80 border border-slate-200/80 space-y-1.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 font-semibold text-[11px]">
              Entry {label} #{side.id}
            </span>
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${src.cls}`}>
              {src.label}
            </span>
            {side.reviewStatus && (
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                  side.reviewStatus === "reviewed"
                    ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                    : side.reviewStatus === "flagged"
                      ? "bg-amber-50 text-amber-800 border-amber-200"
                      : "bg-sky-50 text-sky-800 border-sky-200"
                }`}
              >
                {side.reviewStatus === "reviewed"
                  ? "✓ Reviewed"
                  : side.reviewStatus === "flagged"
                    ? "⚑ Flagged"
                    : "New"}
              </span>
            )}
          </div>
          {canInspect && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onInspectDuplicate?.(side, filterReason);
              }}
              className="inline-flex items-center gap-1 text-sky-700 hover:underline font-medium cursor-pointer"
            >
              <PanelRightOpen className="w-3.5 h-3.5" />
              Inspect {label}
            </button>
          )}
        </div>

        <div className="font-semibold text-slate-900">
          {side.rfpNumber ? `${side.rfpNumber}: ` : ""}
          {side.title || "—"}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-slate-500">
          <span>Due: {side.dueDate || "—"}</span>
          {side.detectedAt && <span>{formatIstDate(side.detectedAt, showRawIso)}</span>}
          {side.pageUrl && (
            <a
              href={side.pageUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 text-sky-600 hover:underline"
            >
              School Page <ExternalLink className="w-3 h-3" />
            </a>
          )}
          {side.pagecrawlLink && (
            <a
              href={side.pagecrawlLink}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 text-sky-600 hover:underline"
            >
              PageCrawl <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-2xl bg-white border border-slate-200/90 shadow-2xs flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search duplicate pairs by school, agency, RFP title, or number..."
            className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
        </div>
        <span className="text-xs font-medium text-slate-500">
          Showing {visible.length} of {duplicates.length} pending pairs
        </span>
      </div>

      <div className="space-y-2.5">
        {visible.length === 0 ? (
          <div className="p-8 rounded-2xl bg-white border border-slate-200/90 text-center text-sm text-slate-500">
            No uncertain duplicate pairs waiting for review.
          </div>
        ) : (
          visible.map((d) => {
            const simPct = Math.round((d.similarity <= 1 ? d.similarity * 100 : d.similarity));
            const filterReason = `Possible duplicate RFP pair (${simPct}% similarity): ${d.reason}`;
            const primaryInspectSide =
              d.rfpA.latestChangeId
                ? d.rfpA
                : d.rfpB.latestChangeId
                  ? d.rfpB
                  : null;
            const schoolLinkId = d.rfpA.schoolId ?? d.rfpB.schoolId ?? null;

            return (
              <div
                key={d.id}
                onClick={() => {
                  if (primaryInspectSide && onInspectDuplicate) {
                    onInspectDuplicate(primaryInspectSide, filterReason);
                  }
                }}
                className={`p-4 rounded-2xl bg-white border border-slate-200/90 shadow-2xs space-y-2.5 transition-colors ${
                  primaryInspectSide && onInspectDuplicate
                    ? "cursor-pointer hover:border-sky-300"
                    : ""
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {schoolLinkId ? (
                        <Link
                          href={`/portals/${schoolLinkId}`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-sm font-medium text-slate-900 hover:text-sky-700 hover:underline"
                        >
                          {d.agencyName}
                        </Link>
                      ) : (
                        <span className="text-sm font-medium text-slate-900">{d.agencyName}</span>
                      )}
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                        Possible Duplicate ({simPct}%)
                      </span>
                      {d.rfpA.reviewStatus && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            d.rfpA.reviewStatus === "reviewed"
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : d.rfpA.reviewStatus === "flagged"
                                ? "bg-amber-50 text-amber-800 border-amber-200"
                                : "bg-sky-50 text-sky-800 border-sky-200"
                          }`}
                        >
                          {d.rfpA.reviewStatus === "reviewed"
                            ? "✓ Reviewed"
                            : d.rfpA.reviewStatus === "flagged"
                              ? "⚑ Flagged"
                              : "New"}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      {(d.createdAt || d.rfpA.detectedAt) && (
                        <span>
                          {formatIstDate(d.createdAt || d.rfpA.detectedAt || "", showRawIso)}
                        </span>
                      )}
                      {primaryInspectSide && onInspectDuplicate && (
                        <span className="inline-flex items-center gap-1 text-sky-700 font-medium">
                          <PanelRightOpen className="w-3.5 h-3.5" />
                          Click to inspect RFP &amp; review status
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className="flex flex-wrap items-center gap-2 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={isActionBusy(`dup_merge_${d.id}`)}
                      onClick={() =>
                        void runAction(`dup_merge_${d.id}`, async () => {
                          const res = await fetch("/api/admin/duplicates", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ id: d.id, action: "merge" }),
                          });
                          if (!res.ok) {
                            const j = await readApiJson(res);
                            throw new Error(String(j.error || `Merge failed (HTTP ${res.status})`));
                          }
                          reload();
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer shadow-xs"
                    >
                      {isActionBusy(`dup_merge_${d.id}`) && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      )}
                      {isActionBusy(`dup_merge_${d.id}`) ? "Merging..." : "Merge"}
                    </button>
                    <button
                      type="button"
                      disabled={isActionBusy(`dup_dismiss_${d.id}`)}
                      onClick={() =>
                        void runAction(`dup_dismiss_${d.id}`, async () => {
                          const res = await fetch("/api/admin/duplicates", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ id: d.id, action: "dismiss" }),
                          });
                          if (!res.ok) {
                            const j = await readApiJson(res);
                            throw new Error(String(j.error || `Dismiss failed (HTTP ${res.status})`));
                          }
                          reload();
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold disabled:opacity-50 cursor-pointer shadow-xs"
                    >
                      {isActionBusy(`dup_dismiss_${d.id}`) && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      )}
                      {isActionBusy(`dup_dismiss_${d.id}`) ? "Dismissing..." : "Not the same"}
                    </button>
                  </div>
                </div>

                <div className="text-xs text-slate-700">
                  <span className="font-semibold text-slate-900">Filter Reason: </span>
                  {d.reason}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {renderSideBox("A", d.rfpA, filterReason)}
                  {renderSideBox("B", d.rfpB, filterReason)}
                </div>
              </div>
            );
          })
        )}
      </div>
      {onPageChange && (
        <Pagination
          page={page}
          totalPages={totalPages}
          total={total ?? visible.length}
          onPageChange={onPageChange}
          itemLabel="duplicates"
        />
      )}
    </div>
  );
}
