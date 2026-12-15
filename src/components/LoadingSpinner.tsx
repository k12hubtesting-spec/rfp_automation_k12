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

  const ringSize =
    size === "sm"
      ? "w-5 h-5 border-2"
      : size === "lg" || fullScreen || overlay
        ? "w-10 h-10 border-[3px]"
        : "w-7 h-7 border-[2.5px]";

  const content = (
    <div className="flex flex-col items-center justify-center gap-3">
      <div className="relative flex items-center justify-center">
        <div
          className={`${ringSize} rounded-full border-slate-200 border-t-sky-600 animate-spin`}
        />
      </div>
      {label && (
        <span className="text-xs font-semibold text-slate-600 tracking-wide">{label}</span>
      )}
    </div>
  );

  if (fullScreen) {
    const backdrop = (
      <div
        role="status"
        aria-live="polite"
        className={`!m-0 fixed inset-0 z-[75] w-screen h-dvh bg-slate-900/20 backdrop-blur-[2px] flex items-center justify-center p-4 overscroll-none touch-none select-none ${className}`}
      >
        <div className="bg-white/95 border border-slate-200/90 rounded-2xl shadow-xl px-8 py-6 min-w-[190px]">
          {content}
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
        className={`!m-0 absolute inset-0 z-20 bg-white/85 backdrop-blur-[2px] flex items-center justify-center p-6 ${className}`}
      >
        {content}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-col items-center justify-center py-6 text-slate-500 ${className}`}
    >
      {content}
    </div>
  );
}
