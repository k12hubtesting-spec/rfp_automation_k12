import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { getEnv } from "@/lib/env";

const globalForDb = globalThis as unknown as {
  pgPool?: Pool;
  lastPoolUsedAt?: number;
};

const SERVERLESS_IDLE_RECYCLE_MS = 4_000;

function createPool(): Pool {
  const env = getEnv({ requireAuth: false, requireDb: true });
  const isServerless = Boolean(process.env.VERCEL);
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: isServerless ? 8 : 15,
    idleTimeoutMillis: isServerless ? 3_000 : 20_000,
    connectionTimeoutMillis: 10_000,
    query_timeout: 25_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 2_000,
    allowExitOnIdle: isServerless,
  });
  pool.on("error", () => {
    // Allow pg-pool to discard dead/dropped idle sockets silently without crashing
  });
  return pool;
}

export function resetPool(): void {
  const stalePool = globalForDb.pgPool;
  globalForDb.pgPool = undefined;
  globalForDb.lastPoolUsedAt = undefined;
  if (stalePool) {
    void stalePool.end().catch(() => {});
  }
}

export function getPool(): Pool {
  const now = Date.now();
  if (
    process.env.VERCEL &&
    globalForDb.pgPool &&
    globalForDb.lastPoolUsedAt &&
    now - globalForDb.lastPoolUsedAt > SERVERLESS_IDLE_RECYCLE_MS &&
    globalForDb.pgPool.totalCount > 0 &&
    globalForDb.pgPool.idleCount === globalForDb.pgPool.totalCount
  ) {
    // After a serverless container freezes, idle TCP sockets to Neon can become half-open
    // and stall 15-60s waiting on TCP retries; recycle cleanly when no query is active.
    const stalePool = globalForDb.pgPool;
    globalForDb.pgPool = undefined;
    void stalePool.end().catch(() => {});
  }
  if (!globalForDb.pgPool) {
    globalForDb.pgPool = createPool();
  }
  globalForDb.lastPoolUsedAt = now;
  return globalForDb.pgPool;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}

export { schema };
