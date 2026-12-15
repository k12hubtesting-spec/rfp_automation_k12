import "dotenv/config";
import { desc, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { runCatchupSync } from "@/lib/reconciliation/reconcile";

async function main() {
  const db = getDb();
  const syncRes = await runCatchupSync({ jobType: "catchup_sync" });
  console.log("Sync result:", JSON.stringify(syncRes, null, 2));

  const [todayStats] = (
    await db.execute(sql`
      SELECT
        count(*) FILTER (WHERE change_type = 'new_rfp' AND detected_at >= (CURRENT_DATE AT TIME ZONE 'Asia/Kolkata'))::int AS new_rfps_today,
        count(*) FILTER (WHERE change_type IN ('due_date_changed','addendum','documents_added') AND detected_at >= (CURRENT_DATE AT TIME ZONE 'Asia/Kolkata'))::int AS updates_today
      FROM rfp_changes
    `)
  ).rows;
  console.log("Today stats (IST):", JSON.stringify(todayStats));

  const [newestLedger] = await db
    .select({ receivedAt: schema.checkLedger.receivedAt })
    .from(schema.checkLedger)
    .orderBy(desc(schema.checkLedger.receivedAt))
    .limit(1);
  const lagMinutes =
    syncRes.newestPageCrawlAt && newestLedger?.receivedAt
      ? Math.max(0, Math.round((Date.parse(syncRes.newestPageCrawlAt) - newestLedger.receivedAt.getTime()) / 60000))
      : null;
  console.log("Lag minutes:", lagMinutes);

  await getPool().end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
