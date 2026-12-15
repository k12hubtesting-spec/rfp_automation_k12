import crypto from "crypto";
import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

export type GeminiCallerType =
  | "live_webhook"
  | "backfill"
  | "reclassify"
  | "eval"
  | "spotcheck";

export const GEMINI_LIVE_RESERVE = 60;
export const GEMINI_MAX_RPM = 15;
export const GEMINI_MAX_RPD = 500;
export const SLIDING_WINDOW_MS = 62_000; // 60s window + 2s clock/alignment headroom

export class GeminiDailyBudgetError extends Error {
  constructor(
    message: string,
    public readonly retryAt: Date
  ) {
    super(message);
    this.name = "GeminiDailyBudgetError";
  }
}

export class GeminiRateWindowError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSeconds: number
  ) {
    super(message);
    this.name = "GeminiRateWindowError";
  }
}

export function getGeminiKeyFingerprint(): string {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!key) return "none";
  return crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 12);
}

export function getActiveGeminiModel(): string {
  return process.env.CLASSIFIER_MODEL || "gemini-3.5-flash-lite";
}

export function getGeminiBucketKey(model?: string): string {
  return `${model || getActiveGeminiModel()}:${getGeminiKeyFingerprint()}`;
}

export function getValidatedGeminiRpm(): number {
  const raw = process.env.GEMINI_RPM ?? "12";
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > GEMINI_MAX_RPM) {
    throw new Error(
      `Invalid GEMINI_RPM=${raw}: must be an integer between 1 and ${GEMINI_MAX_RPM} (Google free-tier limit is ${GEMINI_MAX_RPM} RPM).`
    );
  }
  return num;
}

export function getValidatedGeminiRpd(): number {
  const raw = process.env.GEMINI_RPD ?? "500";
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > GEMINI_MAX_RPD) {
    throw new Error(
      `Invalid GEMINI_RPD=${raw}: must be an integer between 1 and ${GEMINI_MAX_RPD} (Google free-tier daily limit is ${GEMINI_MAX_RPD} RPD).`
    );
  }
  return num;
}

export function getPacificDateString(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/** Compute next midnight America/Los_Angeles (+ 5 min buffer = 1:35 PM IST in PST). */
export function getNextPacificMidnightReset(now = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);

  const candidate = new Date(Date.UTC(year, month - 1, day + 1, 8, 5, 0, 0));
  const laHour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      hour: "2-digit",
      hour12: false,
    }).format(candidate)
  );
  if (laHour === 1) {
    candidate.setUTCHours(candidate.getUTCHours() - 1);
  }
  return candidate;
}

export function formatIstTime(date: Date): string {
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }) + " IST";
}

export interface ParsedGemini429 {
  kind: "per_minute" | "per_day" | "ambiguous";
  retryDelaySec: number;
  metric: string;
  reason: string;
}

function parseRetryDelaySeconds(bodyText: string, retryAfterHeader?: string | null): number | null {
  if (retryAfterHeader) {
    const num = Number(retryAfterHeader);
    if (Number.isFinite(num) && num > 0) return Math.ceil(num);
  }
  const match = bodyText.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (match) {
    return Math.ceil(Number(match[1]));
  }
  const textMatch = bodyText.match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i);
  if (textMatch) {
    return Math.ceil(Number(textMatch[1]));
  }
  return null;
}

/**
 * Parses Google's HTTP 429 body to distinguish per-minute (RPM/TPM) vs per-day (RPD) quota exhaustion.
 * Ambiguous 429s are treated as per-minute unless our own daily counter is already at the daily limit.
 */
