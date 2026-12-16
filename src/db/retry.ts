import * as dbMod from "@/db";

const TRANSIENT_DB_ERROR_RE =
  /timeout|econnreset|etimedout|epipe|connection terminated|socket hang up|cannot use a pool after calling end|terminating connection/i;

export function isTransientDbError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string; cause?: unknown };
  const code = String(e.code ?? "").toUpperCase();
  if (
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "EPIPE" ||
    code === "57P01" ||
    code === "57P02" ||
    code === "57P03"
  ) {
    return true;
  }
  if (TRANSIENT_DB_ERROR_RE.test(String(e.message ?? ""))) return true;
  if (e.cause && e.cause !== err) return isTransientDbError(e.cause);
  return false;
}

/**
 * Retries a DB read once after recycling a potentially half-open serverless pool socket.
 */
export async function withDbRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isTransientDbError(err)) throw err;
    const resetFn = (dbMod as { resetPool?: () => void }).resetPool;
    if (typeof resetFn === "function") {
      resetFn();
    }
    return await fn();
  }
}
