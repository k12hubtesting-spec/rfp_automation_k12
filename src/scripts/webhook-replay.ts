import "dotenv/config";
import { eq } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { verifyPageCrawlSignature } from "@/lib/pagecrawl/verifySignature";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";

async function main() {
  const idArg = process.argv[2];
  const eventId = Number(idArg);
  if (!Number.isInteger(eventId) || eventId <= 0) {
    console.error("Usage: npm run webhook:replay -- <webhook_event_id>");
    process.exit(1);
  }

  const db = getDb();
  const [event] = await db
    .select()
    .from(schema.webhookEvents)
    .where(eq(schema.webhookEvents.id, eventId))
    .limit(1);

  if (!event) {
    console.error(`[webhook:replay] Webhook event #${eventId} not found.`);
    process.exit(1);
  }

  const secret = process.env.PAGECRAWL_WEBHOOK_SECRET ?? "";
  if (secret) {
    const sigCheck = verifyPageCrawlSignature({
      rawBody: event.rawBody,
      signatureHeader: event.headers["x-pagecrawl-signature"],
      timestampHeader: event.headers["x-pagecrawl-timestamp"],
      secret,
      skipTimestampCheck: true,
    });
    if (!sigCheck.valid) {
      console.warn(`[webhook:replay] Signature check warning: ${sigCheck.reason} (continuing replay)`);
    }
  }

  console.log(`[webhook:replay] Reprocessing webhook event #${eventId}...`);
  const result = await processWebhookEvent(eventId);
  console.log("[webhook:replay] Result:", result);
  await getPool().end();
}

main().catch((err) => {
  console.error("[webhook:replay] Failed:", err);
  process.exit(1);
});
