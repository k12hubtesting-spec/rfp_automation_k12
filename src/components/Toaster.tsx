"use client";

import { useCallback, useEffect } from "react";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { dismissToast, pushToast, type ToastItem } from "@/store/slices/toastSlice";

function ToastCard({ item, onClose }: { item: ToastItem; onClose: (id: string) => void }) {
  useEffect(() => {
    const ms = item.durationMs ?? 3800;
    if (ms <= 0) return;
    const timer = setTimeout(() => onClose(item.id), ms);
    return () => clearTimeout(timer);
  }, [item.id, item.durationMs, onClose]);

  const styles =
    item.variant === "success"
      ? {
          wrap: "bg-white border-emerald-200 text-slate-900 shadow-lg shadow-emerald-950/5",
          bar: "bg-emerald-500",
          icon: <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />,
        }
      : item.variant === "error"
        ? {
            wrap: "bg-white border-rose-200 text-slate-900 shadow-lg shadow-rose-950/5",
            bar: "bg-rose-500",
            icon: <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />,
          }
        : {
            wrap: "bg-white border-sky-200 text-slate-900 shadow-lg shadow-sky-950/5",
            bar: "bg-sky-500",
            icon: <Info className="w-4 h-4 text-sky-600 shrink-0" />,
          };

  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-auto relative overflow-hidden rounded-xl border px-3.5 py-3 pr-9 flex items-start gap-2.5 text-sm transition-all ${styles.wrap}`}
    >
      <div className={`absolute left-0 top-0 bottom-0 w-1 ${styles.bar}`} />
      <div className="mt-0.5 pl-1">{styles.icon}</div>
      <div className="text-xs font-medium leading-relaxed text-slate-800">{item.message}</div>
      <button
        type="button"
        onClick={() => onClose(item.id)}
        aria-label="Dismiss notification"
        className="absolute right-2.5 top-2.5 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export function Toaster() {
  const dispatch = useAppDispatch();
  const items = useAppSelector((s) => s.toast.items);

  const handleClose = useCallback(
    (id: string) => {
      dispatch(dismissToast(id));
    },
    [dispatch]
  );

  if (items.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-[80] flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm pointer-events-none">
      {items.map((item) => (
        <ToastCard key={item.id} item={item} onClose={handleClose} />
      ))}
    </div>
  );
}

export function useToast() {
  const dispatch = useAppDispatch();
  return {
    success: useCallback(
      (message: string) => {
        dispatch(pushToast({ variant: "success", message }));
      },
      [dispatch]
    ),
    error: useCallback(
      (message: string) => {
        dispatch(pushToast({ variant: "error", message, durationMs: 5000 }));
      },
      [dispatch]
    ),
    info: useCallback(
      (message: string) => {
        dispatch(pushToast({ variant: "info", message }));
      },
      [dispatch]
    ),
  };
}
