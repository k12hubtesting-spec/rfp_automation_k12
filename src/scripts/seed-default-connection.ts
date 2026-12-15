import "dotenv/config";
import { asc, eq, isNull } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { encryptSecret, generateWebhookToken } from "@/lib/crypto";

async function seedDefaultConnection() {
  const db = getDb();

  const [existingConn] = await db
    .select()
    .from(schema.pagecrawlConnections)
    .orderBy(asc(schema.pagecrawlConnections.id))
    .limit(1);

  let connId: number;
  if (existingConn) {
    connId = existingConn.id;
    console.log(`[seed-default-connection] Using existing connection #${connId} (${existingConn.name}).`);
  } else {
    const [firstAdmin] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.role, "admin"))
      .orderBy(asc(schema.users.id))
      .limit(1);

    if (!firstAdmin) {
      console.error("[seed-default-connection] No admin user found. Run create-admin first.");
      process.exit(1);
    }

    const apiKey = process.env.PAGECRAWL_API_KEY ?? "";
    const webhookSecret = process.env.PAGECRAWL_WEBHOOK_SECRET ?? "";
    const workspaceId = process.env.PAGECRAWL_WORKSPACE_ID ?? "";

    const [created] = await db
      .insert(schema.pagecrawlConnections)
      .values({
        name: "Default (from .env)",
        ownerUserId: firstAdmin.id,
        apiKeyEnc: apiKey ? encryptSecret(apiKey) : "",
        workspaceId,
        webhookSecretEnc: webhookSecret ? encryptSecret(webhookSecret) : "",
        webhookToken: generateWebhookToken(),
        isActive: true,
      })
      .returning();

    connId = created.id;
    console.log(
      `[seed-default-connection] Created connection #${connId} ("${created.name}") owned by ${firstAdmin.email}.`
    );
  }

  await db.update(schema.schools).set({ connectionId: connId }).where(isNull(schema.schools.connectionId));
  await db.update(schema.rfps).set({ connectionId: connId }).where(isNull(schema.rfps.connectionId));
  await db.update(schema.rfpChanges).set({ connectionId: connId }).where(isNull(schema.rfpChanges.connectionId));
  await db.update(schema.pageErrors).set({ connectionId: connId }).where(isNull(schema.pageErrors.connectionId));
  await db.update(schema.webhookEvents).set({ connectionId: connId }).where(isNull(schema.webhookEvents.connectionId));

  console.log(`[seed-default-connection] Attached all unowned records to connection #${connId}.`);
  await getPool().end();
}

seedDefaultConnection().catch((err) => {
  console.error("[seed-default-connection] Failed:", err);
  process.exit(1);
});
