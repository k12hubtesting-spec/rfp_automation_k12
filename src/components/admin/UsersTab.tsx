"use client";

import { useState } from "react";
import { KeyRound, Loader2, Plus, UserPlus, X } from "lucide-react";
import { PasswordInput } from "@/components/PasswordInput";
import { type AdminTabActionHelpers, type UserRow, readApiJson } from "./types";

interface UsersTabProps extends AdminTabActionHelpers {
  users: UserRow[];
}

export function UsersTab({
  users,
  isActionBusy,
  runAction,
  setMessage,
  reload,
}: UsersTabProps) {
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<"member" | "admin">("member");
  const [resetTargetUser, setResetTargetUser] = useState<UserRow | null>(null);
  const [resetPwDraft, setResetPwDraft] = useState("");

  function createUser(e: React.FormEvent) {
    e.preventDefault();
    void runAction("create_user", async () => {
      setMessage("");
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: newName.trim() || undefined,
          email: newEmail,
          password: newPassword,
          role: newRole,
        }),
      });
      const json = await readApiJson(res);
      if (!res.ok) {
        throw new Error(
          typeof json.error === "string"
            ? json.error
            : JSON.stringify(json.error || `HTTP ${res.status}`)
        );
      }
      setNewName("");
      setNewEmail("");
      setNewPassword("");
      const emailStr = (json.user as { email?: string } | undefined)?.email ?? "";
      const assigneeTab = (json.assignee as { tabName?: string } | undefined)?.tabName;
      const sheetTab = json.sheetTab as { created?: boolean; skipped?: boolean; reason?: string } | undefined;
      const sheetNote = assigneeTab
        ? sheetTab?.created
          ? ` • Sheet tab "${assigneeTab}" created & added to round-robin`
          : sheetTab?.skipped
            ? ` • Added to round-robin (tab "${assigneeTab}" ready when Sheet is configured)`
            : sheetTab?.reason
              ? ` • Added to round-robin (Sheet tab notice: ${sheetTab.reason})`
              : ` • Added to round-robin ("${assigneeTab}")`
        : "";
      setMessage(`Created user ${emailStr}${sheetNote}`);
      reload();
    });
  }

  function toggleUserActive(u: UserRow) {
    void runAction(`toggle_user_${u.id}`, async () => {
      const res = await fetch(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      if (!res.ok) {
        const j = await readApiJson(res);
        throw new Error(typeof j.error === "string" ? j.error : `HTTP ${res.status}`);
      }
      reload();
    });
  }

  function submitResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTargetUser || resetPwDraft.length < 8) return;
    void runAction("reset_password", async () => {
      const res = await fetch(`/api/admin/users/${resetTargetUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: resetPwDraft }),
      });
      if (!res.ok) {
        const j = await readApiJson(res);
        throw new Error(typeof j.error === "string" ? j.error : `HTTP ${res.status}`);
      }
      setMessage(`Password updated for ${resetTargetUser.email}`);
      setResetTargetUser(null);
      setResetPwDraft("");
    });
  }

  return (
    <div className="space-y-5">
      <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-4">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center">
            <UserPlus className="w-4 h-4 text-sky-600" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Add Team Member</h2>
            <p className="text-xs text-slate-500">
              Create a new user account with member or admin access.
            </p>
          </div>
        </div>

        <form
          onSubmit={createUser}
          autoComplete="off"
          className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
        >
          {/* Dummy hidden fields prevent browser login credential autofill */}
          <input
            type="text"
            name="prevent_autofill_email"
            autoComplete="username"
            className="hidden"
            tabIndex={-1}
            aria-hidden="true"
          />
          <input
            type="password"
            name="prevent_autofill_pw"
            autoComplete="current-password"
            className="hidden"
            tabIndex={-1}
            aria-hidden="true"
          />

          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700 block">
              Name / Sheet Tab
            </label>
            <input
              type="text"
              name="new-member-name"
              autoComplete="off"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. xyz (defaults to email)"
              className="w-full h-9 px-3 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700 block">Email Address</label>
            <input
              type="email"
              name="new-member-email"
              autoComplete="off"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="name@company.com"
              className="w-full h-9 px-3 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700 block">
              Password (min 8 chars)
            </label>
            <PasswordInput
              name="new-member-password"
              autoComplete="new-password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Enter temporary password"
              className="w-full h-9 px-3 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700 block">Role</label>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as "member" | "admin")}
              className="w-full h-9 px-3 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            >
              <option value="member">member</option>
              <option value="admin">admin</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={isActionBusy("create_user")}
            className="h-9 px-4 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg shadow-xs cursor-pointer transition-colors inline-flex items-center justify-center gap-1.5"
          >
            {isActionBusy("create_user") ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4" />
            )}
            {isActionBusy("create_user") ? "Creating..." : "Create User"}
          </button>
        </form>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200/80 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Workspace Users ({users.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50/90 border-b border-slate-200 text-xs uppercase text-slate-600">
              <tr>
                <th className="px-5 py-3">User</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="px-5 py-3 font-medium text-slate-900">{u.email}</td>
                  <td className="px-5 py-3">
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize ${
                        u.role === "admin"
                          ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {u.role}
                    </span>
                  </td>
                  <td className="px-5 py-3">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        u.isActive
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-rose-50 text-rose-700 border border-rose-200"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          u.isActive ? "bg-emerald-500" : "bg-rose-500"
                        }`}
                      />
                      {u.isActive ? "Active" : "Disabled"}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        setResetTargetUser(u);
                        setResetPwDraft("");
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer transition-colors"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                      Reset Password
                    </button>
                    <button
                      type="button"
                      disabled={isActionBusy(`toggle_user_${u.id}`)}
                      onClick={() => toggleUserActive(u)}
                      className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer transition-colors disabled:opacity-50 ${
                        u.isActive
                          ? "bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200"
                          : "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200"
                      }`}
                    >
                      {isActionBusy(`toggle_user_${u.id}`) && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      {isActionBusy(`toggle_user_${u.id}`)
                        ? "Updating..."
                        : u.isActive
                          ? "Disable"
                          : "Enable"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {resetTargetUser && (
        <div
          onClick={() => setResetTargetUser(null)}
          className="!m-0 fixed inset-0 z-50 w-screen h-dvh bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <form
            onSubmit={submitResetPassword}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Reset Password</h3>
                <p className="text-xs text-slate-500 mt-0.5">{resetTargetUser.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setResetTargetUser(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700 block">
                New Password (minimum 8 characters)
              </label>
              <PasswordInput
                autoFocus
                required
                minLength={8}
                autoComplete="new-password"
                value={resetPwDraft}
                onChange={(e) => setResetPwDraft(e.target.value)}
                placeholder="Enter new password"
                className="w-full h-10 px-3 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setResetTargetUser(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isActionBusy("reset_password") || resetPwDraft.length < 8}
                className="inline-flex items-center gap-1 px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 rounded-lg cursor-pointer"
              >
                {isActionBusy("reset_password") && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isActionBusy("reset_password") ? "Updating..." : "Update Password"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
