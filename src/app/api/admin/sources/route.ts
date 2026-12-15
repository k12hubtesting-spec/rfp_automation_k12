import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi, requireMemberOrAdminApi } from "@/lib/api-auth";

const patchSchema = z.object({
  id: z.number().int().positive(),
  isActive: z.boolean().optional(),
  schedule: z.string().min(5).max(100).optional(),
});

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const rows = await db.select().from(schema.sources).orderBy(asc(schema.sources.id));
  return NextResponse.json({ sources: rows });
}

export async function PATCH(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const updates: Partial<typeof schema.sources.$inferInsert> = {};
  if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;
  if (parsed.data.schedule !== undefined) updates.schedule = parsed.data.schedule;

  const db = getDb();
  const [updated] = await db
    .update(schema.sources)
    .set(updates)
    .where(eq(schema.sources.id, parsed.data.id))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ source: updated });
}
