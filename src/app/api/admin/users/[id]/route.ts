import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { deriveMemberAssigneeToken } from "@/lib/sheets/assign";
import { invalidateAssigneesCache } from "@/lib/sheets/resolveAssignee";

const patchUserSchema = z.object({
  role: z.enum(["admin", "member"]).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return NextResponse.json({ error: "Invalid user ID" }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const updates: Partial<typeof schema.users.$inferInsert> = {};
  if (parsed.data.role !== undefined) updates.role = parsed.data.role;
  if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;
  if (parsed.data.password !== undefined) {
    updates.passwordHash = await bcrypt.hash(parsed.data.password, 12);
    updates.mustChangePassword = true;
  }

  const db = getDb();
  const [updated] = await db
    .update(schema.users)
    .set(updates)
    .where(eq(schema.users.id, userId))
    .returning({
      id: schema.users.id,
      email: schema.users.email,
      firstName: schema.users.firstName,
      role: schema.users.role,
      isActive: schema.users.isActive,
      createdAt: schema.users.createdAt,
    });

  if (!updated) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (parsed.data.isActive !== undefined && "assignmentAssignees" in schema && schema.assignmentAssignees) {
    const token = deriveMemberAssigneeToken(updated.email, updated.firstName).toLowerCase();
    await db
      .update(schema.assignmentAssignees)
      .set({ isActive: parsed.data.isActive, updatedAt: new Date() })
      .where(
        or(
          eq(schema.assignmentAssignees.userId, userId),
          and(
            isNull(schema.assignmentAssignees.userId),
            or(
              sql`lower(trim(${schema.assignmentAssignees.name})) = ${token}`,
              sql`lower(trim(${schema.assignmentAssignees.tabName})) = ${token}`
            )
          )
        )
      )
      .catch(() => {});
    invalidateAssigneesCache();
  }

  return NextResponse.json({ user: updated });
}
