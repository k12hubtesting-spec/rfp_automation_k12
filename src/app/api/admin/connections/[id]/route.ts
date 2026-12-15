import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { encryptSecret } from "@/lib/crypto";

const patchConnSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  ownerUserId: z.number().int().positive().optional(),
  apiKey: z.string().optional(),
  workspaceId: z.string().optional(),
  webhookSecret: z.string().optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const connId = Number(id);
  if (!Number.isInteger(connId) || connId <= 0) {
    return NextResponse.json({ error: "Invalid connection ID" }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchConnSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const updates: Partial<typeof schema.pagecrawlConnections.$inferInsert> = {};
  if (parsed.data.name !== undefined) updates.name = parsed.data.name.trim();
  if (parsed.data.ownerUserId !== undefined) updates.ownerUserId = parsed.data.ownerUserId;
  if (parsed.data.workspaceId !== undefined) updates.workspaceId = parsed.data.workspaceId.trim();
  if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;
  if (parsed.data.apiKey !== undefined && parsed.data.apiKey.trim()) {
    updates.apiKeyEnc = encryptSecret(parsed.data.apiKey.trim());
  }
  if (parsed.data.webhookSecret !== undefined && parsed.data.webhookSecret.trim()) {
    updates.webhookSecretEnc = encryptSecret(parsed.data.webhookSecret.trim());
    updates.webhookSecretUpdatedAt = new Date();
  }

  const db = getDb();
  const [updated] = await db
    .update(schema.pagecrawlConnections)
    .set(updates)
    .where(eq(schema.pagecrawlConnections.id, connId))
    .returning({ id: schema.pagecrawlConnections.id });

  if (!updated) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, id: updated.id });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const connId = Number(id);
  if (!Number.isInteger(connId) || connId <= 0) {
    return NextResponse.json({ error: "Invalid connection ID" }, { status: 400 });
  }

  const db = getDb();
  const [deleted] = await db
    .delete(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.id, connId))
    .returning({ id: schema.pagecrawlConnections.id });

  if (!deleted) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
