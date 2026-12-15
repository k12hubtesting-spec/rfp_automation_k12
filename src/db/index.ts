import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { getEnv } from "@/lib/env";

const globalForDb = globalThis as unknown as {
  pgPool?: Pool;
};

export function getPool(): Pool {
  if (!globalForDb.pgPool) {
    const env = getEnv({ requireAuth: false, requireDb: true });
    globalForDb.pgPool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 15,
    });
  }
  return globalForDb.pgPool;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}

export { schema };
