import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isTransientDbError } from "@/db/retry";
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

/**
 * Resets recent webhook_events that marked `failed` due to transient DB/connection
 * errors (e.g. "timeout exceeded when trying to connect") back to `pending` so the
 * next worker or cron sweep retries them instead of leaving alerts stranded.
 */
export async function recoverTransientFailedWebhooks(
  maxAgeHours = 72,
  maxAttempts = 5
): Promise<{ recoveredIds: number[] }> {
  const db = getDb();
  const cutoff = new Date(Date.now() - maxAgeHours * 3600_000);

  const failedRows = await db
    .select({
      id: schema.webhookEvents.id,
      error: schema.webhookEvents.error,
      classificationAttempts: schema.webhookEvents.classificationAttempts,
    })
    .from(schema.webhookEvents)
    .where(
      and(
        eq(schema.webhookEvents.processStatus, "failed"),
        sql`${schema.webhookEvents.receivedAt} >= ${cutoff}`
      )
    )
    .limit(25);

  const candidates = failedRows.filter(
    (r) =>
      (r.classificationAttempts ?? 0) < maxAttempts &&
      isTransientDbError({ message: r.error ?? "" })
  );

  if (candidates.length === 0) {
    return { recoveredIds: [] };
  }

  const recoveredIds: number[] = [];
  for (const row of candidates) {
    const nextAttempt = (row.classificationAttempts ?? 0) + 1;
    await db
      .update(schema.webhookEvents)
      .set({
        processStatus: "pending",
        processingStartedAt: null,
        classificationAttempts: nextAttempt,
        error: `Auto-retrying after transient DB error (attempt ${nextAttempt}/${maxAttempts}): ${row.error ?? ""}`.slice(0, 500),
      })
      .where(
        and(
          eq(schema.webhookEvents.id, row.id),
          eq(schema.webhookEvents.processStatus, "failed")
        )
      );
    recoveredIds.push(row.id);
  }

  return { recoveredIds };
}
