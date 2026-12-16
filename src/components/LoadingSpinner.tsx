"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { acquireScrollLock } from "@/lib/scrollLock";

export function LoadingSpinner({
  label = "Loading...",
  size = "md",
  fullScreen = false,
  overlay = false,
  className = "",
}: {
  label?: string;
  size?: "sm" | "md" | "lg";
  fullScreen?: boolean;
  overlay?: boolean;
  className?: string;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!fullScreen) return;
    return acquireScrollLock();
  }, [fullScreen]);

  const outerDim =
    size === "sm"
      ? "w-6 h-6"
      : size === "lg" || fullScreen || overlay
        ? "w-12 h-12"
        : "w-9 h-9";

  const innerDim =
    size === "sm"
      ? "w-2 h-2"
      : size === "lg" || fullScreen || overlay
        ? "w-4 h-4"
        : "w-3 h-3";

  const spinner = (
    <div className="flex flex-col items-center justify-center gap-3.5">
      <div className={`relative flex items-center justify-center ${outerDim}`}>
        {/* Ambient soft glow */}
        <span className="absolute inset-0 rounded-full bg-gradient-to-tr from-sky-400/25 via-blue-500/20 to-indigo-500/25 blur-sm animate-pulse" />
        {/* Outer rotating gradient arc */}
        <span
          className="absolute inset-0 rounded-full animate-spin"
          style={{
            background:
              "conic-gradient(from 0deg, transparent 0deg, rgba(14, 165, 233, 0.2) 110deg, #0284c7 260deg, #4f46e5 340deg, transparent 360deg)",
            WebkitMask:
              "radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px))",
            mask: "radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px))",
          }}
        />
        {/* Inner counter-rotating subtle ring */}
        <span
          className="absolute inset-[5px] rounded-full border border-sky-200/70 border-b-indigo-500/70 animate-spin"
          style={{ animationDirection: "reverse", animationDuration: "1.4s" }}
        />
        {/* Pulsing core dot */}
        <span
          className={`${innerDim} rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 shadow-sm shadow-sky-500/40 animate-pulse`}
        />
      </div>
      {label && (
        <span className="text-xs font-semibold text-slate-700 tracking-wide">
          {label}
        </span>
      )}
    </div>
  );

  if (fullScreen) {
    const backdrop = (
      <div
        role="status"
        aria-live="polite"
        className={`!m-0 fixed inset-0 z-[75] w-screen h-dvh bg-slate-950/35 backdrop-blur-xs flex items-center justify-center p-4 overscroll-none touch-none select-none ${className}`}
      >
        <div className="bg-white/95 backdrop-blur-xl border border-slate-200/80 rounded-2xl shadow-2xl shadow-slate-950/15 px-8 py-6 min-w-[210px] flex flex-col items-center">
          {spinner}
        </div>
      </div>
    );
    return mounted && typeof document !== "undefined"
      ? createPortal(backdrop, document.body)
      : backdrop;
  }

  if (overlay) {
    return (
      <div
        role="status"
        aria-live="polite"
        className={`!m-0 absolute inset-0 z-20 bg-white/80 backdrop-blur-xs flex items-center justify-center p-6 rounded-2xl ${className}`}
      >
        <div className="bg-white/95 border border-slate-200/80 rounded-2xl shadow-lg px-6 py-5">
          {spinner}
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-col items-center justify-center py-8 text-slate-500 ${className}`}
    >
      {spinner}
    </div>
  );
}
