import { NextRequest, NextResponse } from "next/server";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { withDbRetry } from "@/db/retry";
import { requireAdminApi, requireMemberOrAdminApi } from "@/lib/api-auth";
import { CLASSIFIER_CONFIG } from "@/config/classifier";
import { getActiveClassifierModel, getQuotaBucketKey } from "@/lib/pipeline/classifier";
import { getBoss, QUEUE_NAMES } from "@/lib/queue/boss";

const postSchema = z.object({
  action: z.enum(["pause", "resume"]),
});

export async function GET(req: NextRequest) {
  const tStart = Date.now();
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;
  const tAuth = Date.now();

  const [[counts], [ctrl]] = await withDbRetry((db) =>
    Promise.all([
      db
        .select({
          pending: sql<number>`count(*) FILTER (WHERE process_status = 'pending')::int`,
          processing: sql<number>`count(*) FILTER (WHERE process_status = 'processing')::int`,
          done: sql<number>`count(*) FILTER (WHERE process_status = 'processed')::int`,
          failed: sql<number>`count(*) FILTER (WHERE process_status = 'failed')::int`,
          paused: sql<number>`count(*) FILTER (WHERE process_status = 'paused_quota')::int`,
        })
        .from(schema.webhookEvents),
      db
        .select()
        .from(schema.workerControl)
        .where(eq(schema.workerControl.id, 1))
        .limit(1),
    ])
  );
  const tQueryDone = Date.now();

  const activeModel = getActiveClassifierModel();
  const bucketKey = getQuotaBucketKey(activeModel);
  const today = new Date().toISOString().slice(0, 10);
  const modelQuotas = ctrl?.modelQuotas ?? {};
  const activeQuota = modelQuotas[bucketKey] ?? modelQuotas[activeModel];
  const callsToday =
    activeQuota && activeQuota.callsDate === today ? activeQuota.callsToday : 0;

  const rpm = Number(process.env.GEMINI_RPM || ctrl?.rpmLimit || CLASSIFIER_CONFIG.defaultGeminiRpm);
  const remaining = (counts?.pending ?? 0) + (counts?.paused ?? 0);
  const etaMinutes = rpm > 0 ? Math.ceil(remaining / rpm) : 0;
  const tDone = Date.now();

  return NextResponse.json(
    {
      pending: counts?.pending ?? 0,
      processing: counts?.processing ?? 0,
      done: counts?.done ?? 0,
      failed: counts?.failed ?? 0,
      paused: counts?.paused ?? 0,
      isPaused: Boolean(ctrl?.isPaused),
      activeModel,
      callsToday,
      modelQuotas,
      pausedUntil: activeQuota?.pausedUntil ?? ctrl?.pausedUntil ?? null,
      pauseReason: activeQuota?.pauseReason ?? ctrl?.pauseReason ?? "",
      rpm,
      etaMinutes,
    },
    {
      headers: {
        "Server-Timing": `auth;dur=${tAuth - tStart},query;dur=${tQueryDone - tAuth},transform;dur=${tDone - tQueryDone},total;dur=${tDone - tStart}`,
      },
    }
  );
}

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const db = getDb();
  const now = new Date();

  if (parsed.data.action === "pause") {
    await db
      .insert(schema.workerControl)
      .values({ id: 1, isPaused: true, pauseReason: "Paused by admin", updatedAt: now })
      .onConflictDoUpdate({
        target: schema.workerControl.id,
        set: { isPaused: true, pauseReason: "Paused by admin", updatedAt: now },
      });
    return NextResponse.json({ ok: true, isPaused: true });
  }

  const [, pausedEvents] = await Promise.all([
    db
      .insert(schema.workerControl)
      .values({ id: 1, isPaused: false, pausedUntil: null, pauseReason: "", updatedAt: now })
      .onConflictDoUpdate({
        target: schema.workerControl.id,
        set: { isPaused: false, pausedUntil: null, pauseReason: "", updatedAt: now },
      }),
    db
      .select({ id: schema.webhookEvents.id })
      .from(schema.webhookEvents)
      .where(eq(schema.webhookEvents.processStatus, "paused_quota")),
  ]);

  if (pausedEvents.length > 0) {
    const boss = await getBoss();
    const pausedIds = pausedEvents.map((ev) => ev.id);
    await db
      .update(schema.webhookEvents)
      .set({ processStatus: "pending" })
      .where(inArray(schema.webhookEvents.id, pausedIds));
    await Promise.all(
      pausedIds.map((id) =>
        boss.send(QUEUE_NAMES.PROCESS_WEBHOOK, { webhookEventId: id }, { priority: 50 })
      )
    );
  }

  return NextResponse.json({ ok: true, isPaused: false, resumedEvents: pausedEvents.length });
}
