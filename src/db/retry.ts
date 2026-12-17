import type { Pool } from "pg";
import * as dbMod from "@/db";
import type { AppDb } from "@/db";

const TRANSIENT_DB_ERROR_RE =
  /timeout|econnreset|etimedout|epipe|enotfound|eai_again|connection terminated|socket hang up|cannot use a pool after calling end|terminating connection/i;

const TRANSIENT_PG_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "08001",
  "08004",
  "08006",
  "57P01",
  "57P02",
  "57P03",
]);

export function isTransientDbError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string; cause?: unknown };
  const code = String(e.code ?? "").toUpperCase();
  if (TRANSIENT_PG_CODES.has(code)) {
    return true;
  }
  if (TRANSIENT_DB_ERROR_RE.test(String(e.message ?? ""))) return true;
  if (e.cause && e.cause !== err) return isTransientDbError(e.cause);
  return false;
}

function tryGetCurrentPool(mod: Record<string, unknown>): Pool | undefined {
  try {
    return typeof mod.getCurrentPool === "function"
      ? (mod.getCurrentPool as () => Pool | undefined)()
      : undefined;
  } catch {
    return undefined;
  }
}

function tryResetPool(mod: Record<string, unknown>, poolAtStart: Pool | undefined): void {
  try {
    if (typeof mod.resetPool === "function") {
      (mod.resetPool as (expected?: Pool) => void)(poolAtStart);
    }
  } catch {
    // Minimal @/db mocks in unit tests may omit resetPool
  }
}

/**
 * Retries an idempotent DB operation after a transient connection failure.
 * Always passes a freshly resolved Drizzle `db` instance on every attempt so retries
 * never reuse a stale or retired pool instance.
 */
export async function withDbRetry<T>(
  fn: (db: AppDb) => Promise<T>,
  options: { maxRetries?: number; retryDelayMs?: number } = {}
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 1);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 50);

  let attempt = 0;
  while (true) {
    const mod = dbMod as unknown as Record<string, unknown> & { getDb: () => AppDb };
    const poolAtStart = tryGetCurrentPool(mod);
    const db = mod.getDb();

    try {
      return await fn(db);
    } catch (err) {
      if (attempt >= maxRetries || !isTransientDbError(err)) {
        throw err;
      }
      attempt++;
      tryResetPool(mod, poolAtStart);
      if (retryDelayMs > 0) {
        await new Promise<void>((r) => setTimeout(r, retryDelayMs));
      }
    }
  }
}
