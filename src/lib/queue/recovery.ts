import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getBoss, QUEUE_NAMES } from "@/lib/queue/boss";

/**
 * Resets webhook_events stuck in `processing` for longer than `maxAgeMinutes`
 * back to `pending` and re-enqueues them into pg-boss.
 */
export async function recoverStuckProcessingEvents(
  maxAgeMinutes = 10,
  enqueue = true
): Promise<{ recoveredIds: number[] }> {
  const db = getDb();
  const cutoff = new Date(Date.now() - maxAgeMinutes * 60_000);

  const stuck = await db
    .select({ id: schema.webhookEvents.id })
    .from(schema.webhookEvents)
    .where(
      and(
        eq(schema.webhookEvents.processStatus, "processing"),
        sql`COALESCE(${schema.webhookEvents.processingStartedAt}, ${schema.webhookEvents.receivedAt}) < ${cutoff}`
      )
    );

  if (stuck.length === 0) {
    return { recoveredIds: [] };
  }

  const recoveredIds = stuck.map((r) => r.id);

  for (const id of recoveredIds) {
    await db
      .update(schema.webhookEvents)
      .set({
        processStatus: "pending",
        processingStartedAt: null,
        error: `Recovered from stuck processing (>${maxAgeMinutes}m)`,
      })
      .where(eq(schema.webhookEvents.id, id));
  }

  if (enqueue) {
    const boss = await getBoss();
    await boss.createQueue(QUEUE_NAMES.PROCESS_WEBHOOK);
    for (const id of recoveredIds) {
      await boss.send(
        QUEUE_NAMES.PROCESS_WEBHOOK,
        { webhookEventId: id },
        { priority: 5 }
      );
    }
  }

  return { recoveredIds };
}
