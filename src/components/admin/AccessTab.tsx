"use client";

import { Loader2 } from "lucide-react";
import { formatIstDate } from "@/lib/formatDate";
import { useAppDispatch } from "@/store/hooks";
import { fetchCurrentUser } from "@/store/slices/userSlice";
import {
  type AccessHistoryRow,
  type AccessPolicyConfig,
  type AdminTabActionHelpers,
  readApiJson,
} from "./types";

interface AccessTabProps extends AdminTabActionHelpers {
  accessPolicy: AccessPolicyConfig;
  setAccessPolicy: React.Dispatch<React.SetStateAction<AccessPolicyConfig>>;
  accessHistory: AccessHistoryRow[];
  setAccessHistory: React.Dispatch<React.SetStateAction<AccessHistoryRow[]>>;
  previewAsMember: boolean;
  setPreviewAsMember: (v: boolean) => void;
}

export function AccessTab({
  accessPolicy,
  setAccessPolicy,
  accessHistory,
  setAccessHistory,
  previewAsMember,
  setPreviewAsMember,
  isActionBusy,
  runAction,
  setMessage,
}: AccessTabProps) {
  const dispatch = useAppDispatch();

  return (
    <div className="space-y-4">
      <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-900">Access Policy (Block List)</h2>
            <p className="text-xs text-slate-500">
              Team-wide access is ON by default. Everything listed below is blocked for members on the server.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={isActionBusy("preview_member")}
              checked={previewAsMember}
              onChange={(e) => {
                const next = e.target.checked;
                void runAction("preview_member", async () => {
                  const res = await fetch("/api/admin/access", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "preview_member", enabled: next }),
                  });
                  if (!res.ok) {
                    const j = await readApiJson(res);
                    throw new Error(
                      String(j.error || `Failed to toggle member preview (HTTP ${res.status})`)
                    );
                  }
                  setPreviewAsMember(next);
                  setMessage(next ? "Preview as member enabled" : "Preview as member disabled");
                  void dispatch(fetchCurrentUser({ force: true }));
                });
              }}
            />
            Preview as member
          </label>
        </div>

        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
          <input
            type="checkbox"
            checked={accessPolicy.teamWideAccess}
            onChange={(e) =>
              setAccessPolicy({ ...accessPolicy, teamWideAccess: e.target.checked })
            }
          />
          Team-wide access (all logged-in users see all connections, schools, and RFPs)
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <label className="space-y-1">
            <span className="font-medium text-slate-700 block">
              Blocked Pages (comma-separated, e.g. /manual-review, /crawl-errors)
            </span>
            <input
              type="text"
              value={accessPolicy.blockedPages.join(", ")}
              onChange={(e) =>
                setAccessPolicy({
                  ...accessPolicy,
                  blockedPages: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-slate-700 block">
              Blocked API Routes (e.g. /api/admin/hidden, /api/admin/jobs)
            </span>
            <input
              type="text"
              value={accessPolicy.blockedApis.join(", ")}
              onChange={(e) =>
                setAccessPolicy({
                  ...accessPolicy,
                  blockedApis: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-slate-700 block">
              Blocked JSON Fields (e.g. confidence, notes, dueDate)
            </span>
            <input
              type="text"
              value={accessPolicy.blockedFields.join(", ")}
              onChange={(e) =>
                setAccessPolicy({
                  ...accessPolicy,
                  blockedFields: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-slate-700 block">
              Blocked Actions (e.g. dismiss, restore, confirm, change_type)
            </span>
            <input
              type="text"
              value={accessPolicy.blockedActions.join(", ")}
              onChange={(e) =>
                setAccessPolicy({
                  ...accessPolicy,
                  blockedActions: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
          </label>
        </div>

        <button
          disabled={isActionBusy("save_access")}
          onClick={() =>
            void runAction("save_access", async () => {
              setMessage("");
              const res = await fetch("/api/admin/access", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(accessPolicy),
              });
              const d = await readApiJson(res);
              if (res.ok) {
                setMessage("Access policy saved.");
                if (Array.isArray(d.history)) {
                  setAccessHistory(d.history as AccessHistoryRow[]);
                }
              } else {
                setMessage(String(d.error || "Failed to save access policy"), true);
              }
            })
          }
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-md text-xs font-medium cursor-pointer disabled:opacity-50"
        >
          {isActionBusy("save_access") && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {isActionBusy("save_access") ? "Saving..." : "Save Access Policy"}
        </button>
      </div>

      <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-2">
        <div className="font-semibold text-sm text-slate-900">Access Policy Change History</div>
        {accessHistory.length === 0 ? (
          <div className="text-xs text-slate-500">No changes recorded yet.</div>
        ) : (
          <div className="space-y-1 text-xs">
            {accessHistory.map((h) => (
              <div
                key={h.id}
                className="flex flex-wrap justify-between gap-2 py-1 border-b border-slate-100"
              >
                <span>
                  <strong>{h.actorEmail || "admin"}</strong>: {h.summary}
                </span>
                <span className="text-slate-400">{formatIstDate(h.createdAt)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
