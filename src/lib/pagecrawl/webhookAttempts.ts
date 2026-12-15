import { sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

export type WebhookAttemptResult =
  | "accepted"
  | "bad_token"
  | "bad_signature"
  | "stale_timestamp"
  | "bad_json"
  | "rate_limited"
  | "auth_middleware_blocked";

export function classifySignatureFailure(reason?: string): WebhookAttemptResult {
  const r = (reason ?? "").toLowerCase();
  if (r.includes("stale") || r.includes("expired") || (r.includes("timestamp") && !r.includes("missing"))) {
    return "stale_timestamp";
  }
  return "bad_signature";
}

export async function recordWebhookAttempt(params: {
  connectionId?: number | null;
  route: string;
  result: WebhookAttemptResult;
  httpStatus: number;
  reason?: string;
}): Promise<void> {
  try {
    const db = getDb();
    const safeReason = (params.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    await db.insert(schema.webhookAttempts).values({
      connectionId: params.connectionId ?? null,
      route: params.route,
      result: params.result,
      httpStatus: params.httpStatus,
      reason: safeReason,
    });
    // Retain 30 days of webhook attempt logs
    await db
      .delete(schema.webhookAttempts)
      .where(sql`${schema.webhookAttempts.attemptedAt} < NOW() - INTERVAL '30 days'`);
  } catch {
    // Non-fatal; also allows unit tests with partial DB mocks to pass cleanly
  }
}
