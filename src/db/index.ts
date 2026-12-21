import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { getEnv } from "@/lib/env";

export type AppDb = NodePgDatabase<typeof schema>;

const globalForDb = globalThis as unknown as {
  pgPool?: Pool;
  drizzleDb?: AppDb;
  poolCreateCount?: number;
};

const POOL_RETIRE_MAX_WAIT_MS = 30_000;

function isPoolClosed(pool: Pool | undefined): boolean {
  if (!pool) return true;
  const internal = pool as unknown as { ending?: boolean; ended?: boolean };
  return Boolean(internal.ending || internal.ended);
}

function createPool(): Pool {
  const env = getEnv({ requireAuth: false, requireDb: true });
  const isServerless = Boolean(
    process.env.VERCEL ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.AZURE_FUNCTIONS_ENVIRONMENT
  );
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    // Allow sufficient concurrent query slots per serverless function while keeping Neon/Azure limits safe
    max: isServerless ? 10 : 20,
    idleTimeoutMillis: isServerless ? 30_000 : 120_000,
    connectionTimeoutMillis: 10_000,
    query_timeout: 25_000,
    statement_timeout: 25_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 5_000,
    allowExitOnIdle: isServerless,
  });
  pool.on("error", (err) => {
    // Allow pg-pool to evict broken idle sockets without crashing the function instance
    console.warn("[db] Idle PostgreSQL client error:", err?.message ?? "unknown");
  });
  globalForDb.poolCreateCount = (globalForDb.poolCreateCount ?? 0) + 1;
  return pool;
}

/**
 * Safely retires a pool only after active checkouts return (or grace timeout expires)
 * so concurrent requests or background jobs are never aborted with "pool after end".
 */
function retirePoolSafely(stalePool: Pool | undefined): void {
  if (!stalePool || isPoolClosed(stalePool)) return;

  const activeClients = Math.max(0, stalePool.totalCount - stalePool.idleCount);
  if (activeClients === 0) {
    void stalePool.end().catch(() => {});
    return;
  }

  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    stalePool.off("release", onRelease);
    if (!isPoolClosed(stalePool)) {
      void stalePool.end().catch(() => {});
    }
  };
  const onRelease = () => {
    const remainingActive = Math.max(0, stalePool.totalCount - stalePool.idleCount);
    if (remainingActive === 0) {
      finish();
    }
  };

  stalePool.on("release", onRelease);
  timer = setTimeout(finish, POOL_RETIRE_MAX_WAIT_MS);
  if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
}

export function resetPool(expectedPool?: Pool): void {
  const currentPool = globalForDb.pgPool;
  if (!currentPool) return;
  // Ignore stale reset requests when a newer healthy pool has already been created
  if (expectedPool && currentPool !== expectedPool) return;

  globalForDb.pgPool = undefined;
  globalForDb.drizzleDb = undefined;
  retirePoolSafely(currentPool);
}

export function getCurrentPool(): Pool | undefined {
  return globalForDb.pgPool;
}

export function getPool(): Pool {
  if (!globalForDb.pgPool || isPoolClosed(globalForDb.pgPool)) {
    globalForDb.pgPool = createPool();
    globalForDb.drizzleDb = drizzle(globalForDb.pgPool, { schema });
  }
  return globalForDb.pgPool;
}

export function getDb(): AppDb {
  const pool = getPool();
  if (!globalForDb.drizzleDb) {
    globalForDb.drizzleDb = drizzle(pool, { schema });
  }
  return globalForDb.drizzleDb;
}

export function getPoolDiagnostics() {
  const pool = globalForDb.pgPool;
  return {
    hasPool: Boolean(pool && !isPoolClosed(pool)),
    poolCreateCount: globalForDb.poolCreateCount ?? 0,
    totalCount: pool?.totalCount ?? 0,
    idleCount: pool?.idleCount ?? 0,
    waitingCount: pool?.waitingCount ?? 0,
  };
}

export { schema };
