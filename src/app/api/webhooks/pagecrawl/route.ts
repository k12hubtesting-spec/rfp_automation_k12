import { after, NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { verifyPageCrawlSignature } from "@/lib/pagecrawl/verifySignature";
import { computeWebhookDedupeKey } from "@/lib/pagecrawl/parsePayload";
import { recordPayloadInCheckLedger } from "@/lib/pagecrawl/checkLedger";
import { classifySignatureFailure, recordWebhookAttempt } from "@/lib/pagecrawl/webhookAttempts";
import { getBoss, QUEUE_NAMES } from "@/lib/queue/boss";
import {
  drainPendingWebhooks,
  processPendingWebhookSafe,
  shouldProcessWebhookInline,
  syncStaleActiveSourcesIfDue,
} from "@/lib/queue/serverlessWorker";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const headersObj: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headersObj[key.toLowerCase()] = value;
  });

  const db = getDb();
  let activeConns: Array<typeof schema.pagecrawlConnections.$inferSelect> = [];
  try {
    const rows = await db
      .select()
      .from(schema.pagecrawlConnections)
      .where(eq(schema.pagecrawlConnections.isActive, true))
      .orderBy(asc(schema.pagecrawlConnections.id));
    if (Array.isArray(rows)) activeConns = rows;
  } catch {
    // In unit tests where DB mock doesn't implement pagecrawlConnections, fall back to env secret
  }

  const defaultConn = activeConns[0];
  const envSecret = process.env.PAGECRAWL_WEBHOOK_SECRET ?? "";
  const candidates: Array<{
    conn: typeof schema.pagecrawlConnections.$inferSelect | undefined;
    secret: string;
  }> = [];
  const seenSecrets = new Set<string>();

  for (const conn of activeConns) {
    let sec = "";
    if (conn.webhookSecretEnc) {
      try {
        sec = decryptSecret(conn.webhookSecretEnc);
      } catch {
        sec = "";
      }
    }
    if (sec && !seenSecrets.has(sec)) {
      seenSecrets.add(sec);
      candidates.push({ conn, secret: sec });
    }
  }
  if (envSecret && !seenSecrets.has(envSecret)) {
    seenSecrets.add(envSecret);
    candidates.push({ conn: defaultConn, secret: envSecret });
  }
  if (candidates.length === 0) {
    candidates.push({ conn: defaultConn, secret: "" });
  }

  let matchedConn: typeof schema.pagecrawlConnections.$inferSelect | undefined = defaultConn;
  let sigResult: { valid: boolean; reason?: string } = { valid: false, reason: "Unauthorized" };
  for (const candidate of candidates) {
    const res = verifyPageCrawlSignature({
      rawBody,
      signatureHeader: headersObj["x-pagecrawl-signature"],
      timestampHeader: headersObj["x-pagecrawl-timestamp"],
      secret: candidate.secret,
      skipTimestampCheck: false,
    });
    sigResult = res;
    if (res.valid) {
      matchedConn = candidate.conn;
      break;
    }
  }

  if (!sigResult.valid) {
    console.warn(`[webhook] Rejected request (401): ${sigResult.reason}`);
    await recordWebhookAttempt({
      connectionId: defaultConn?.id ?? null,
      route: "/api/webhooks/pagecrawl",
      result: classifySignatureFailure(sigResult.reason),
      httpStatus: 401,
      reason: sigResult.reason ?? "Unauthorized",
    });
    return NextResponse.json({ error: sigResult.reason ?? "Unauthorized" }, { status: 401 });
  }

  let parsedBody: Record<string, unknown> | null = null;
  try {
    parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    console.warn("[webhook] Invalid JSON body");
    await recordWebhookAttempt({
      connectionId: matchedConn?.id ?? null,
      route: "/api/webhooks/pagecrawl",
      result: "bad_json",
      httpStatus: 400,
      reason: "Invalid JSON payload",
    });
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const rawDedupeKey = computeWebhookDedupeKey(rawBody, parsedBody);
  const dedupeKey = matchedConn ? `conn:${matchedConn.id}:${rawDedupeKey}` : rawDedupeKey;

  const inserted = await db
    .insert(schema.webhookEvents)
    .values({
      ...(matchedConn ? { connectionId: matchedConn.id } : {}),
      headers: headersObj,
      rawBody,
      parsedBody,
      dedupeKey,
      processStatus: "pending",
    })
    .onConflictDoNothing({ target: schema.webhookEvents.dedupeKey })
    .returning({ id: schema.webhookEvents.id });

  await recordWebhookAttempt({
    connectionId: matchedConn?.id ?? null,
    route: "/api/webhooks/pagecrawl",
    result: "accepted",
    httpStatus: 200,
    reason: inserted[0] ? "Stored and enqueued" : "Duplicate delivery skipped",
  });

  await recordPayloadInCheckLedger({
    connectionId: matchedConn?.id ?? null,
    parsedBody,
    sourcePath: "live_webhook",
    webhookEventId: inserted[0]?.id ?? null,
    isDuplicate: !inserted[0],
  });

  if (!inserted[0]) {
    console.log(`[webhook] Duplicate delivery skipped (dedupeKey=${dedupeKey})`);
    return NextResponse.json({ ok: true, duplicate: true, dedupeKey }, { status: 200 });
  }

  const webhookEventId = inserted[0].id;
  try {
    const boss = await getBoss();
    await boss.send(
      QUEUE_NAMES.PROCESS_WEBHOOK,
      { webhookEventId, connectionId: matchedConn?.id ?? null },
      { priority: 100, retryLimit: 3, retryDelay: 30, retryBackoff: true }
    );
    console.log(`[webhook] Stored event #${webhookEventId} and enqueued job (dedupeKey=${dedupeKey})`);
  } catch (err) {
    console.error(`[webhook] Stored event #${webhookEventId} but failed to enqueue:`, err);
  }

  if (shouldProcessWebhookInline()) {
    const origin = req.nextUrl.origin;
    try {
      after(async () => {
        try {
          await processPendingWebhookSafe(webhookEventId);
          const drainRes = await drainPendingWebhooks({
            maxEvents: 25,
            timeBudgetMs: 36_000,
            chainOrigin: origin,
          });
          if (drainRes.remainingPending === 0 && !drainRes.skippedLocked) {
            await syncStaleActiveSourcesIfDue({ staleAfterMinutes: 10, maxRequests: 12 });
          }
        } catch (err) {
          console.error(`[webhook] Inline after() failed for event #${webhookEventId}:`, err);
        }
      });
    } catch {
      // Outside Next.js request scope (e.g. unit tests)
    }
  }

  return NextResponse.json({ ok: true, webhookEventId, dedupeKey }, { status: 200 });
}
