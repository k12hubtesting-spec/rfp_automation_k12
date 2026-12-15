import crypto from "crypto";

export interface VerifySignatureOptions {
  rawBody: string;
  signatureHeader: string | null | undefined;
  timestampHeader: string | null | undefined;
  secret: string;
  /** Replay tool skips timestamp freshness check so old stored payloads can be reprocessed. */
  skipTimestampCheck?: boolean;
  /** Maximum age of webhook timestamp in seconds (default 300s = 5 minutes). */
  maxAgeSeconds?: number;
}

export interface VerifySignatureResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verifies PageCrawl's HMAC-SHA256 signature on the exact raw request body:
 *   HMAC_SHA256(secret, `${timestamp}.${rawBody}`)
 * Header format: X-PageCrawl-Signature: sha256=<hex>
 */
export function verifyPageCrawlSignature(opts: VerifySignatureOptions): VerifySignatureResult {
  const {
    rawBody,
    signatureHeader,
    timestampHeader,
    secret,
    skipTimestampCheck = false,
    maxAgeSeconds = 300,
  } = opts;

  if (!secret) {
    return { valid: false, reason: "PAGECRAWL_WEBHOOK_SECRET is not configured" };
  }
  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: "Missing X-PageCrawl-Signature or X-PageCrawl-Timestamp header" };
  }

  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    return { valid: false, reason: "Invalid X-PageCrawl-Timestamp header" };
  }

  if (!skipTimestampCheck) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsNum) > maxAgeSeconds) {
      return { valid: false, reason: "Webhook timestamp outside allowed freshness window" };
    }
  }

  const providedHex = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length).trim().toLowerCase()
    : signatureHeader.trim().toLowerCase();

  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return { valid: false, reason: "Malformed signature hex" };
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestampHeader}.${rawBody}`, "utf8")
    .digest("hex");

  const providedBuf = Buffer.from(providedHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  if (providedBuf.length !== expectedBuf.length) {
    return { valid: false, reason: "Signature length mismatch" };
  }

  const match = crypto.timingSafeEqual(providedBuf, expectedBuf);
  return match ? { valid: true } : { valid: false, reason: "Signature mismatch" };
}

export function signPageCrawlPayload(rawBody: string, secret: string, timestamp?: number): {
  signature: string;
  timestamp: string;
} {
  const ts = String(timestamp ?? Math.floor(Date.now() / 1000));
  const hmac = crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`, "utf8").digest("hex");
  return {
    signature: `sha256=${hmac}`,
    timestamp: ts,
  };
}
