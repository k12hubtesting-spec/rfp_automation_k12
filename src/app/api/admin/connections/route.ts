import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import {
  decryptSecret,
  encryptSecret,
  generateWebhookToken,
  maskSecret,
} from "@/lib/crypto";
import { getExpectedPublicBaseUrl } from "@/lib/pagecrawl/webhookWatchdog";

export const dynamic = "force-dynamic";

const createConnSchema = z.object({
  name: z.string().min(1).max(120),
  ownerUserId: z.number().int().positive(),
  apiKey: z.string().optional().default(""),
  workspaceId: z.string().optional().default(""),
  webhookSecret: z.string().optional().default(""),
});

function formatConnectionRow(
  conn: typeof schema.pagecrawlConnections.$inferSelect,
  ownerEmail: string,
  fallbackBaseUrl?: string
) {
  const appUrl = getExpectedPublicBaseUrl(fallbackBaseUrl) || "http://localhost:3000";
  let apiKeyMasked = "";
  let webhookSecretMasked = "";
  try {
    if (conn.apiKeyEnc) apiKeyMasked = maskSecret(decryptSecret(conn.apiKeyEnc));
  } catch {
    apiKeyMasked = "••••(err)";
  }
  try {
    if (conn.webhookSecretEnc) webhookSecretMasked = maskSecret(decryptSecret(conn.webhookSecretEnc));
  } catch {
    webhookSecretMasked = "••••(err)";
  }

  return {
    id: conn.id,
    name: conn.name,
    ownerUserId: conn.ownerUserId,
    ownerEmail,
    workspaceId: conn.workspaceId,
    apiKeyMasked,
    webhookSecretMasked,
    webhookSecretUpdatedAt: conn.webhookSecretUpdatedAt,
    credentialSource: "database" as const,
    webhookTokenMasked: maskSecret(conn.webhookToken),
    webhookUrl: `${appUrl}/api/webhooks/pagecrawl/${maskSecret(conn.webhookToken)}`,
    webhookUrlFull: `${appUrl}/api/webhooks/pagecrawl/${conn.webhookToken}`,
    isActive: conn.isActive,
    lastImportAt: conn.lastImportAt,
    createdAt: conn.createdAt,
  };
}

export async function GET(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const rows = await db
    .select({
      conn: schema.pagecrawlConnections,
      ownerEmail: schema.users.email,
    })
    .from(schema.pagecrawlConnections)
    .innerJoin(schema.users, eq(schema.pagecrawlConnections.ownerUserId, schema.users.id))
    .orderBy(asc(schema.pagecrawlConnections.id));

  return NextResponse.json({
    items: rows.map((r) => formatConnectionRow(r.conn, r.ownerEmail, req.nextUrl.origin)),
  });
}

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = createConnSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const db = getDb();
  const [owner] = await db
    .select({ id: schema.users.id, email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.id, parsed.data.ownerUserId))
    .limit(1);

  if (!owner) {
    return NextResponse.json({ error: "Owner user not found" }, { status: 404 });
  }

  const [created] = await db
    .insert(schema.pagecrawlConnections)
    .values({
      name: parsed.data.name.trim(),
      ownerUserId: owner.id,
      apiKeyEnc: parsed.data.apiKey.trim() ? encryptSecret(parsed.data.apiKey.trim()) : "",
      workspaceId: parsed.data.workspaceId.trim(),
      webhookSecretEnc: parsed.data.webhookSecret.trim()
        ? encryptSecret(parsed.data.webhookSecret.trim())
        : "",
      webhookToken: generateWebhookToken(),
      isActive: true,
    })
    .returning();

  return NextResponse.json(
    { connection: formatConnectionRow(created, owner.email, req.nextUrl.origin) },
    { status: 201 }
  );
}
