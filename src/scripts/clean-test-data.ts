import "dotenv/config";
import { eq, inArray, or, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";

async function cleanTestData() {
  const db = getDb();

  const testSchools = await db
    .select({ id: schema.schools.id, name: schema.schools.name })
    .from(schema.schools)
    .where(eq(schema.schools.isTest, true));

  const testSchoolIds = testSchools.map((s) => s.id);

  // Find test webhook events (tagged with x-test-data header or sim_/dup_ dedupe keys)
  const testWebhooks = await db
    .select({ id: schema.webhookEvents.id })
    .from(schema.webhookEvents)
    .where(
      or(
        sql`${schema.webhookEvents.headers}->>'x-test-data' = 'true'`,
        sql`${schema.webhookEvents.dedupeKey} LIKE 'pc:sim_%'`,
        sql`${schema.webhookEvents.dedupeKey} LIKE 'pc:dup_%'`
      )
    );
  const testWebhookIds = testWebhooks.map((w) => w.id);

  let deletedLogs = 0;
  if (testSchoolIds.length > 0 || testWebhookIds.length > 0) {
    const logConds = [];
    if (testSchoolIds.length > 0) logConds.push(inArray(schema.processingLog.schoolId, testSchoolIds));
    if (testWebhookIds.length > 0) logConds.push(inArray(schema.processingLog.webhookEventId, testWebhookIds));
    const logs = await db
      .delete(schema.processingLog)
      .where(or(...logConds))
      .returning({ id: schema.processingLog.id });
    deletedLogs = logs.length;
  }

  let deletedWebhooks = 0;
  if (testWebhookIds.length > 0) {
    const wh = await db
      .delete(schema.webhookEvents)
      .where(inArray(schema.webhookEvents.id, testWebhookIds))
      .returning({ id: schema.webhookEvents.id });
    deletedWebhooks = wh.length;
  }

  let deletedSchools = 0;
  if (testSchoolIds.length > 0) {
    const sc = await db
      .delete(schema.schools)
      .where(inArray(schema.schools.id, testSchoolIds))
      .returning({ id: schema.schools.id });
    deletedSchools = sc.length;
  }

  console.log(
    `[clean:test-data] Deleted ${deletedSchools} test school(s) (with cascading rfp_changes/page_errors), ${deletedLogs} processing_log row(s), ${deletedWebhooks} webhook_events row(s).`
  );
  await getPool().end();
}

cleanTestData().catch((err) => {
  console.error("[clean:test-data] Failed:", err);
  process.exit(1);
});
