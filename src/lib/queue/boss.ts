import PgBoss from "pg-boss";
import { getEnv } from "@/lib/env";

export const QUEUE_NAMES = {
  PROCESS_WEBHOOK: "process-webhook",
  SHEET_SYNC: "sheet-sync",
  ASSIGN_SHEET_WRITE: "assign-sheet-write",
  DAILY_RECONCILIATION: "daily-reconciliation",
  POLL_SYNC: "poll-sync",
  SOURCE_SYNC: "source-sync",
  EMAIL_POLL: "email-poll",
} as const;

const globalForBoss = globalThis as unknown as {
  pgBoss?: PgBoss;
  pgBossStartPromise?: Promise<PgBoss>;
};

export async function getBoss(): Promise<PgBoss> {
  if (globalForBoss.pgBossStartPromise) {
    return globalForBoss.pgBossStartPromise;
  }

  const env = getEnv({ requireAuth: false, requireDb: true });
  const boss = new PgBoss({
    connectionString: env.DATABASE_URL,
  });

  boss.on("error", (err) => {
    console.error("[pg-boss] Error:", err);
  });

  globalForBoss.pgBoss = boss;
  globalForBoss.pgBossStartPromise = boss.start().then(() => boss);
  return globalForBoss.pgBossStartPromise;
}
