"use client";

import { useEffect, useRef } from "react";
import { FileSpreadsheet, Radio, ShieldCheck, Sparkles } from "lucide-react";

/**
 * High-contrast animated midnight SaaS background for the login screen featuring
 * interactive cursor spotlight, drifting sky/indigo aurora waves, glowing grid beams,
 * animated SVG telemetry flow lines, conic radar sweep, and floating status cards.
 */
export function LoginBackground() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let rafId: number | null = null;
    let nextX = 50;
    let nextY = 45;

    const applyPosition = () => {
      rafId = null;
      el.style.setProperty("--mx", `${nextX.toFixed(2)}%`);
      el.style.setProperty("--my", `${nextY.toFixed(2)}%`);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      nextX = (e.clientX / Math.max(window.innerWidth, 1)) * 100;
      nextY = (e.clientY / Math.max(window.innerHeight, 1)) * 100;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(applyPosition);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden select-none bg-[#050a17]"
      style={{ "--mx": "50%", "--my": "45%" } as React.CSSProperties}
    >
      {/* Base midnight radial depth */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 85% 70% at 50% 45%, rgba(14, 165, 233, 0.14), rgba(15, 23, 42, 0.72) 55%, #040814 100%)",
        }}
      />

      {/* Interactive cursor-tracking spotlight */}
      <div
        className="absolute inset-0 transition-opacity duration-300"
        style={{
          background:
            "radial-gradient(560px circle at var(--mx) var(--my), rgba(56, 189, 248, 0.18), rgba(99, 102, 241, 0.08) 40%, transparent 72%)",
        }}
      />

      {/* Drifting luminous aurora orbs */}
      <div className="login-aurora-a absolute -top-40 -left-32 w-[38rem] h-[38rem] rounded-full bg-gradient-to-br from-sky-500/30 via-cyan-400/20 to-transparent blur-3xl" />
      <div className="login-aurora-b absolute -bottom-44 -right-28 w-[42rem] h-[42rem] rounded-full bg-gradient-to-tl from-indigo-500/30 via-violet-500/20 to-transparent blur-3xl" />
      <div className="login-aurora-c absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[34rem] h-[34rem] rounded-full bg-gradient-to-tr from-blue-500/20 via-sky-400/15 to-indigo-400/20 blur-3xl" />

      {/* Crisp architectural grid with radial vignette */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(56, 189, 248, 0.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(56, 189, 248, 0.12) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
          maskImage: "radial-gradient(ellipse 80% 80% at 50% 50%, #000 35%, transparent 100%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 80% 80% at 50% 50%, #000 35%, transparent 100%)",
        }}
      />

      {/* Traveling neon light beams along grid lines */}
      <div className="absolute inset-x-0 top-[20%] h-px overflow-hidden">
        <div className="login-beam-x-1 w-72 h-full bg-gradient-to-r from-transparent via-sky-400 to-transparent shadow-[0_0_12px_#38bdf8]" />
      </div>
      <div className="absolute inset-x-0 top-[78%] h-px overflow-hidden">
        <div className="login-beam-x-2 w-80 h-full bg-gradient-to-r from-transparent via-indigo-400 to-transparent shadow-[0_0_12px_#818cf8]" />
      </div>
      <div className="absolute inset-y-0 left-[16%] w-px overflow-hidden">
        <div className="login-beam-y-1 h-56 w-full bg-gradient-to-b from-transparent via-cyan-400 to-transparent shadow-[0_0_12px_#22d3ee]" />
      </div>
      <div className="absolute inset-y-0 right-[16%] w-px overflow-hidden">
        <div className="login-beam-y-2 h-64 w-full bg-gradient-to-b from-transparent via-indigo-400 to-transparent shadow-[0_0_12px_#818cf8]" />
      </div>

      {/* Animated SVG telemetry streams connecting corner nodes to central hub */}
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="none"
        className="hidden lg:block absolute inset-0 w-full h-full opacity-55"
      >
        <defs>
          <linearGradient id="rfp-stream-sky" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.8" />
            <stop offset="100%" stopColor="#818cf8" stopOpacity="0.1" />
          </linearGradient>
          <linearGradient id="rfp-stream-indigo" x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#818cf8" stopOpacity="0.8" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.1" />
          </linearGradient>
        </defs>

        {/* Base faint curved network paths */}
        <path
          d="M 140 120 Q 420 180 720 450"
          fill="none"
          stroke="rgba(56, 189, 248, 0.14)"
          strokeWidth="1.25"
        />
        <path
          d="M 1300 130 Q 1020 190 720 450"
          fill="none"
          stroke="rgba(129, 140, 248, 0.14)"
          strokeWidth="1.25"
        />
        <path
          d="M 160 770 Q 430 690 720 450"
          fill="none"
          stroke="rgba(129, 140, 248, 0.14)"
          strokeWidth="1.25"
        />
        <path
          d="M 1290 760 Q 1010 680 720 450"
          fill="none"
          stroke="rgba(52, 211, 153, 0.14)"
          strokeWidth="1.25"
        />

        {/* Animated glowing data pulses along the paths */}
        <path
          d="M 140 120 Q 420 180 720 450"
          fill="none"
          stroke="url(#rfp-stream-sky)"
          strokeWidth="2"
          strokeDasharray="18 102"
          strokeLinecap="round"
          className="login-dash-flow"
        />
        <path
          d="M 1300 130 Q 1020 190 720 450"
          fill="none"
          stroke="url(#rfp-stream-indigo)"
          strokeWidth="2"
          strokeDasharray="16 104"
          strokeLinecap="round"
          className="login-dash-flow"
        />
        <path
          d="M 160 770 Q 430 690 720 450"
          fill="none"
          stroke="url(#rfp-stream-indigo)"
          strokeWidth="2"
          strokeDasharray="14 106"
          strokeLinecap="round"
          className="login-dash-flow-reverse"
        />
        <path
          d="M 1290 760 Q 1010 680 720 450"
          fill="none"
          stroke="url(#rfp-stream-sky)"
          strokeWidth="2"
          strokeDasharray="18 102"
          strokeLinecap="round"
          className="login-dash-flow-reverse"
        />
      </svg>

      {/* Concentric glowing signal rings, conic radar sweep & orbital beacon */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="relative w-[62rem] h-[62rem] flex items-center justify-center">
          <div
            className="login-radar-sweep absolute w-[44rem] h-[44rem] rounded-full opacity-25"
            style={{
              background:
                "conic-gradient(from 0deg, rgba(56, 189, 248, 0.35), rgba(99, 102, 241, 0.12) 45deg, transparent 105deg)",
              maskImage: "radial-gradient(circle, transparent 32%, #000 72%)",
              WebkitMaskImage: "radial-gradient(circle, transparent 32%, #000 72%)",
            }}
          />
          <div className="login-radar-ring-1 absolute w-[44rem] h-[44rem] rounded-full border border-sky-400/35" />
          <div className="login-radar-ring-2 absolute w-[44rem] h-[44rem] rounded-full border border-indigo-400/30" />
          <div className="login-orbit-spin absolute w-[58rem] h-[58rem] rounded-full border border-dashed border-sky-400/20">
            <span className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-sky-400 shadow-[0_0_14px_#38bdf8]" />
            <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-indigo-400 shadow-[0_0_14px_#818cf8]" />
            <span className="absolute top-1/2 -left-1 -translate-y-1/2 w-2 h-2 rounded-full bg-cyan-300 shadow-[0_0_10px_#67e8f9]" />
          </div>
        </div>
      </div>

      {/* Subtle floating light motes */}
      <span className="login-float-1 absolute top-[28%] left-[9%] w-2 h-2 rounded-full bg-sky-400/70 shadow-[0_0_12px_#38bdf8]" />
      <span className="login-float-2 absolute top-[62%] left-[12%] w-1.5 h-1.5 rounded-full bg-indigo-400/70 shadow-[0_0_10px_#818cf8]" />
      <span className="login-float-3 absolute top-[32%] right-[10%] w-2 h-2 rounded-full bg-cyan-300/70 shadow-[0_0_12px_#67e8f9]" />
      <span className="login-float-4 absolute bottom-[26%] right-[11%] w-1.5 h-1.5 rounded-full bg-sky-300/70 shadow-[0_0_10px_#7dd3fc]" />

      {/* Peripheral floating frosted-glass status cards */}
      <div className="hidden lg:flex login-float-1 absolute top-12 left-10 items-center gap-3 px-4 py-2.5 rounded-2xl bg-slate-900/75 backdrop-blur-md border border-sky-400/25 shadow-xl shadow-black/40">
        <span className="relative flex h-2.5 w-2.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-80" />
          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400" />
        </span>
        <div>
          <div className="text-[11px] font-semibold text-white">NC eVP &amp; PageCrawl</div>
          <div className="text-[10px] text-sky-300/80">Real-time webhook stream</div>
        </div>
      </div>

      <div className="hidden lg:flex login-float-2 absolute top-14 right-10 items-center gap-3 px-4 py-2.5 rounded-2xl bg-slate-900/75 backdrop-blur-md border border-indigo-400/25 shadow-xl shadow-black/40">
        <div className="w-7 h-7 rounded-xl bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-300">
          <Sparkles className="w-3.5 h-3.5" />
        </div>
        <div>
          <div className="text-[11px] font-semibold text-white">AI Solicitation Filter</div>
          <div className="text-[10px] text-slate-300/80">Noise &amp; duplicate guard</div>
        </div>
      </div>

      <div className="hidden lg:flex login-float-3 absolute bottom-12 left-12 items-center gap-3 px-4 py-2.5 rounded-2xl bg-slate-900/75 backdrop-blur-md border border-indigo-400/25 shadow-xl shadow-black/40">
        <div className="w-7 h-7 rounded-xl bg-indigo-500/15 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
          <Radio className="w-3.5 h-3.5" />
        </div>
        <div>
          <div className="text-[11px] font-semibold text-white">K-12 District Portals</div>
          <div className="text-[10px] text-slate-300/80">Automated change detection</div>
        </div>
      </div>

      <div className="hidden lg:flex login-float-4 absolute bottom-14 right-12 items-center gap-3 px-4 py-2.5 rounded-2xl bg-slate-900/75 backdrop-blur-md border border-emerald-400/25 shadow-xl shadow-black/40">
        <div className="w-7 h-7 rounded-xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-300">
          <FileSpreadsheet className="w-3.5 h-3.5" />
        </div>
        <div>
          <div className="text-[11px] font-semibold text-white">Team Sheet Rotation</div>
          <div className="text-[10px] text-slate-300/80">Instant assignment sync</div>
        </div>
      </div>

      {/* Bottom subtle horizon glow + security pill */}
      <div className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-sky-400/40 to-transparent" />
      <div className="hidden md:flex absolute bottom-5 left-1/2 -translate-x-1/2 items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-slate-900/75 backdrop-blur-md border border-white/10 text-[11px] font-medium text-slate-300 shadow-lg shadow-black/30">
        <ShieldCheck className="w-3.5 h-3.5 text-sky-400" />
        <span>Encrypted Session Auth &bull; RFP Central</span>
      </div>
    </div>
  );
}
