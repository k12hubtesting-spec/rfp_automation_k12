import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { withDbRetry } from "@/db/retry";
import { requireSessionApi } from "@/lib/api-auth";
import { getAccessPolicy, PREVIEW_MEMBER_COOKIE } from "@/lib/accessPolicy";
import { loadActiveAssigneesCached, resolveAssigneeNameForUser } from "@/lib/sheets/resolveAssignee";
import { PASSWORD_POLICY_MESSAGE, validatePasswordComplexity } from "@/lib/validation/account";

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required."),
  newPassword: z
    .string()
    .min(8, PASSWORD_POLICY_MESSAGE)
    .refine((val) => validatePasswordComplexity(val).valid, {
      message: PASSWORD_POLICY_MESSAGE,
    }),
});

export async function GET(req: NextRequest) {
  const authCheck = await requireSessionApi();
  if (!authCheck.ok) return authCheck.response;

  try {
    const [userRows, assignees, policy] = await withDbRetry(async (db) =>
      Promise.all([
        db
          .select({
            mustChangePassword: schema.users.mustChangePassword,
            email: schema.users.email,
            role: schema.users.role,
            firstName: schema.users.firstName,
            middleName: schema.users.middleName,
            lastName: schema.users.lastName,
            showOtherChanges: schema.users.showOtherChanges,
          })
          .from(schema.users)
          .where(eq(schema.users.id, authCheck.user.userId))
          .limit(1),
        loadActiveAssigneesCached(),
        getAccessPolicy(),
      ])
    );
    const user = userRows[0];
    const assigneeName = resolveAssigneeNameForUser(assignees, {
      userId: authCheck.user.userId,
      email: user?.email ?? authCheck.user.email,
      firstName: user?.firstName ?? "",
    });
    const previewMember = req.cookies.get(PREVIEW_MEMBER_COOKIE)?.value === "1";
    const baseRole: "admin" | "member" =
      (user?.role ?? authCheck.user.role) === "admin" ? "admin" : "member";
    const effectiveRole =
      baseRole === "member" || previewMember ? "member" : "admin";

    return NextResponse.json({
      userId: authCheck.user.userId,
      mustChangePassword: Boolean(user?.mustChangePassword),
      email: user?.email ?? authCheck.user.email,
      role: baseRole,
      firstName: user?.firstName ?? "",
      middleName: user?.middleName ?? "",
      lastName: user?.lastName ?? "",
      showOtherChanges: Boolean(user?.showOtherChanges),
      assigneeName,
      effectiveRole,
      blockedPages: effectiveRole === "member" ? policy.blockedPages : [],
      blockedActions: effectiveRole === "member" ? policy.blockedActions : [],
    });
  } catch (err) {
    console.error("[api/user/password] GET failed:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Unable to load user profile due to a database error." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const authCheck = await requireSessionApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message;
    return NextResponse.json(
      { error: firstIssue || PASSWORD_POLICY_MESSAGE, details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const db = getDb();
  const [user] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, authCheck.user.userId))
    .limit(1);

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const ok = await bcrypt.compare(parsed.data.currentPassword, user.passwordHash);
  if (!ok) {
    return NextResponse.json(
      {
        error: "Current password does not match your actual password.",
        field: "currentPassword",
      },
      { status: 400 }
    );
  }

  const nextHash = await bcrypt.hash(parsed.data.newPassword, 12);
  await db
    .update(schema.users)
    .set({ passwordHash: nextHash, mustChangePassword: false })
    .where(eq(schema.users.id, user.id));

  return NextResponse.json({ ok: true, mustChangePassword: false });
}
