"use client";

import { useState, Suspense } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, Lock, Mail, CheckCircle2, ArrowRight } from "lucide-react";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { PasswordInput } from "@/components/PasswordInput";
import { useToast } from "@/components/Toaster";
import { useAppDispatch } from "@/store/hooks";
import { fetchCurrentUser } from "@/store/slices/userSlice";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const dispatch = useAppDispatch();
  const toast = useToast();
  const callbackUrl = searchParams.get("callbackUrl") || "/";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    const trimmedEmail = email.trim();
    const nextFieldErrors: { email?: string; password?: string } = {};
    if (!trimmedEmail) {
      nextFieldErrors.email = "Email address is required.";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      nextFieldErrors.email = "Please enter a valid email address.";
    }
    if (!password) {
      nextFieldErrors.password = "Password is required.";
    }
    setFieldErrors(nextFieldErrors);
    if (Object.keys(nextFieldErrors).length > 0) return;

    setLoading(true);

    const res = await signIn("credentials", {
      email: trimmedEmail,
      password,
      redirect: false,
      callbackUrl,
    });

    if (res?.error) {
      setLoading(false);
      const msg = "Invalid email or password (or rate limit exceeded).";
      setError(msg);
      toast.error(msg);
      return;
    }

    await dispatch(fetchCurrentUser({ force: true })).catch(() => null);
    setLoading(false);
    toast.success("Signed in successfully.");
    router.push(callbackUrl);
    router.refresh();
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-100 via-slate-50 to-sky-100/70 p-4 sm:p-6">
      {loading && <LoadingSpinner fullScreen label="Signing in..." />}

      <div className="w-full max-w-4xl bg-white rounded-3xl shadow-xl shadow-slate-300/60 border border-slate-200/90 overflow-hidden grid grid-cols-1 md:grid-cols-5">
        {/* Brand Panel matching Sidebar */}
        <div className="md:col-span-2 bg-slate-950 text-white p-8 flex flex-col justify-between gap-8 relative overflow-hidden">
          <div className="pointer-events-none absolute -top-20 -right-20 w-56 h-56 rounded-full bg-sky-500/15 blur-2xl" />
          <div className="pointer-events-none absolute -bottom-20 -left-20 w-56 h-56 rounded-full bg-indigo-500/15 blur-2xl" />

          <div className="relative space-y-6">
            <div className="flex items-center gap-3">
              <img
                src="/brand-icon.png?v=2"
                alt="RFP Central logo"
                className="w-10 h-10 rounded-xl object-cover border border-sky-400/25 shadow-lg shadow-sky-500/25 shrink-0"
              />
              <div>
                <div className="text-base font-bold tracking-tight text-white">RFP Central</div>
                <div className="text-[11px] font-medium text-sky-300/90">
                  Procurement Workspace
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <h2 className="text-xl font-bold leading-snug text-white">
                Track K-12 &amp; Public Solicitations in Real Time
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Automated portal monitoring, AI solicitation filtering, and sheet assignments in one clean dashboard.
              </p>
            </div>
          </div>

          <ul className="relative space-y-2.5 text-xs text-slate-300">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
              <span>Instant PageCrawl &amp; NC eVP change alerts</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
              <span>Smart noise &amp; duplicate filtering</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
              <span>Automated team rotation &amp; Google Sheet sync</span>
            </li>
          </ul>
        </div>

        {/* Form Panel with High-Contrast Input Boxes */}
        <div className="md:col-span-3 p-7 sm:p-10 flex flex-col justify-center bg-white">
          <div className="mb-6">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Sign in to Workspace</h1>
            <p className="text-xs text-slate-500 mt-1">
              Enter your email and password to access your RFP Central workspace.
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {error && (
              <div className="p-3 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label htmlFor="login-email" className="block text-xs font-semibold text-slate-800 mb-1.5">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
                  }}
                  placeholder="name@company.com"
                  className={`w-full pl-10 pr-3.5 py-2.5 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 border-2 transition-colors focus:outline-none ${
                    fieldErrors.email
                      ? "border-red-400 bg-red-50/30 focus:border-red-500 focus:ring-4 focus:ring-red-500/10"
                      : "border-slate-300 bg-slate-50/70 hover:border-slate-400 focus:bg-white focus:border-sky-600 focus:ring-4 focus:ring-sky-500/15"
                  }`}
                />
              </div>
              {fieldErrors.email && (
                <p className="text-[11px] font-medium text-red-600 mt-1">{fieldErrors.email}</p>
              )}
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-semibold text-slate-800 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                <PasswordInput
                  id="login-password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
                  }}
                  placeholder="Enter your password"
                  className={`w-full pl-10 py-2.5 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 border-2 transition-colors focus:outline-none ${
                    fieldErrors.password
                      ? "border-red-400 bg-red-50/30 focus:border-red-500 focus:ring-4 focus:ring-red-500/10"
                      : "border-slate-300 bg-slate-50/70 hover:border-slate-400 focus:bg-white focus:border-sky-600 focus:ring-4 focus:ring-sky-500/15"
                  }`}
                />
              </div>
              {fieldErrors.password && (
                <p className="text-[11px] font-medium text-red-600 mt-1">{fieldErrors.password}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 mt-2 inline-flex items-center justify-center gap-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-semibold text-sm rounded-xl shadow-sm shadow-sky-600/20 transition-all cursor-pointer"
            >
              <span>{loading ? "Signing in..." : "Sign In"}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoadingSpinner fullScreen label="Loading login..." />}>
      <LoginForm />
    </Suspense>
  );
}