export function parseGemini429(
  bodyText: string,
  retryAfterHeader?: string | null,
  callsToday = 0,
  rpdLimit = GEMINI_MAX_RPD
): ParsedGemini429 {
  const parsedDelay = parseRetryDelaySeconds(bodyText, retryAfterHeader);
  let quotaIds: string[] = [];
  let quotaMetrics: string[] = [];
  let message = "";

  try {
    const json = JSON.parse(bodyText) as {
      error?: {
        message?: string;
        details?: Array<{
          "@type"?: string;
          retryDelay?: string;
          violations?: Array<{ quotaId?: string; quotaMetric?: string }>;
        }>;
      };
    };
    message = json?.error?.message ?? "";
    for (const detail of json?.error?.details ?? []) {
      for (const v of detail.violations ?? []) {
        if (v.quotaId) quotaIds.push(v.quotaId);
        if (v.quotaMetric) quotaMetrics.push(v.quotaMetric);
      }
    }
  } catch {
    // plain text or partial JSON
  }

  const combinedMeta = [...quotaIds, ...quotaMetrics].join(" ");
  const fullText = `${combinedMeta} ${message} ${bodyText}`;

  const isExplicitMinute =
    /PerMinute|RequestsPerMinute|TokensPerMinute|\bRPM\b|\bTPM\b|per_minute/i.test(combinedMeta) ||
    (!/PerDay|RequestsPerDay|\bRPD\b|per_day/i.test(combinedMeta) &&
      /per\s+minute|requests\s+per\s+minute|tokens\s+per\s+minute/i.test(fullText));

  const isExplicitDay =
    /PerDay|RequestsPerDay|\bRPD\b|per_day/i.test(combinedMeta) ||
    /requests\s+per\s+day|daily\s+quota|per[_\s]day\s+limit/i.test(fullText);

  if (isExplicitDay && !isExplicitMinute) {
    return {
      kind: "per_day",
      retryDelaySec: parsedDelay ?? 3600,
      metric: quotaIds[0] || quotaMetrics[0] || "RequestsPerDay",
      reason: (message || "Per-day quota exhausted").slice(0, 200),
    };
  }

  if (isExplicitMinute) {
    return {
      kind: "per_minute",
      retryDelaySec: parsedDelay ?? 60,
      metric: quotaIds[0] || quotaMetrics[0] || "RequestsPerMinute",
      reason: (message || "Per-minute rate limit reached").slice(0, 200),
    };
  }

  if (callsToday >= rpdLimit) {
    return {
      kind: "per_day",
      retryDelaySec: parsedDelay ?? 3600,
      metric: quotaIds[0] || quotaMetrics[0] || "daily_counter_at_limit",
      reason: `Ambiguous 429 while daily counter at ${callsToday}/${rpdLimit}`,
    };
  }

  return {
    kind: "ambiguous",
    retryDelaySec: parsedDelay ?? 60,
    metric: quotaIds[0] || quotaMetrics[0] || "unknown",
    reason: (message || bodyText || "HTTP 429").slice(0, 200),
  };
}

export interface LimiterBucketState {
  bucketKey: string;
  pacificDate: string;
  callsToday: number;
  recentTimestamps: number[];
  pausedUntil: Date | null;
  pauseReason: string;
  last429Type: string | null;
  last429At: Date | null;
  last429Detail: string;
}

export interface LimiterStore {
  withBucketLock<T>(
    bucketKey: string,
    fn: (state: LimiterBucketState, save: (next: LimiterBucketState) => Promise<void>) => Promise<T>
  ): Promise<T>;
}

const inMemoryBuckets = new Map<string, LimiterBucketState>();
let inMemoryMutex = Promise.resolve();

const inMemoryLimiterStore: LimiterStore = {
  async withBucketLock(bucketKey, fn) {
    const prev = inMemoryMutex;
    let release!: () => void;
    inMemoryMutex = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      const cur = inMemoryBuckets.get(bucketKey) ?? {
        bucketKey,
        pacificDate: getPacificDateString(),
        callsToday: 0,
        recentTimestamps: [],
        pausedUntil: null,
        pauseReason: "",
        last429Type: null,
        last429At: null,
        last429Detail: "",
      };
      const save = async (next: LimiterBucketState) => {
        inMemoryBuckets.set(bucketKey, next);
      };
      return await fn(cur, save);
    } finally {
      release();
    }
  },
};

