import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { getAccessPolicy, invalidateAccessPolicyCache, PREVIEW_MEMBER_COOKIE } from "@/lib/accessPolicy";

const updatePolicySchema = z.object({
  teamWideAccess: z.boolean().optional(),
  blockedPages: z.array(z.string().trim().min(1)).optional(),
  blockedApis: z.array(z.string().trim().min(1)).optional(),
  blockedFields: z.array(z.string().trim().min(1)).optional(),
  blockedActions: z.array(z.string().trim().min(1)).optional(),
  summary: z.string().max(300).optional(),
});

export async function GET(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const [policy, history] = await Promise.all([
    getAccessPolicy(),
    db
      .select()
      .from(schema.accessPolicyHistory)
      .orderBy(desc(schema.accessPolicyHistory.createdAt))
      .limit(30),
  ]);

  const previewAsMember = req.cookies.get(PREVIEW_MEMBER_COOKIE)?.value === "1";

  return NextResponse.json({ policy, history, previewAsMember });
}

export async function PATCH(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = updatePolicySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const prev = await getAccessPolicy();
  const next = {
    teamWideAccess: parsed.data.teamWideAccess ?? prev.teamWideAccess,
    blockedPages: parsed.data.blockedPages ?? prev.blockedPages,
    blockedApis: parsed.data.blockedApis ?? prev.blockedApis,
    blockedFields: parsed.data.blockedFields ?? prev.blockedFields,
    blockedActions: parsed.data.blockedActions ?? prev.blockedActions,
  };

  const db = getDb();
  await db
    .insert(schema.accessPolicyConfig)
    .values({
      id: 1,
      ...next,
      updatedByUserId: authCheck.user.userId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: schema.accessPolicyConfig.id,
      set: {
        ...next,
        updatedByUserId: authCheck.user.userId,
        updatedAt: new Date(),
      },
    });
  invalidateAccessPolicyCache();

  const summary =
    parsed.data.summary?.trim() ||
    `Updated access policy (teamWideAccess=${next.teamWideAccess}, blockedPages=${next.blockedPages.length}, blockedApis=${next.blockedApis.length}, blockedFields=${next.blockedFields.length}, blockedActions=${next.blockedActions.length})`;

  await db.insert(schema.accessPolicyHistory).values({
    actorUserId: authCheck.user.userId,
    actorEmail: authCheck.user.email,
    summary,
    previousConfig: prev as unknown as Record<string, unknown>,
    nextConfig: next as unknown as Record<string, unknown>,
  });

  const history = await db
    .select()
    .from(schema.accessPolicyHistory)
    .orderBy(desc(schema.accessPolicyHistory.createdAt))
    .limit(30);

  return NextResponse.json({ ok: true, policy: next, history });
}

const previewSchema = z.object({
  action: z.literal("preview_member"),
  enabled: z.boolean(),
});

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const res = NextResponse.json({ ok: true, previewAsMember: parsed.data.enabled });
  if (parsed.data.enabled) {
    res.cookies.set(PREVIEW_MEMBER_COOKIE, "1", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });
  } else {
    res.cookies.delete(PREVIEW_MEMBER_COOKIE);
  }
  return res;
}
