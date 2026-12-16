"use client";

import { Loader2, Search, X } from "lucide-react";

export interface SearchInputProps {
  value: string;
  onChange: (next: string) => void;
  onClear?: () => void;
  onSubmit?: () => void;
  isPending?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  inputClassName?: string;
}

/**
 * Shared debounced-ready search input with clear button, Enter-to-flush, and
 * subtle pending indicator while typing settles.
 */
export function SearchInput({
  value,
  onChange,
  onClear,
  onSubmit,
  isPending = false,
  placeholder = "Search...",
  ariaLabel,
  className = "",
  inputClassName = "",
}: SearchInputProps) {
  const showClear = value.length > 0;

  return (
    <div className={`relative ${className}`}>
      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
      <input
        type="text"
        value={value}
        aria-label={ariaLabel ?? placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit?.();
          } else if (e.key === "Escape" && showClear) {
            e.preventDefault();
            if (onClear) {
              onClear();
            } else {
              onChange("");
            }
          }
        }}
        placeholder={placeholder}
        className={`w-full h-9 pl-9 ${
          showClear || isPending ? "pr-9" : "pr-3"
        } border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 ${inputClassName}`}
      />
      {isPending ? (
        <span
          className="absolute right-2.5 top-2.5 text-sky-500 pointer-events-none"
          title="Typing..."
          aria-hidden="true"
        >
          <Loader2 className="w-4 h-4 animate-spin" />
        </span>
      ) : showClear ? (
        <button
          type="button"
          onClick={() => {
            if (onClear) {
              onClear();
            } else {
              onChange("");
            }
          }}
          title="Clear search"
          aria-label="Clear search"
          className="absolute right-2 top-1.5 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      ) : null}
    </div>
  );
}
