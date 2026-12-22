"use client";

import { useEffect, useRef, useState, Suspense } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, Lock, Mail, CheckCircle2, ArrowRight, ShieldCheck, Check } from "lucide-react";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { LoginBackground } from "@/components/LoginBackground";
import { PasswordInput } from "@/components/PasswordInput";
import { useToast } from "@/components/Toaster";
import { useAppDispatch } from "@/store/hooks";
import { clearUser, fetchCurrentUser } from "@/store/slices/userSlice";
import brandIcon from "@/assets/brand-icon.png";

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
  const cardRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  useEffect(() => {
    dispatch(clearUser());
  }, [dispatch]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  function handleCardPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "touch") return;
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      el.style.setProperty("--cx", `${x.toFixed(1)}px`);
      el.style.setProperty("--cy", `${y.toFixed(1)}px`);
    });
  }

  function handleCardPointerLeave() {
    const el = cardRef.current;
    if (!el) return;
    el.style.setProperty("--cx", "50%");
    el.style.setProperty("--cy", "30%");
  }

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
      const msg =
        res.error === "Configuration"
          ? "Server database connection failed while signing in. Check server configuration and try again."
          : "Invalid email or password (or rate limit exceeded).";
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
    <div className="relative min-h-screen flex items-center justify-center overflow-hidden p-4 sm:p-6">
      <LoginBackground />
      {loading && <LoadingSpinner fullScreen label="Signing in..." />}

      <div
        ref={cardRef}
        onPointerMove={handleCardPointerMove}
        onPointerLeave={handleCardPointerLeave}
        style={{ "--cx": "50%", "--cy": "30%" } as React.CSSProperties}
        className="login-card-enter group/card relative z-10 w-full max-w-4xl rounded-3xl p-[1.5px] bg-gradient-to-br from-sky-400/45 via-indigo-500/25 to-cyan-400/35 shadow-[0_28px_90px_-18px_rgba(14,165,233,0.42)] overflow-hidden"
      >
        {/* Interactive cursor-tracking luminous border spotlight */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-3xl opacity-0 group-hover/card:opacity-100 transition-opacity duration-300"
          style={{
            background:
              "radial-gradient(360px circle at var(--cx) var(--cy), rgba(56, 189, 248, 0.75), rgba(129, 140, 248, 0.35) 45%, transparent 72%)",
          }}
        />
        {/* Animated scanning top edge beam */}
        <div aria-hidden="true" className="pointer-events-none absolute top-0 inset-x-0 h-[1.5px] overflow-hidden">
          <div className="login-top-shimmer w-48 h-full bg-gradient-to-r from-transparent via-cyan-300 to-transparent" />
        </div>

        <div className="relative rounded-[22.5px] overflow-hidden grid grid-cols-1 md:grid-cols-5 bg-slate-950/95 backdrop-blur-2xl">
          {/* Interactive subtle inner glass reflection */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-0 group-hover/card:opacity-100 transition-opacity duration-300 z-10"
            style={{
              background:
                "radial-gradient(420px circle at var(--cx) var(--cy), rgba(56, 189, 248, 0.08), transparent 65%)",
            }}
          />

          {/* Brand Panel */}
          <div className="md:col-span-2 bg-gradient-to-b from-slate-950 via-[#080f22] to-slate-950 text-white p-8 flex flex-col justify-between gap-7 relative overflow-hidden">
            <div className="pointer-events-none absolute -top-24 -right-24 w-64 h-64 rounded-full bg-sky-500/20 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 -left-24 w-64 h-64 rounded-full bg-indigo-500/20 blur-3xl" />
            <div
              className="pointer-events-none absolute inset-0 opacity-25"
              style={{
                backgroundImage:
                  "radial-gradient(rgba(56, 189, 248, 0.25) 1px, transparent 1px)",
                backgroundSize: "20px 20px",
              }}
            />

            <div className="relative space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <img
                      src={brandIcon.src}
                      alt="RFP Central logo"
                      className="w-11 h-11 rounded-xl object-cover border border-sky-400/35 shadow-lg shadow-sky-500/30 shrink-0"
                    />
                    <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-emerald-400 ring-2 ring-slate-950" />
                  </div>
                  <div>
                    <div className="text-base font-bold tracking-tight text-white">RFP Central</div>
                    <div className="text-[11px] font-medium text-sky-300/90">
                      Procurement Workspace
                    </div>
                  </div>
                </div>
              </div>

              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-sky-500/10 border border-sky-400/25 text-[10px] font-semibold tracking-wide uppercase text-sky-300">
                <span className="inline-flex items-end gap-0.5 h-2.5" aria-hidden="true">
                  <span className="login-eq-1 w-0.5 h-2.5 rounded-full bg-emerald-400" />
                  <span className="login-eq-2 w-0.5 h-2.5 rounded-full bg-sky-400" />
                  <span className="login-eq-3 w-0.5 h-2.5 rounded-full bg-indigo-400" />
                </span>
                <span>Live Solicitation Radar</span>
              </div>

              <div className="space-y-2.5">
                <h2 className="text-xl font-bold leading-snug text-white">
                  Track K-12 &amp; Public Solicitations{" "}
                  <span className="bg-gradient-to-r from-sky-300 via-cyan-200 to-indigo-300 bg-clip-text text-transparent">
                    in Real Time
                  </span>
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Automated portal monitoring, AI solicitation filtering, and sheet assignments in one clean dashboard.
                </p>
              </div>
            </div>

            <div className="relative space-y-4">
              <ul className="space-y-2 text-xs text-slate-200">
                <li className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] hover:border-sky-400/30 transition-all duration-200 hover:translate-x-1">
                  <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Instant PageCrawl &amp; NC eVP change alerts</span>
                </li>
                <li className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] hover:border-indigo-400/30 transition-all duration-200 hover:translate-x-1">
                  <CheckCircle2 className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span>Smart noise &amp; duplicate filtering</span>
                </li>
                <li className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] hover:border-emerald-400/30 transition-all duration-200 hover:translate-x-1">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Automated team rotation &amp; Google Sheet sync</span>
                </li>
              </ul>

              <div className="pt-2.5 border-t border-white/10 flex items-center justify-between text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  Systems Operational
                </span>
                <span className="text-sky-300/80 font-medium">Auto-Sync Active</span>
              </div>
            </div>
          </div>

          {/* Dark Glass Form Panel with Staggered Kinetic Inputs */}
          <div className="md:col-span-3 p-7 sm:p-10 flex flex-col justify-center bg-slate-900/75 backdrop-blur-xl border-t md:border-t-0 md:border-l border-white/10 relative">
            <div className="pointer-events-none absolute top-0 right-0 w-48 h-48 bg-sky-500/10 blur-3xl rounded-full" />

            <div className="login-stagger-1 relative mb-6">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-sky-400/90 mb-1">
                Workspace Access
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-white">Sign in to Workspace</h1>
              <p className="text-xs text-slate-400 mt-1">
                Enter your email and password to access your RFP Central workspace.
              </p>
            </div>

            <form onSubmit={handleSubmit} noValidate className="relative space-y-4">
              {error && (
                <div className="p-3 text-xs font-medium text-rose-200 bg-rose-500/15 border border-rose-400/40 rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="login-stagger-2">
                <label htmlFor="login-email" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Email Address
                </label>
                <div className="relative group">
                  <Mail className="w-4 h-4 text-slate-400 group-focus-within:text-sky-400 transition-colors absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
                    className={`login-dark-input w-full pl-10 ${
                      isEmailValid ? "pr-9" : "pr-3.5"
                    } py-2.5 rounded-xl text-sm text-white placeholder:text-slate-500 border-2 transition-all focus:outline-none ${
                      fieldErrors.email
                        ? "border-rose-400/80 bg-rose-950/30 focus:border-rose-400 focus:ring-4 focus:ring-rose-500/20"
                        : "border-slate-700/90 bg-slate-950/85 hover:border-slate-500 focus:bg-slate-950 focus:border-sky-400 focus:ring-4 focus:ring-sky-500/20"
                    }`}
                  />
                  {isEmailValid && !fieldErrors.email && (
                    <span
                      aria-hidden="true"
                      className="absolute right-3 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center text-emerald-400"
                    >
                      <Check className="w-3 h-3" />
                    </span>
                  )}
                </div>
                {fieldErrors.email && (
                  <p className="text-[11px] font-medium text-rose-300 mt-1">{fieldErrors.email}</p>
                )}
              </div>

              <div className="login-stagger-3">
                <label htmlFor="login-password" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Password
                </label>
                <div className="relative group">
                  <Lock className="w-4 h-4 text-slate-400 group-focus-within:text-sky-400 transition-colors absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                  <PasswordInput
                    id="login-password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
                    }}
                    placeholder="Enter your password"
                    toggleButtonClassName="text-slate-400 hover:text-sky-300"
                    className={`login-dark-input w-full pl-10 py-2.5 rounded-xl text-sm text-white placeholder:text-slate-500 border-2 transition-all focus:outline-none ${
                      fieldErrors.password
                        ? "border-rose-400/80 bg-rose-950/30 focus:border-rose-400 focus:ring-4 focus:ring-rose-500/20"
                        : "border-slate-700/90 bg-slate-950/85 hover:border-slate-500 focus:bg-slate-950 focus:border-sky-400 focus:ring-4 focus:ring-sky-500/20"
                    }`}
                  />
                </div>
                {fieldErrors.password && (
                  <p className="text-[11px] font-medium text-rose-300 mt-1">{fieldErrors.password}</p>
                )}
              </div>

              <div className="login-stagger-4 pt-2 space-y-4">
                <button
                  type="submit"
                  disabled={loading}
                  className="group relative overflow-hidden w-full py-2.5 px-4 inline-flex items-center justify-center gap-2 bg-gradient-to-r from-sky-500 via-blue-600 to-indigo-600 hover:from-sky-400 hover:via-blue-500 hover:to-indigo-500 active:scale-[0.99] disabled:opacity-50 text-white font-semibold text-sm rounded-xl border border-sky-300/30 shadow-lg shadow-sky-500/25 hover:shadow-sky-400/45 transition-all cursor-pointer"
                >
                  <span
                    aria-hidden="true"
                    className="login-btn-sheen pointer-events-none absolute inset-y-0 left-0 w-24 -skew-x-12 bg-gradient-to-r from-transparent via-white/25 to-transparent"
                  />
                  <span className="relative">{loading ? "Signing in..." : "Sign In"}</span>
                  <ArrowRight className="relative w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                </button>

                <div className="pt-3 border-t border-white/10 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-sky-400" />
                    Encrypted JWT Session
                  </span>
                  <span className="text-slate-500">K-12 Procurement Hub</span>
                </div>
              </div>
            </form>
          </div>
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
