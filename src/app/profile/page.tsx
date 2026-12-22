"use client";

import { useEffect, useState } from "react";
import { User, ShieldCheck, CheckCircle2, AlertCircle } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageHeader";
import { PasswordInput } from "@/components/PasswordInput";
import { ProfileSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/Toaster";
import {
  validatePasswordComplexity,
  validateProfileFields,
  type ProfileFieldErrors,
} from "@/lib/validation/account";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  fetchCurrentUser,
  shouldAutoFetchCurrentUser,
  setMustChangePassword as setMustChangePasswordAction,
  updateUserProfile,
} from "@/store/slices/userSlice";

interface PasswordFieldErrors {
  currentPassword?: string;
  newPassword?: string;
  confirmPassword?: string;
}

export default function ProfilePage() {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const user = useAppSelector((s) => s.user);
  const [firstName, setFirstName] = useState(user.firstName);
  const [middleName, setMiddleName] = useState(user.middleName);
  const [lastName, setLastName] = useState(user.lastName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileFieldErrors, setProfileFieldErrors] = useState<ProfileFieldErrors>({});
  const [profileMsg, setProfileMsg] = useState("");
  const [profileErr, setProfileErr] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [curPwUnlocked, setCurPwUnlocked] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPw, setSavingPw] = useState(false);
  const [pwFieldErrors, setPwFieldErrors] = useState<PasswordFieldErrors>({});
  const [pwMsg, setPwMsg] = useState("");
  const [pwErr, setPwErr] = useState("");

  useEffect(() => {
    if (shouldAutoFetchCurrentUser(user)) {
      void dispatch(fetchCurrentUser());
    }
  }, [dispatch, user.loaded, user.loading, user.error]);

  useEffect(() => {
    if (user.loaded) {
      setFirstName(user.firstName);
      setMiddleName(user.middleName);
      setLastName(user.lastName);
    }
  }, [user.loaded, user.firstName, user.middleName, user.lastName]);

  const email = user.email;
  const role = user.role;
  const loading = !user.loaded && !user.error;

  const displayName =
    [firstName, middleName, lastName].filter((s) => s.trim().length > 0).join(" ") ||
    email ||
    "Account";
  const initials =
    ((firstName?.[0] ?? "") + (lastName?.[0] ?? "")).toUpperCase() ||
    (email?.[0] ?? "U").toUpperCase();

  const pwAnalysis = validatePasswordComplexity(newPassword);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileMsg("");
    setProfileErr("");

    const validation = validateProfileFields({ firstName, middleName, lastName });
    setProfileFieldErrors(validation.errors);
    if (!validation.valid) {
      setProfileErr("Please fill in all required profile fields.");
      return;
    }

    setSavingProfile(true);
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.trimmed),
      });
      const d = await res.json();
      if (!res.ok) {
        const msg =
          typeof d.error === "string" ? d.error : "Failed to update profile";
        setProfileErr(msg);
        toast.error(msg);
      } else {
        if (d.user) {
          dispatch(updateUserProfile(d.user));
        } else {
          dispatch(updateUserProfile(validation.trimmed));
        }
        setProfileMsg("Profile updated.");
        toast.success("Profile updated.");
      }
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    setPwMsg("");
    setPwErr("");

    const nextPwErrors: PasswordFieldErrors = {};
    if (!currentPassword) {
      nextPwErrors.currentPassword = "Current password is required.";
    }
    const complexity = validatePasswordComplexity(newPassword);
    if (!newPassword) {
      nextPwErrors.newPassword = "New password is required.";
    } else if (!complexity.valid && complexity.error) {
      nextPwErrors.newPassword = complexity.error;
    }
    if (!confirmPassword) {
      nextPwErrors.confirmPassword = "Please confirm your new password.";
    } else if (newPassword !== confirmPassword) {
      nextPwErrors.confirmPassword = "New password and confirm password do not match.";
    }

    setPwFieldErrors(nextPwErrors);
    if (Object.keys(nextPwErrors).length > 0) {
      setPwErr(
        nextPwErrors.currentPassword ||
          nextPwErrors.newPassword ||
          nextPwErrors.confirmPassword ||
          "Please fix the highlighted password errors."
      );
      return;
    }

    setSavingPw(true);
    try {
      const res = await fetch("/api/user/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const d = await res.json();
      if (!res.ok) {
        const msg =
          typeof d.error === "string" ? d.error : "Failed to reset password";
        setPwErr(msg);
        if (
          d.field === "currentPassword" ||
          msg.toLowerCase().includes("current password")
        ) {
          setPwFieldErrors((prev) => ({ ...prev, currentPassword: msg }));
        }
        toast.error(msg);
      } else {
        dispatch(setMustChangePasswordAction(false));
        setPwMsg("Password updated.");
        toast.success("Password updated.");
        setCurrentPassword("");
        setCurPwUnlocked(false);
        setNewPassword("");
        setConfirmPassword("");
        setPwFieldErrors({});
      }
    } finally {
      setSavingPw(false);
    }
  }

  return (
    <AppShell>
      <div className="max-w-3xl space-y-6">
        <PageHeader
          icon={User}
          title="Profile Settings"
          badge={role ? `${role.charAt(0).toUpperCase()}${role.slice(1)}` : undefined}
          subtitle="Manage your workspace identity and account password."
        />

        {loading ? (
          <ProfileSkeleton />
        ) : (
          <>
            <div className="bg-gradient-to-br from-white via-slate-50/40 to-sky-50/40 p-5 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-sky-500 to-indigo-600 text-white font-bold text-lg flex items-center justify-center shadow-sm shrink-0">
                  {initials}
                </div>
                <div className="min-w-0">
                  <div className="text-lg font-bold text-slate-900 truncate">{displayName}</div>
                  <div className="text-xs text-slate-500 truncate">{email}</div>
                </div>
              </div>
              <span
                className={`px-3 py-1 rounded-full text-xs font-semibold border capitalize ${
                  role === "admin"
                    ? "bg-indigo-50 text-indigo-800 border-indigo-200"
                    : "bg-slate-100 text-slate-700 border-slate-200"
                }`}
              >
                {role} Access
              </span>
            </div>

            <form
              onSubmit={handleSaveProfile}
              noValidate
              className="bg-white p-6 rounded-2xl border border-slate-200/90 shadow-xs space-y-4"
            >
              <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
                <User className="w-4 h-4 text-sky-600" />
                <h2 className="font-semibold text-sm text-slate-900">Personal Information</h2>
              </div>

              {profileErr && (
                <div className="p-3 text-xs bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{profileErr}</span>
                </div>
              )}
              {profileMsg && (
                <div className="p-3 text-xs bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{profileMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-sm">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email (read-only)
                  </label>
                  <input
                    type="email"
                    value={email}
                    disabled
                    readOnly
                    className="w-full px-3.5 py-2 border border-slate-200 bg-slate-100/80 text-slate-600 rounded-xl cursor-not-allowed text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    First Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={firstName}
                    onChange={(e) => {
                      setFirstName(e.target.value);
                      if (profileFieldErrors.firstName) {
                        setProfileFieldErrors((p) => ({ ...p, firstName: undefined }));
                      }
                    }}
                    placeholder="First name"
                    className={`w-full px-3.5 py-2 border-2 rounded-xl text-sm focus:outline-none transition-colors ${
                      profileFieldErrors.firstName
                        ? "border-red-400 bg-red-50/30 focus:border-red-500"
                        : "border-slate-300 bg-white focus:border-sky-600 focus:ring-2 focus:ring-sky-500/20"
                    }`}
                  />
                  {profileFieldErrors.firstName && (
                    <p className="text-[11px] font-medium text-red-600 mt-1">
                      {profileFieldErrors.firstName}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Middle Name
                  </label>
                  <input
                    type="text"
                    value={middleName}
                    onChange={(e) => {
                      setMiddleName(e.target.value);
                      if (profileFieldErrors.middleName) {
                        setProfileFieldErrors((p) => ({ ...p, middleName: undefined }));
                      }
                    }}
                    placeholder="Middle name (optional)"
                    className={`w-full px-3.5 py-2 border-2 rounded-xl text-sm focus:outline-none transition-colors ${
                      profileFieldErrors.middleName
                        ? "border-red-400 bg-red-50/30 focus:border-red-500"
                        : "border-slate-300 bg-white focus:border-sky-600 focus:ring-2 focus:ring-sky-500/20"
                    }`}
                  />
                  {profileFieldErrors.middleName && (
                    <p className="text-[11px] font-medium text-red-600 mt-1">
                      {profileFieldErrors.middleName}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Last Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={lastName}
                    onChange={(e) => {
                      setLastName(e.target.value);
                      if (profileFieldErrors.lastName) {
                        setProfileFieldErrors((p) => ({ ...p, lastName: undefined }));
                      }
                    }}
                    placeholder="Last name"
                    className={`w-full px-3.5 py-2 border-2 rounded-xl text-sm focus:outline-none transition-colors ${
                      profileFieldErrors.lastName
                        ? "border-red-400 bg-red-50/30 focus:border-red-500"
                        : "border-slate-300 bg-white focus:border-sky-600 focus:ring-2 focus:ring-sky-500/20"
                    }`}
                  />
                  {profileFieldErrors.lastName && (
                    <p className="text-[11px] font-medium text-red-600 mt-1">
                      {profileFieldErrors.lastName}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Workspace Role
                  </label>
                  <input
                    type="text"
                    value={role}
                    disabled
                    readOnly
                    className="w-full px-3.5 py-2 border border-slate-200 bg-slate-100/80 text-slate-600 rounded-xl capitalize cursor-not-allowed text-sm"
                  />
                </div>
              </div>

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-4 py-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl shadow-xs cursor-pointer transition-colors"
                >
                  {savingProfile ? "Saving..." : "Save Profile"}
                </button>
              </div>
            </form>

            <form
              onSubmit={handleResetPassword}
              noValidate
              autoComplete="off"
              className="bg-white p-6 rounded-2xl border border-slate-200/90 shadow-xs space-y-4"
            >
              <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
                <ShieldCheck className="w-4 h-4 text-slate-700" />
                <h2 className="font-semibold text-sm text-slate-900">Security &amp; Password</h2>
              </div>

              {pwErr && (
                <div className="p-3 text-xs bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{pwErr}</span>
                </div>
              )}
              {pwMsg && (
                <div className="p-3 text-xs bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{pwMsg}</span>
                </div>
              )}

              <div className="space-y-3.5 text-sm">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Current Password <span className="text-red-500">*</span>
                  </label>
                  <PasswordInput
                    name="manual_current_password"
                    autoComplete="one-time-code"
                    readOnly={!curPwUnlocked}
                    onFocus={() => setCurPwUnlocked(true)}
                    onPointerDown={() => setCurPwUnlocked(true)}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    value={currentPassword}
                    onChange={(e) => {
                      setCurrentPassword(e.target.value);
                      if (pwFieldErrors.currentPassword) {
                        setPwFieldErrors((p) => ({ ...p, currentPassword: undefined }));
                      }
                    }}
                    placeholder="Enter current password"
                    className={`w-full px-3.5 py-2 border-2 rounded-xl text-sm focus:outline-none transition-colors ${
                      pwFieldErrors.currentPassword
                        ? "border-red-400 bg-red-50/30 focus:border-red-500"
                        : "border-slate-300 bg-white focus:border-sky-600 focus:ring-2 focus:ring-sky-500/20"
                    }`}
                  />
                  {pwFieldErrors.currentPassword && (
                    <p className="text-[11px] font-medium text-red-600 mt-1">
                      {pwFieldErrors.currentPassword}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      New Password <span className="text-red-500">*</span>
                    </label>
                    <PasswordInput
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (pwFieldErrors.newPassword) {
                          setPwFieldErrors((p) => ({ ...p, newPassword: undefined }));
                        }
                      }}
                      placeholder="Min 8 chars, 1 uppercase, 1 special"
                      className={`w-full px-3.5 py-2 border-2 rounded-xl text-sm focus:outline-none transition-colors ${
                        pwFieldErrors.newPassword
                          ? "border-red-400 bg-red-50/30 focus:border-red-500"
                          : "border-slate-300 bg-white focus:border-sky-600 focus:ring-2 focus:ring-sky-500/20"
                      }`}
                    />
                    {pwFieldErrors.newPassword && (
                      <p className="text-[11px] font-medium text-red-600 mt-1">
                        {pwFieldErrors.newPassword}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Confirm New Password <span className="text-red-500">*</span>
                    </label>
                    <PasswordInput
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (pwFieldErrors.confirmPassword) {
                          setPwFieldErrors((p) => ({ ...p, confirmPassword: undefined }));
                        }
                      }}
                      placeholder="Re-enter new password"
                      className={`w-full px-3.5 py-2 border-2 rounded-xl text-sm focus:outline-none transition-colors ${
                        pwFieldErrors.confirmPassword
                          ? "border-red-400 bg-red-50/30 focus:border-red-500"
                          : "border-slate-300 bg-white focus:border-sky-600 focus:ring-2 focus:ring-sky-500/20"
                      }`}
                    />
                    {pwFieldErrors.confirmPassword && (
                      <p className="text-[11px] font-medium text-red-600 mt-1">
                        {pwFieldErrors.confirmPassword}
                      </p>
                    )}
                  </div>
                </div>

                {/* Live Password Policy Checklist */}
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/90 flex flex-wrap gap-3 text-[11px]">
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      pwAnalysis.checks.minLength ? "text-emerald-700" : "text-slate-500"
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Min 8 characters
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      pwAnalysis.checks.hasUppercase ? "text-emerald-700" : "text-slate-500"
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    1 uppercase letter (A-Z)
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      pwAnalysis.checks.hasSpecialChar ? "text-emerald-700" : "text-slate-500"
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    1 special character (!@#$...)
                  </span>
                </div>
              </div>

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={savingPw}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl shadow-xs cursor-pointer transition-colors"
                >
                  {savingPw ? "Updating..." : "Update Password"}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </AppShell>
  );
}
