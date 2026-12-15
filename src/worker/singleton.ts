import type { Pool, PoolClient } from "pg";

export const WORKER_SINGLETON_LOCK_KEY = 739102845;

export interface WorkerLockHandle {
  acquired: boolean;
  release: () => Promise<void>;
}

/**
 * Acquires a session-level PostgreSQL advisory lock so two worker instances
 * cannot run at the same time.
 */
export async function acquireWorkerSingletonLock(
  pool: Pick<Pool, "connect">
): Promise<WorkerLockHandle> {
  const client: PoolClient = await pool.connect();
  try {
    const res = await client.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock($1) AS locked`,
      [WORKER_SINGLETON_LOCK_KEY]
    );
    const acquired = Boolean(res.rows[0]?.locked);
    if (!acquired) {
      client.release();
      return {
        acquired: false,
        release: async () => {},
      };
    }
    return {
      acquired: true,
      release: async () => {
        try {
          await client.query(`SELECT pg_advisory_unlock($1)`, [WORKER_SINGLETON_LOCK_KEY]);
        } catch {
          // ignore on shutdown
        } finally {
          client.release();
        }
      },
    };
  } catch (err) {
    client.release();
    throw err;
  }
}