const postgresLimiterStore: LimiterStore = {
  async withBucketLock(bucketKey, fn) {
    if (!process.env.DATABASE_URL) {
      return inMemoryLimiterStore.withBucketLock(bucketKey, fn);
    }
    const db = getDb();
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${bucketKey}))`);
      const todayPacific = getPacificDateString();
      await tx
        .insert(schema.geminiRateLimits)
        .values({
          bucketKey,
          pacificDate: todayPacific,
          callsToday: 0,
          recentTimestamps: [],
        })
        .onConflictDoNothing({ target: schema.geminiRateLimits.bucketKey });

      const [row] = await tx
        .select()
        .from(schema.geminiRateLimits)
        .where(eq(schema.geminiRateLimits.bucketKey, bucketKey))
        .limit(1);

      const state: LimiterBucketState = {
        bucketKey,
        pacificDate: row?.pacificDate ?? todayPacific,
        callsToday: row?.callsToday ?? 0,
        recentTimestamps: Array.isArray(row?.recentTimestamps) ? row.recentTimestamps : [],
        pausedUntil: row?.pausedUntil ?? null,
        pauseReason: row?.pauseReason ?? "",
        last429Type: row?.last429Type ?? null,
        last429At: row?.last429At ?? null,
        last429Detail: row?.last429Detail ?? "",
      };

      const save = async (next: LimiterBucketState) => {
        await tx
          .update(schema.geminiRateLimits)
          .set({
            pacificDate: next.pacificDate,
            callsToday: next.callsToday,
            recentTimestamps: next.recentTimestamps,
            pausedUntil: next.pausedUntil,
            pauseReason: next.pauseReason,
            last429Type: next.last429Type,
            last429At: next.last429At,
            last429Detail: next.last429Detail,
            updatedAt: new Date(),
          })
          .where(eq(schema.geminiRateLimits.bucketKey, bucketKey));
      };

      return fn(state, save);
    });
  },
};

export interface AcquireSlotResult {
  acquiredAtMs: number;
  callsToday: number;
  callsInLastMinute: number;
  remainingToday: number;
  nonLiveRemaining: number;
  rpdLimit: number;
  rpmLimit: number;
}

/**
 * Acquires a shared rate-limit slot across all processes using PostgreSQL advisory locks
 * and a 62s sliding window + Pacific-day budget with a 60-call reserve for live webhooks.
 */
export async function acquireGeminiSlot(params: {
  model?: string;
  callerType: GeminiCallerType;
  maxWaitMs?: number;
  store?: LimiterStore;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<AcquireSlotResult> {
  const model = params.model || getActiveGeminiModel();
  const bucketKey = getGeminiBucketKey(model);
  const rpmLimit = getValidatedGeminiRpm();
  const rpdLimit = getValidatedGeminiRpd();
  const store = params.store ?? postgresLimiterStore;
  const nowFn = params.nowFn ?? Date.now;
  const sleepFn = params.sleepFn ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxWaitMs = params.maxWaitMs ?? 120_000;
  const startMs = nowFn();

  while (true) {
    const outcome = await store.withBucketLock(bucketKey, async (state, save) => {
      const nowMs = nowFn();
      const nowDate = new Date(nowMs);
      const todayPacific = getPacificDateString(nowDate);

      let nextState = { ...state };
      if (nextState.pacificDate !== todayPacific) {
        nextState = {
          ...nextState,
          pacificDate: todayPacific,
          callsToday: 0,
          pausedUntil: null,
          pauseReason: "",
          recentTimestamps: [],
        };
      }

      if (nextState.pausedUntil && nextState.pausedUntil.getTime() > nowMs) {
        return {
          status: "paused" as const,
          retryAt: nextState.pausedUntil,
          reason: nextState.pauseReason || "Gemini daily quota paused",
        };
      }

      const effectiveLimit =
        params.callerType === "live_webhook"
          ? rpdLimit
          : Math.max(0, rpdLimit - GEMINI_LIVE_RESERVE);

      if (nextState.callsToday >= effectiveLimit) {
        const resetAt = getNextPacificMidnightReset(nowDate);
        if (params.callerType === "live_webhook") {
          nextState.pausedUntil = resetAt;
          nextState.pauseReason = `Gemini daily budget (${rpdLimit}) reached; pausing until ${resetAt.toISOString()}`;
          await save(nextState);
        }
        return {
          status: "budget_exhausted" as const,
          retryAt: resetAt,
          reason:
            params.callerType === "live_webhook"
              ? `Gemini daily budget (${rpdLimit}) reached`
              : `Non-live daily budget exhausted (${nextState.callsToday}/${rpdLimit}; ${GEMINI_LIVE_RESERVE} reserved for live webhooks)`,
        };
      }

      const cutoff = nowMs - SLIDING_WINDOW_MS;
      const recent = nextState.recentTimestamps.filter((ts) => ts > cutoff);

      if (recent.length < rpmLimit) {
        recent.push(nowMs);
        nextState.recentTimestamps = recent;
        nextState.callsToday += 1;
        await save(nextState);
        return {
          status: "acquired" as const,
          result: {
            acquiredAtMs: nowMs,
            callsToday: nextState.callsToday,
            callsInLastMinute: recent.length,
            remainingToday: Math.max(0, rpdLimit - nextState.callsToday),
            nonLiveRemaining: Math.max(0, rpdLimit - GEMINI_LIVE_RESERVE - nextState.callsToday),
            rpdLimit,
            rpmLimit,
          },
        };
      }

      const oldest = recent[0] ?? nowMs;
      const waitMs = Math.max(250, oldest + SLIDING_WINDOW_MS - nowMs + 150);
      if (nextState.recentTimestamps.length !== recent.length) {
        nextState.recentTimestamps = recent;
        await save(nextState);
      }
      return { status: "wait" as const, waitMs };
    });

    if (outcome.status === "acquired") {
      return outcome.result;
    }
    if (outcome.status === "paused" || outcome.status === "budget_exhausted") {
      throw new GeminiDailyBudgetError(outcome.reason, outcome.retryAt);
    }
    if (nowFn() - startMs + outcome.waitMs > maxWaitMs) {
      throw new GeminiRateWindowError(
        `Shared Gemini RPM window (${rpmLimit}/min) busy; retry in ${Math.ceil(outcome.waitMs / 1000)}s`,
        Math.ceil(outcome.waitMs / 1000)
      );
    }
    await sleepFn(outcome.waitMs);
  }
}

export async function recordGemini429(params: {
  model?: string;
  parsed: ParsedGemini429;
  store?: LimiterStore;
}): Promise<{ pausedUntil: Date | null; callsToday: number }> {
  const model = params.model || getActiveGeminiModel();
  const bucketKey = getGeminiBucketKey(model);
  const store = params.store ?? postgresLimiterStore;

  return store.withBucketLock(bucketKey, async (state, save) => {
    const now = new Date();
    const todayPacific = getPacificDateString(now);
    const next = { ...state };
    if (next.pacificDate !== todayPacific) {
      next.pacificDate = todayPacific;
      next.callsToday = 0;
    }
    next.last429Type = params.parsed.kind;
    next.last429At = now;
    next.last429Detail = `${params.parsed.metric}: ${params.parsed.reason}`.slice(0, 240);

    if (params.parsed.kind === "per_day") {
      const resetAt = getNextPacificMidnightReset(now);
      next.pausedUntil = resetAt;
      next.pauseReason = `Gemini daily quota exhausted (${params.parsed.metric}); pausing until ${resetAt.toISOString()}`;
    }

    await save(next);
    return { pausedUntil: next.pausedUntil, callsToday: next.callsToday };
  });
}

export interface GeminiLimiterStatus {
  model: string;
  rpmLimit: number;
  rpdLimit: number;
  liveReserve: number;
  callsLastMinute: number;
  callsToday: number;
  remainingToday: number;
  nonLiveRemaining: number;
  resetAtIso: string;
  resetAtIst: string;
  pausedUntil: string | null;
  pauseReason: string;
  last429Type: string | null;
  last429At: string | null;
  last429Detail: string;
  queueMode: "running" | "throttled" | "paused";
  summaryLine: string;
}

export async function getGeminiLimiterStatus(model?: string): Promise<GeminiLimiterStatus> {
  const activeModel = model || getActiveGeminiModel();
  const bucketKey = getGeminiBucketKey(activeModel);
  const rpmLimit = getValidatedGeminiRpm();
  const rpdLimit = getValidatedGeminiRpd();
  const now = new Date();
  const todayPacific = getPacificDateString(now);
  const resetAt = getNextPacificMidnightReset(now);

  const db = getDb();
  const [row] = await db
    .select()
    .from(schema.geminiRateLimits)
    .where(eq(schema.geminiRateLimits.bucketKey, bucketKey))
    .limit(1);

  const isSameDay = row?.pacificDate === todayPacific;
  const callsToday = isSameDay ? row?.callsToday ?? 0 : 0;
  const cutoff = now.getTime() - SLIDING_WINDOW_MS;
  const recent = (Array.isArray(row?.recentTimestamps) ? row.recentTimestamps : []).filter(
    (ts) => ts > cutoff
  );
  const pausedUntilDate = isSameDay && row?.pausedUntil && row.pausedUntil > now ? row.pausedUntil : null;
  const remainingToday = Math.max(0, rpdLimit - callsToday);
  const nonLiveRemaining = Math.max(0, rpdLimit - GEMINI_LIVE_RESERVE - callsToday);

  let queueMode: "running" | "throttled" | "paused" = "running";
  if (pausedUntilDate || remainingToday === 0) {
    queueMode = "paused";
  } else if (recent.length >= rpmLimit) {
    queueMode = "throttled";
  }

  return {
    model: activeModel,
    rpmLimit,
    rpdLimit,
    liveReserve: GEMINI_LIVE_RESERVE,
    callsLastMinute: recent.length,
    callsToday,
    remainingToday,
    nonLiveRemaining,
    resetAtIso: resetAt.toISOString(),
    resetAtIst: formatIstTime(resetAt),
    pausedUntil: pausedUntilDate ? pausedUntilDate.toISOString() : null,
    pauseReason: pausedUntilDate ? row?.pauseReason ?? "" : "",
    last429Type: row?.last429Type ?? null,
    last429At: row?.last429At ? row.last429At.toISOString() : null,
    last429Detail: row?.last429Detail ?? "",
    queueMode,
    summaryLine: `${remainingToday} calls left today, ${GEMINI_LIVE_RESERVE} reserved for live events`,
  };
}

/**
 * Enforces CLI guardrails: requires --allow-gemini, --max-calls=N, and checks non-reserved daily budget.
 */
export async function assertCliGeminiBudget(params: {
  allowGemini: boolean;
  maxCalls: number | null;
  scriptName: string;
  model?: string;
}): Promise<GeminiLimiterStatus> {
  if (!params.allowGemini) {
    throw new Error(
      `[${params.scriptName}] Refusing to call Gemini without explicit --allow-gemini flag.`
    );
  }
  if (!params.maxCalls || !Number.isInteger(params.maxCalls) || params.maxCalls <= 0) {
    throw new Error(
      `[${params.scriptName}] Refusing to call Gemini without explicit --max-calls=N (positive integer).`
    );
  }
  const status = await getGeminiLimiterStatus(params.model);
  if (status.pausedUntil) {
    throw new Error(
      `[${params.scriptName}] Active Gemini key/model is paused until ${status.resetAtIst}: ${status.pauseReason}`
    );
  }
  if (status.nonLiveRemaining < params.maxCalls) {
    throw new Error(
      `[${params.scriptName}] Insufficient non-reserved Gemini budget: requested max-calls=${params.maxCalls}, available=${status.nonLiveRemaining} (${status.callsToday}/${status.rpdLimit} used, ${GEMINI_LIVE_RESERVE} reserved for live webhooks).`
    );
  }
  return status;
}

/**
 * Clears stale global worker_control pause when the active key+model bucket is not paused.
 */
export async function clearStaleGlobalWorkerPause(model?: string): Promise<boolean> {
  const status = await getGeminiLimiterStatus(model);
  if (status.pausedUntil) return false;
  const db = getDb();
  const [wc] = await db
    .select({ pausedUntil: schema.workerControl.pausedUntil })
    .from(schema.workerControl)
    .where(eq(schema.workerControl.id, 1))
    .limit(1);
  if (wc?.pausedUntil) {
    await db
      .update(schema.workerControl)
      .set({ pausedUntil: null, pauseReason: "", updatedAt: new Date() })
      .where(eq(schema.workerControl.id, 1));
    return true;
  }
  return false;
}
