"use client";

import { Loader2 } from "lucide-react";
import { type AdminTabActionHelpers, type DuplicatePairRow, readApiJson } from "./types";

interface DuplicatesTabProps extends AdminTabActionHelpers {
  duplicates: DuplicatePairRow[];
}

export function DuplicatesTab({
  duplicates,
  isActionBusy,
  runAction,
  reload,
}: DuplicatesTabProps) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-200">
      <div className="px-4 py-3 font-semibold text-slate-900">
        Possible Duplicates ({duplicates.length} pending)
      </div>
      {duplicates.length === 0 ? (
        <div className="p-6 text-sm text-slate-500 text-center">
          No uncertain duplicate pairs waiting for review.
        </div>
      ) : (
        duplicates.map((d) => (
          <div
            key={d.id}
            className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs"
          >
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">
                {d.agencyName} — {d.reason}
              </div>
              <div className="text-slate-700">
                A (#{d.rfpA.id}, {d.rfpA.sourceKey}): {d.rfpA.title} [
                {d.rfpA.rfpNumber || "no #"}] (Due: {d.rfpA.dueDate || "—"})
              </div>
              <div className="text-slate-700">
                B (#{d.rfpB.id}, {d.rfpB.sourceKey}): {d.rfpB.title} [
                {d.rfpB.rfpNumber || "no #"}] (Due: {d.rfpB.dueDate || "—"})
              </div>
            </div>
            <div className="flex gap-2">
              <button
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
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-sky-600 text-white rounded disabled:opacity-50 cursor-pointer"
              >
                {isActionBusy(`dup_merge_${d.id}`) && <Loader2 className="w-3 h-3 animate-spin" />}
                {isActionBusy(`dup_merge_${d.id}`) ? "Merging..." : "Merge"}
              </button>
              <button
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
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-200 text-slate-800 rounded disabled:opacity-50 cursor-pointer"
              >
                {isActionBusy(`dup_dismiss_${d.id}`) && (
                  <Loader2 className="w-3 h-3 animate-spin" />
                )}
                {isActionBusy(`dup_dismiss_${d.id}`) ? "Dismissing..." : "Not the same"}
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
