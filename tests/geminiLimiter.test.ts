import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  acquireGeminiSlot,
  GeminiDailyBudgetError,
  getPacificDateString,
  getValidatedGeminiRpd,
  getValidatedGeminiRpm,
  parseGemini429,
  SLIDING_WINDOW_MS,
  type LimiterBucketState,
  type LimiterStore,
} from "../src/lib/pipeline/geminiLimiter";

function createInMemoryStore(): LimiterStore {
  const buckets = new Map<string, LimiterBucketState>();
  let mutex = Promise.resolve();

  return {
    async withBucketLock(bucketKey, fn) {
      const prev = mutex;
      let release!: () => void;
      mutex = new Promise<void>((r) => {
        release = r;
      });
      await prev;
      try {
        const cur = buckets.get(bucketKey) ?? {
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
          buckets.set(bucketKey, next);
        };
        return await fn(cur, save);
      } finally {
        release();
      }
    },
  };
}

describe("Shared Gemini Limiter, Budget & 429 Parser", () => {
  const origRpm = process.env.GEMINI_RPM;
  const origRpd = process.env.GEMINI_RPD;

  beforeEach(() => {
    process.env.GEMINI_RPM = "12";
    process.env.GEMINI_RPD = "500";
  });

  afterEach(() => {
    if (origRpm === undefined) delete process.env.GEMINI_RPM;
    else process.env.GEMINI_RPM = origRpm;
    if (origRpd === undefined) delete process.env.GEMINI_RPD;
    else process.env.GEMINI_RPD = origRpd;
  });

  it("rejects GEMINI_RPM > 15 and GEMINI_RPD > 500 at startup", () => {
    process.env.GEMINI_RPM = "16";
    expect(() => getValidatedGeminiRpm()).toThrow(/between 1 and 15/i);

    process.env.GEMINI_RPM = "12";
    expect(getValidatedGeminiRpm()).toBe(12);

    process.env.GEMINI_RPD = "501";
    expect(() => getValidatedGeminiRpd()).toThrow(/between 1 and 500/i);

    process.env.GEMINI_RPD = "500";
    expect(getValidatedGeminiRpd()).toBe(500);
  });

  it("never exceeds GEMINI_RPM across concurrent callers in any sliding window", async () => {
    process.env.GEMINI_RPM = "4";
    const store = createInMemoryStore();
    let fakeNow = Date.UTC(2026, 11, 11, 10, 0, 0);
    const acquiredTimes: number[] = [];

    const callers = Array.from({ length: 10 }, (_, idx) =>
      acquireGeminiSlot({
        model: "gemini-3.5-flash-lite",
        callerType: "backfill",
        store,
        maxWaitMs: 300_000,
        nowFn: () => fakeNow + idx,
        sleepFn: async (ms) => {
          fakeNow += ms;
        },
      }).then((res) => {
        acquiredTimes.push(res.acquiredAtMs);
      })
    );

    await Promise.all(callers);
    expect(acquiredTimes).toHaveLength(10);

    acquiredTimes.sort((a, b) => a - b);
    for (let i = 0; i < acquiredTimes.length; i++) {
      const inWindow = acquiredTimes.filter(
        (t) => t >= acquiredTimes[i] && t < acquiredTimes[i] + SLIDING_WINDOW_MS
      );
      expect(inWindow.length).toBeLessThanOrEqual(4);
    }
  });

  it("protects the 60-call daily reserve for live_webhook callers", async () => {
    process.env.GEMINI_RPM = "15";
    process.env.GEMINI_RPD = "70"; // non-live cap = 70 - 60 = 10
    const store = createInMemoryStore();
    let fakeNow = Date.UTC(2026, 11, 11, 10, 0, 0);

    for (let i = 0; i < 10; i++) {
      await acquireGeminiSlot({
        model: "gemini-3.5-flash-lite",
        callerType: "backfill",
        store,
        nowFn: () => fakeNow + i,
      });
    }

    await expect(
      acquireGeminiSlot({
        model: "gemini-3.5-flash-lite",
        callerType: "eval",
        store,
        nowFn: () => fakeNow + 20,
      })
    ).rejects.toThrow(GeminiDailyBudgetError);

    // Live webhook can still use the 60-call reserve
    const liveSlot = await acquireGeminiSlot({
      model: "gemini-3.5-flash-lite",
      callerType: "live_webhook",
      store,
      nowFn: () => fakeNow + 30,
    });
    expect(liveSlot.callsToday).toBe(11);
    expect(liveSlot.nonLiveRemaining).toBe(0);
  });

  it("parses Google 429 bodies for per-minute vs per-day vs ambiguous correctly", () => {
    const perMinuteBody = JSON.stringify({
      error: {
        code: 429,
        message: "Quota exceeded for quota metric 'Generate Content API requests per minute' and limit 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier'.",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [
              {
                quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier",
              },
            ],
          },
          {
            "@type": "type.googleapis.com/google.rpc.RetryInfo",
            retryDelay: "42s",
          },
        ],
      },
    });
    const m = parseGemini429(perMinuteBody, null, 120, 500);
    expect(m.kind).toBe("per_minute");
    expect(m.retryDelaySec).toBe(42);

    const perDayBody = JSON.stringify({
      error: {
        code: 429,
        message: "Quota exceeded for requests per day.",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [
              {
                quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
              },
            ],
          },
        ],
      },
    });
    const d = parseGemini429(perDayBody, null, 495, 500);
    expect(d.kind).toBe("per_day");

    // Ambiguous 429 at 200/500 is NOT treated as per-day
    const amb = parseGemini429(JSON.stringify({ error: { message: "Resource exhausted" } }), "25", 200, 500);
    expect(amb.kind).toBe("ambiguous");
    expect(amb.retryDelaySec).toBe(25);

    // Ambiguous 429 when our counter is at 500/500 IS treated as per-day
    const ambAtLimit = parseGemini429(JSON.stringify({ error: { message: "Resource exhausted" } }), null, 500, 500);
    expect(ambAtLimit.kind).toBe("per_day");
  });
});
