import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireSessionApi } from "@/lib/api-auth";

const updateProfileSchema = z.object({
  firstName: z.string().trim().max(80),
  middleName: z.string().trim().max(80).optional().default(""),
  lastName: z.string().trim().max(80),
});

export async function GET() {
  const authCheck = await requireSessionApi();
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const [user] = await db
    .select({
      email: schema.users.email,
      role: schema.users.role,
      firstName: schema.users.firstName,
      middleName: schema.users.middleName,
      lastName: schema.users.lastName,
    })
    .from(schema.users)
    .where(eq(schema.users.id, authCheck.user.userId))
    .limit(1);

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json(user);
}

export async function PATCH(req: NextRequest) {
  const authCheck = await requireSessionApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const db = getDb();
  const [updated] = await db
    .update(schema.users)
    .set({
      firstName: parsed.data.firstName,
      middleName: parsed.data.middleName ?? "",
      lastName: parsed.data.lastName,
    })
    .where(eq(schema.users.id, authCheck.user.userId))
    .returning({
      email: schema.users.email,
      role: schema.users.role,
      firstName: schema.users.firstName,
      middleName: schema.users.middleName,
      lastName: schema.users.lastName,
    });

  if (!updated) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, user: updated });
}
