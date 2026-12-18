import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import {
  associateNewUserWithAllSchools,
  DbInstance,
  detectUserSchoolsTable,
} from "@/lib/workspace/urlScope";
import {
  deriveMemberAssigneeToken,
  ensureAssigneeForNewMember,
  ensureAssigneeSheetTab,
} from "@/lib/sheets/assign";

const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(["admin", "member"]).default("member"),
  firstName: z.string().trim().max(64).optional(),
  isActive: z.boolean().optional(),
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
  const hasUserSchools = await detectUserSchoolsTable(db);
  const firstNameTrimmed = parsed.data.firstName?.trim() || "";
  const defaultFirstName =
    parsed.data.role === "member"
      ? firstNameTrimmed || deriveMemberAssigneeToken(email, "")
      : firstNameTrimmed;

  const runCreate = async (txDb: typeof db) => {
    const [created] = await txDb
      .insert(schema.users)
      .values({
        email,
        firstName: defaultFirstName,
        passwordHash,
        role: parsed.data.role,
        isActive: parsed.data.isActive ?? true,
        mustChangePassword: true,
        ...(hasUserSchools ? { autoAssociateAllSchools: true } : {}),
      })
      .returning({
        id: schema.users.id,
        email: schema.users.email,
        firstName: schema.users.firstName,
        role: schema.users.role,
        isActive: schema.users.isActive,
        mustChangePassword: schema.users.mustChangePassword,
        createdAt: schema.users.createdAt,
      });

    let assignee: { id: number; name: string; tabName: string; sortOrder: number } | null = null;
    if (created && hasUserSchools) {
      await associateNewUserWithAllSchools(txDb, created.id);
    }
    if (created && parsed.data.role === "member") {
      assignee = await ensureAssigneeForNewMember(txDb as unknown as DbInstance, {
        userId: created.id,
        email: created.email,
        firstName: defaultFirstName,
        isActive: created.isActive,
      });
    }
    return { created, assignee };
  };

  const { created, assignee } =
    typeof (db as unknown as { transaction?: unknown }).transaction === "function"
      ? await db.transaction(async (tx) => runCreate(tx as unknown as typeof db))
      : await runCreate(db);

  let sheetTab: Awaited<ReturnType<typeof ensureAssigneeSheetTab>> | { skipped: boolean; reason: string; tabName: string } | null = null;
  if (assignee?.tabName) {
    try {
      sheetTab = await ensureAssigneeSheetTab(assignee.tabName, { insertIfMissingHeader: true });
    } catch (err) {
      sheetTab = {
        skipped: false,
        tabName: assignee.tabName,
        reason: err instanceof Error ? err.message : "Failed to initialize Google Sheet tab",
      };
    }
  }

  return NextResponse.json({ user: created, assignee, sheetTab }, { status: 201 });
}
