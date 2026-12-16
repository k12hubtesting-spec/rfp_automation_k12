"use client";

import { Loader2, Play } from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { type AdminTabActionHelpers, type SourceRow, readApiJson } from "./types";

interface SourcesTabProps extends AdminTabActionHelpers {
  sources: SourceRow[];
}

export function SourcesTab({
  sources,
  isActionBusy,
  runAction,
  setMessage,
  reload,
}: SourcesTabProps) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/70 font-semibold text-sm text-slate-900">
        Direct RFP Sources
      </div>
      <div className="divide-y divide-slate-200">
        {sources.map((s) => (
          <div key={s.id} className="p-4 flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-900">{s.name}</span>
                <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-mono">
                  {s.key}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                    s.lastStatus === "error"
                      ? "bg-red-100 text-red-800"
                      : s.lastStatus === "ok"
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-slate-100 text-slate-700"
                  }`}
                >
                  {s.lastStatus}
                </span>
              </div>
              {s.termsNote && (
                <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                  {s.termsNote}
                </div>
              )}
              <div className="text-xs text-slate-600">
                Schedule: <span className="font-mono">{s.schedule}</span> · Last run:{" "}
                {s.lastRunAt ? formatIstDate(s.lastRunAt) : "Never"}
              </div>
              {Object.keys(s.lastSummary ?? {}).length > 0 && (
                <div className="text-xs font-mono text-slate-600">
                  {JSON.stringify(s.lastSummary)}
                </div>
              )}
              {s.lastError && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1">
                  Error: {s.lastError}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                disabled={isActionBusy(`toggle_source_${s.id}`)}
                onClick={() =>
                  void runAction(`toggle_source_${s.id}`, async () => {
                    const res = await fetch("/api/admin/sources", {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ id: s.id, isActive: !s.isActive }),
                    });
                    if (!res.ok) {
                      const j = await readApiJson(res);
                      throw new Error(
                        String(j.error || `Failed to update source (HTTP ${res.status})`)
                      );
                    }
                    reload();
                  })
                }
                className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer disabled:opacity-50 ${
                  s.isActive
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-slate-200 text-slate-700"
                }`}
              >
                {isActionBusy(`toggle_source_${s.id}`) && (
                  <Loader2 className="w-3 h-3 animate-spin" />
                )}
                {s.isActive ? "Enabled" : "Disabled"}
              </button>
              {s.type !== "email_imap" && (
                <button
                  disabled={isActionBusy(`run_source_${s.id}`) || !s.isActive}
                  onClick={() =>
                    void runAction(`run_source_${s.id}`, async () => {
                      setMessage("");
                      const res = await fetch(`/api/admin/sources/${s.id}/run`, {
                        method: "POST",
                      });
                      const json = await readApiJson(res);
                      if (!res.ok) {
                        throw new Error(
                          String(json.error || `Source run failed (HTTP ${res.status})`)
                        );
                      }
                      setMessage(JSON.stringify(json));
                      reload();
                    })
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-sky-600 text-white rounded-md disabled:opacity-50 cursor-pointer"
                >
                  {isActionBusy(`run_source_${s.id}`) ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}{" "}
                  {isActionBusy(`run_source_${s.id}`) ? "Running..." : "Run now"}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
