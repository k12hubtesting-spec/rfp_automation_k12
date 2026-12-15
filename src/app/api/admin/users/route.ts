import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";

const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(["admin", "member"]).default("member"),
});

export async function GET() {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const rows = await db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      role: schema.users.role,
      isActive: schema.users.isActive,
      createdAt: schema.users.createdAt,
    })
    .from(schema.users)
    .orderBy(asc(schema.users.id));

  return NextResponse.json({ items: rows });
}

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const email = parsed.data.email.trim().toLowerCase();
  const db = getDb();
  const [existing] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);

  if (existing) {
    return NextResponse.json({ error: "User with that email already exists" }, { status: 409 });
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const [created] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash,
      role: parsed.data.role,
      isActive: true,
      mustChangePassword: true,
    })
    .returning({
      id: schema.users.id,
      email: schema.users.email,
      role: schema.users.role,
      isActive: schema.users.isActive,
      mustChangePassword: schema.users.mustChangePassword,
      createdAt: schema.users.createdAt,
    });

  return NextResponse.json({ user: created }, { status: 201 });
}
