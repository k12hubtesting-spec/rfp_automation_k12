import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireSessionApi } from "@/lib/api-auth";

export async function GET() {
  const authCheck = await requireSessionApi();
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const [userRow] = await db
    .select({
      showOtherChanges: schema.users.showOtherChanges,
      hidePastDue: schema.users.hidePastDue,
    })
    .from(schema.users)
    .where(eq(schema.users.id, authCheck.user.userId))
    .limit(1);

  return NextResponse.json({
    showOtherChanges: userRow?.showOtherChanges ?? false,
    hidePastDue: userRow?.hidePastDue ?? true,
  });
}

const patchSchema = z.object({
  showOtherChanges: z.boolean().optional(),
  hidePastDue: z.boolean().optional(),
});

export async function PATCH(req: NextRequest) {
  const authCheck = await requireSessionApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const updates: Partial<{ showOtherChanges: boolean; hidePastDue: boolean }> = {};
  if (typeof parsed.data.showOtherChanges === "boolean") {
    updates.showOtherChanges = parsed.data.showOtherChanges;
  }
  if (typeof parsed.data.hidePastDue === "boolean") {
    updates.hidePastDue = parsed.data.hidePastDue;
  }

  const db = getDb();
  if (Object.keys(updates).length > 0) {
    await db
      .update(schema.users)
      .set(updates)
      .where(eq(schema.users.id, authCheck.user.userId));
  }

  return NextResponse.json({ ok: true, ...updates });
}
