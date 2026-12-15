import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { encryptSecret } from "@/lib/crypto";

const createSchema = z.object({
  connectionId: z.number().int().positive(),
  sourceKey: z.enum(["multi", "demandstar", "bidnet"]).default("multi"),
  name: z.string().min(1).max(120),
  imapHost: z.string().min(1),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapTls: z.boolean().default(true),
  username: z.string().min(1),
  password: z.string().min(1),
  folder: z.string().min(1).default("INBOX"),
  senderRules: z
    .object({
      demandstar: z.array(z.string()).default([]),
      bidnet: z.array(z.string()).default([]),
    })
    .default({ demandstar: [], bidnet: [] }),
});

const patchSchema = z.object({
  id: z.number().int().positive(),
  isActive: z.boolean().optional(),
  password: z.string().min(1).optional(),
  folder: z.string().min(1).optional(),
  senderRules: z
    .object({
      demandstar: z.array(z.string()).default([]),
      bidnet: z.array(z.string()).default([]),
    })
    .optional(),
});

export async function GET() {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const rows = await db
    .select({
      id: schema.emailSources.id,
      connectionId: schema.emailSources.connectionId,
      connectionName: schema.pagecrawlConnections.name,
      ownerEmail: schema.users.email,
      sourceKey: schema.emailSources.sourceKey,
      name: schema.emailSources.name,
      imapHost: schema.emailSources.imapHost,
      imapPort: schema.emailSources.imapPort,
      imapTls: schema.emailSources.imapTls,
      username: schema.emailSources.username,
      folder: schema.emailSources.folder,
      senderRules: schema.emailSources.senderRules,
      lastUid: schema.emailSources.lastUid,
      isActive: schema.emailSources.isActive,
      lastPollAt: schema.emailSources.lastPollAt,
      emailsProcessed: schema.emailSources.emailsProcessed,
      lastError: schema.emailSources.lastError,
      createdAt: schema.emailSources.createdAt,
    })
    .from(schema.emailSources)
    .leftJoin(
      schema.pagecrawlConnections,
      eq(schema.emailSources.connectionId, schema.pagecrawlConnections.id)
    )
    .leftJoin(schema.users, eq(schema.pagecrawlConnections.ownerUserId, schema.users.id))
    .orderBy(asc(schema.emailSources.id));

  return NextResponse.json({
    emailSources: rows.map((r) => ({
      ...r,
      passwordMasked: "••••••••",
    })),
  });
}

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const db = getDb();
  const [created] = await db
    .insert(schema.emailSources)
    .values({
      connectionId: d.connectionId,
      sourceKey: d.sourceKey,
      name: d.name,
      imapHost: d.imapHost,
      imapPort: d.imapPort,
      imapTls: d.imapTls,
      username: d.username,
      passwordEnc: encryptSecret(d.password),
      folder: d.folder,
      senderRules: d.senderRules,
    })
    .returning({ id: schema.emailSources.id, name: schema.emailSources.name });

  return NextResponse.json({ emailSource: created }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const updates: Partial<typeof schema.emailSources.$inferInsert> = {};
  if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;
  if (parsed.data.folder !== undefined) updates.folder = parsed.data.folder;
  if (parsed.data.senderRules !== undefined) updates.senderRules = parsed.data.senderRules;
  if (parsed.data.password !== undefined) updates.passwordEnc = encryptSecret(parsed.data.password);

  const db = getDb();
  const [updated] = await db
    .update(schema.emailSources)
    .set(updates)
    .where(eq(schema.emailSources.id, parsed.data.id))
    .returning({ id: schema.emailSources.id, isActive: schema.emailSources.isActive });

  if (!updated) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ emailSource: updated });
}
