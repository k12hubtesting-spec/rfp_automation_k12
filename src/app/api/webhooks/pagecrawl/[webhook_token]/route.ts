import { after, NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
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

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ webhook_token: string }> }
) {
  const { webhook_token } = await context.params;
  if (!webhook_token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getDb();
  const [conn] = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(
      and(
        eq(schema.pagecrawlConnections.webhookToken, webhook_token),
        eq(schema.pagecrawlConnections.isActive, true)
      )
    )
    .limit(1);

  if (!conn) {
    await recordWebhookAttempt({
      connectionId: null,
      route: "/api/webhooks/pagecrawl/[webhook_token]",
      result: "bad_token",
      httpStatus: 401,
      reason: "Unknown or inactive webhook token",
    });
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let secret = "";
  try {
    secret = conn.webhookSecretEnc ? decryptSecret(conn.webhookSecretEnc) : "";
  } catch {
    return NextResponse.json({ error: "Connection secret decryption failed" }, { status: 500 });
  }

  const rawBody = await req.text();
  const headersObj: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headersObj[key.toLowerCase()] = value;
  });

  const sigResult = verifyPageCrawlSignature({
    rawBody,
    signatureHeader: headersObj["x-pagecrawl-signature"],
    timestampHeader: headersObj["x-pagecrawl-timestamp"],
    secret,
    skipTimestampCheck: false,
  });

  if (!sigResult.valid) {
    console.warn(`[webhook:${conn.id}] Rejected request (401): ${sigResult.reason}`);
    await recordWebhookAttempt({
      connectionId: conn.id,
      route: "/api/webhooks/pagecrawl/[webhook_token]",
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
    await recordWebhookAttempt({
      connectionId: conn.id,
      route: "/api/webhooks/pagecrawl/[webhook_token]",
      result: "bad_json",
      httpStatus: 400,
      reason: "Invalid JSON payload",
    });
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const dedupeKey = `conn:${conn.id}:${computeWebhookDedupeKey(rawBody, parsedBody)}`;
  const inserted = await db
    .insert(schema.webhookEvents)
    .values({
      connectionId: conn.id,
      headers: headersObj,
      rawBody,
      parsedBody,
      dedupeKey,
      processStatus: "pending",
    })
    .onConflictDoNothing({ target: schema.webhookEvents.dedupeKey })
    .returning({ id: schema.webhookEvents.id });

  await recordWebhookAttempt({
    connectionId: conn.id,
    route: "/api/webhooks/pagecrawl/[webhook_token]",
    result: "accepted",
    httpStatus: 200,
    reason: inserted[0] ? "Stored and enqueued" : "Duplicate delivery skipped",
  });

  await recordPayloadInCheckLedger({
    connectionId: conn.id,
    parsedBody,
    sourcePath: "live_webhook",
    webhookEventId: inserted[0]?.id ?? null,
    isDuplicate: !inserted[0],
  });

  if (!inserted[0]) {
    return NextResponse.json({ ok: true, duplicate: true, dedupeKey }, { status: 200 });
  }

  const webhookEventId = inserted[0].id;
  try {
    const boss = await getBoss();
    await boss.send(
      QUEUE_NAMES.PROCESS_WEBHOOK,
      { webhookEventId, connectionId: conn.id },
      { priority: 100, retryLimit: 3, retryDelay: 30, retryBackoff: true }
    );
  } catch (err) {
    console.error(`[webhook:${conn.id}] Stored event #${webhookEventId} but failed to enqueue:`, err);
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
          console.error(`[webhook:${conn.id}] Inline after() failed for event #${webhookEventId}:`, err);
        }
      });
    } catch {
      // Outside Next.js request scope (e.g. unit tests)
    }
  }

  return NextResponse.json({ ok: true, webhookEventId, dedupeKey }, { status: 200 });
}
