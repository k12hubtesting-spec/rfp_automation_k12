"use client";

import { useCallback, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

export const DEFAULT_SEARCH_DEBOUNCE_MS = 700;

export interface DebouncedSearchController {
  value: string;
  setValue: (next: string) => void;
  debouncedValue: string;
  isPending: boolean;
  flush: () => void;
  reset: () => void;
}

/**
 * Manages a controlled search input powered by `use-debounce` so rapid typing
 * does not fire intermediate API calls or reset pagination mid-word.
 */
export function useDebouncedSearch(options?: {
  delayMs?: number;
  onDebouncedChange?: () => void;
}): DebouncedSearchController {
  const delayMs = options?.delayMs ?? DEFAULT_SEARCH_DEBOUNCE_MS;
  const onDebouncedChangeRef = useRef(options?.onDebouncedChange);
  onDebouncedChangeRef.current = options?.onDebouncedChange;

  const [value, setRawValue] = useState("");
  const [debouncedValue, setDebouncedValue] = useState("");
  const debouncedRef = useRef("");

  const commitQuery = useCallback((trimmed: string) => {
    if (debouncedRef.current === trimmed) return;
    debouncedRef.current = trimmed;
    onDebouncedChangeRef.current?.();
    setDebouncedValue(trimmed);
  }, []);

  const scheduleCommit = useDebouncedCallback(commitQuery, delayMs);

  const setValue = useCallback(
    (next: string) => {
      setRawValue(next);
      const trimmed = next.trim();
      if (trimmed === debouncedRef.current) {
        scheduleCommit.cancel();
        return;
      }
      scheduleCommit(trimmed);
    },
    [scheduleCommit]
  );

  const flush = useCallback(() => {
    scheduleCommit.cancel();
    commitQuery(value.trim());
  }, [scheduleCommit, commitQuery, value]);

  const reset = useCallback(() => {
    scheduleCommit.cancel();
    setRawValue("");
    commitQuery("");
  }, [scheduleCommit, commitQuery]);

  return {
    value,
    setValue,
    debouncedValue,
    isPending: value.trim() !== debouncedValue,
    flush,
    reset,
  };
}
