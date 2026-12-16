"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { PasswordInput } from "@/components/PasswordInput";
import { useToast } from "@/components/Toaster";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  fetchCurrentUser,
  setMustChangePassword as setMustChangePasswordAction,
  updateUserProfile,
} from "@/store/slices/userSlice";

export default function ProfilePage() {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const user = useAppSelector((s) => s.user);
  const [firstName, setFirstName] = useState(user.firstName);
  const [middleName, setMiddleName] = useState(user.middleName);
  const [lastName, setLastName] = useState(user.lastName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState("");
  const [profileErr, setProfileErr] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPw, setSavingPw] = useState(false);
  const [pwMsg, setPwMsg] = useState("");
  const [pwErr, setPwErr] = useState("");

  useEffect(() => {
    if (!user.loaded && !user.loading) {
      void dispatch(fetchCurrentUser());
    }
  }, [dispatch, user.loaded, user.loading]);

  useEffect(() => {
    if (user.loaded) {
      setFirstName(user.firstName);
      setMiddleName(user.middleName);
      setLastName(user.lastName);
    }
  }, [user.loaded, user.firstName, user.middleName, user.lastName]);

  const email = user.email;
  const role = user.role;
  const loading = !user.loaded;

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMsg("");
    setProfileErr("");
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstName, middleName, lastName }),
      });
      const d = await res.json();
      if (!res.ok) {
        const msg = d.error || "Failed to update profile";
        setProfileErr(msg);
        toast.error(msg);
      } else {
        if (d.user) {
          dispatch(updateUserProfile(d.user));
        } else {
          dispatch(updateUserProfile({ firstName, middleName, lastName }));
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
    if (newPassword !== confirmPassword) {
      setPwErr("New password and confirm password do not match.");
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
        const msg = d.error || "Failed to reset password";
        setPwErr(msg);
        toast.error(msg);
      } else {
        dispatch(setMustChangePasswordAction(false));
        setPwMsg("Password updated.");
        toast.success("Password updated.");
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
      }
    } finally {
      setSavingPw(false);
    }
  }

  return (
    <AppShell>
      <div className="max-w-2xl space-y-6">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Profile</h1>

        {loading ? (
          <LoadingSpinner fullScreen label="Loading profile..." />
        ) : (
          <>
            <form
              onSubmit={handleSaveProfile}
              className="bg-white p-6 rounded-2xl border border-slate-200/90 shadow-xs space-y-4"
            >
              <h2 className="font-semibold text-slate-900">Personal Information</h2>
              {profileErr && (
                <div className="p-2.5 text-xs bg-red-50 border border-red-200 text-red-700 rounded">
                  {profileErr}
                </div>
              )}
              {profileMsg && (
                <div className="p-2.5 text-xs bg-emerald-50 border border-emerald-200 text-emerald-800 rounded">
                  {profileMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Email (read-only)
                  </label>
                  <input
                    type="email"
                    value={email}
                    disabled
                    readOnly
                    className="w-full px-3 py-2 border border-slate-200 bg-slate-100 text-slate-600 rounded-lg cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    First Name
                  </label>
                  <input
                    type="text"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="First name"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Middle Name
                  </label>
                  <input
                    type="text"
                    value={middleName}
                    onChange={(e) => setMiddleName(e.target.value)}
                    placeholder="Middle name (optional)"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Last Name
                  </label>
                  <input
                    type="text"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Last name"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Role
                  </label>
                  <input
                    type="text"
                    value={role}
                    disabled
                    readOnly
                    className="w-full px-3 py-2 border border-slate-200 bg-slate-100 text-slate-600 rounded-lg capitalize cursor-not-allowed"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg shadow-xs cursor-pointer"
              >
                {savingProfile ? "Saving..." : "Save Profile"}
              </button>
            </form>

            <form
              onSubmit={handleResetPassword}
              className="bg-white p-6 rounded-2xl border border-slate-200/90 shadow-xs space-y-4"
            >
              <h2 className="font-semibold text-slate-900">Reset Password</h2>
              {pwErr && (
                <div className="p-2.5 text-xs bg-red-50 border border-red-200 text-red-700 rounded">
                  {pwErr}
                </div>
              )}
              {pwMsg && (
                <div className="p-2.5 text-xs bg-emerald-50 border border-emerald-200 text-emerald-800 rounded">
                  {pwMsg}
                </div>
              )}

              <div className="space-y-3 text-sm">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Current Password
                  </label>
                  <PasswordInput
                    required
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    New Password (min 8 characters)
                  </label>
                  <PasswordInput
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Confirm New Password
                  </label>
                  <PasswordInput
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingPw}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white text-sm font-medium rounded-lg shadow-xs cursor-pointer"
              >
                {savingPw ? "Updating..." : "Update Password"}
              </button>
            </form>
          </>
        )}
      </div>
    </AppShell>
  );
}
