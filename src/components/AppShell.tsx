"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Sidebar } from "./Sidebar";
import { MainContent } from "./MainContent";
import { PasswordInput } from "./PasswordInput";
import { PASSWORD_POLICY_MESSAGE, validatePasswordComplexity } from "@/lib/validation/account";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { matchesBlockedPagePattern } from "@/lib/routeAliases";
import {
  fetchCurrentUser,
  formatUserDisplay,
  setMustChangePassword as setMustChangePasswordAction,
  shouldAutoFetchCurrentUser,
} from "@/store/slices/userSlice";

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const dispatch = useAppDispatch();
  const user = useAppSelector((s) => s.user);
  const [curPw, setCurPw] = useState("");
  const [curPwUnlocked, setCurPwUnlocked] = useState(false);
  const [newPw, setNewPw] = useState("");
  const [pwErr, setPwErr] = useState("");
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    if (shouldAutoFetchCurrentUser(user)) {
      void dispatch(fetchCurrentUser());
    }
  }, [dispatch, user.loaded, user.loading, user.error]);

  useEffect(() => {
    if (user.errorStatus === 401 && typeof window !== "undefined") {
      const next = `${window.location.pathname}${window.location.search}`;
      const loginUrl =
        next && next !== "/login"
          ? `/login?callbackUrl=${encodeURIComponent(next)}`
          : "/login";
      window.location.replace(loginUrl);
    }
  }, [user.errorStatus]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0 });
    }
  }, [pathname]);

  const { fullName, displayEmail, displayName, initials } = formatUserDisplay(user);

  const isCurrentPageBlocked =
    user.effectiveRole === "member" && matchesBlockedPagePattern(pathname, user.blockedPages);

  return (
    <div className="app-shell min-h-screen flex flex-col md:flex-row bg-slate-50">
      <Sidebar
        role={user.effectiveRole}
        displayName={displayName}
        displayEmail={displayEmail}
        hasFullName={Boolean(fullName)}
        initials={initials}
      />

      <MainContent isBlocked={isCurrentPageBlocked}>
        {!user.loaded && user.error && user.errorStatus !== 401 && (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 flex flex-wrap items-center justify-between gap-2">
            <span>Unable to load your workspace session ({user.error}).</span>
            <button
              type="button"
              onClick={() => void dispatch(fetchCurrentUser({ force: true }))}
              className="px-3 py-1 rounded-lg bg-white border border-red-200 text-red-700 font-medium hover:bg-red-100 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}
        {children}
      </MainContent>

      {user.mustChangePassword && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            noValidate
            autoComplete="off"
            onSubmit={async (e) => {
              e.preventDefault();
              setPwErr("");
              if (!curPw) {
                setPwErr("Temporary / current password is required.");
                return;
              }
              const pwCheck = validatePasswordComplexity(newPw);
              if (!pwCheck.valid) {
                setPwErr(pwCheck.error ?? PASSWORD_POLICY_MESSAGE);
                return;
              }
              setPwBusy(true);
              try {
                const res = await fetch("/api/user/password", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ currentPassword: curPw, newPassword: newPw }),
                });
                const d = await res.json();
                if (!res.ok) {
                  setPwErr(
                    typeof d.error === "string" ? d.error : "Failed to update password"
                  );
                } else {
                  dispatch(setMustChangePasswordAction(false));
                  setCurPw("");
                  setCurPwUnlocked(false);
                  setNewPw("");
                }
              } finally {
                setPwBusy(false);
              }
            }}
            className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <h2 className="text-lg font-semibold text-slate-900">Change temporary password</h2>
            <p className="text-xs text-slate-600">
              {PASSWORD_POLICY_MESSAGE}
            </p>
            {pwErr && <div className="p-2 text-xs bg-red-50 text-red-700 rounded">{pwErr}</div>}
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">
                Temporary / Current Password
              </label>
              <PasswordInput
                required
                name="manual_temp_password"
                autoComplete="one-time-code"
                readOnly={!curPwUnlocked}
                onFocus={() => setCurPwUnlocked(true)}
                onPointerDown={() => setCurPwUnlocked(true)}
                data-lpignore="true"
                data-1p-ignore="true"
                value={curPw}
                onChange={(e) => setCurPw(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">New Password</label>
              <PasswordInput
                required
                minLength={8}
                autoComplete="new-password"
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={pwBusy}
              className="w-full py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-md text-sm font-medium cursor-pointer disabled:opacity-50"
            >
              {pwBusy ? "Saving..." : "Update Password"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
