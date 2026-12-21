import { describe, it, expect, vi, beforeEach } from "vitest";

function collectFilterValues(node: unknown, seen = new Set<unknown>()): unknown[] {
  const out: unknown[] = [];
  if (!node || typeof node !== "object" || seen.has(node)) return out;
  seen.add(node);
  const obj = node as Record<string, unknown>;
  if ("value" in obj) out.push(obj.value);
  if (Array.isArray(obj.queryChunks)) {
    for (const c of obj.queryChunks) out.push(...collectFilterValues(c, seen));
  }
  if (Array.isArray(obj)) {
    for (const item of obj) out.push(...collectFilterValues(item, seen));
  }
  return out;
}

const mem = vi.hoisted(() => ({
  webhookEvents: [] as Array<{
    id: number;
    processStatus: string;
    error: string | null;
    classificationAttempts: number;
    processingStartedAt: Date | null;
    receivedAt: Date;
  }>,
  updatedSets: [] as Array<{ id: number; set: Record<string, unknown> }>,
}));

vi.mock("@/lib/queue/boss", () => ({
  getBoss: async () => ({
    createQueue: async () => {},
    send: async () => "job-id",
  }),
  QUEUE_NAMES: { PROCESS_WEBHOOK: "process_webhook" },
}));

vi.mock("@/db", async () => {
  const actualSchema = await vi.importActual<typeof import("@/db/schema")>("@/db/schema");
  return {
    schema: actualSchema,
    getDb: () => ({
      select: () => ({
        from: (tbl: unknown) => ({
          where: () => ({
            limit: async () => {
              if (tbl === actualSchema.webhookEvents) {
                return mem.webhookEvents.filter((e) => e.processStatus === "failed");
              }
              return [];
            },
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => ({
          where: (w: unknown) => {
            const filterVals = collectFilterValues(w);
            for (const ev of mem.webhookEvents) {
              if (filterVals.includes(ev.id)) {
                mem.updatedSets.push({ id: ev.id, set: vals });
                Object.assign(ev, vals);
              }
            }
            return {
              returning: async () => [],
              then: (res: (v: unknown) => void) => res([]),
            };
          },
        }),
      }),
    }),
  };
});

import { recoverTransientFailedWebhooks } from "@/lib/queue/recovery";

describe("Transient DB error webhook recovery", () => {
  beforeEach(() => {
    mem.updatedSets = [];
    mem.webhookEvents = [
      {
        id: 3500,
        processStatus: "failed",
        error: "timeout exceeded when trying to connect",
        classificationAttempts: 0,
        processingStartedAt: new Date("2026-12-19T14:17:50.371Z"),
        receivedAt: new Date(),
      },
      {
        id: 3501,
        processStatus: "failed",
        error: "Invalid webhook JSON syntax",
        classificationAttempts: 0,
        processingStartedAt: new Date(),
        receivedAt: new Date(),
      },
      {
        id: 3502,
        processStatus: "failed",
        error: "timeout exceeded when trying to connect",
        classificationAttempts: 5,
        processingStartedAt: new Date(),
        receivedAt: new Date(),
      },
    ];
  });

  it("resets transient DB timeout failures with <5 attempts back to pending and leaves non-transient/exhausted rows failed", async () => {
    const res = await recoverTransientFailedWebhooks(72, 5);
    expect(res.recoveredIds).toEqual([3500]);

    const ev3500 = mem.webhookEvents.find((e) => e.id === 3500)!;
    const ev3501 = mem.webhookEvents.find((e) => e.id === 3501)!;
    const ev3502 = mem.webhookEvents.find((e) => e.id === 3502)!;

    expect(ev3500.processStatus).toBe("pending");
    expect(ev3500.processingStartedAt).toBeNull();
    expect(ev3500.classificationAttempts).toBe(1);
    expect(ev3501.processStatus).toBe("failed");
    expect(ev3502.processStatus).toBe("failed");
  });
});
