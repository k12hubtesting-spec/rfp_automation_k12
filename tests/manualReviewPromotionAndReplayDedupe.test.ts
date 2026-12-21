import { describe, it, expect, vi, beforeEach } from "vitest";
import { sameMomentItemsMatch } from "@/lib/dedupe/sameMomentMatch";
import {
  findMatchingSameMomentChange,
  type SameMomentChangeCandidate,
} from "@/lib/pipeline/processWebhook";

function collectFilterValues(node: unknown): unknown[] {
  const out: unknown[] = [];
  if (!node || typeof node !== "object") return out;
  const obj = node as Record<string, unknown>;
  if ("value" in obj) out.push(obj.value);
  if (Array.isArray(obj.queryChunks)) {
    for (const c of obj.queryChunks) out.push(...collectFilterValues(c));
  }
  if (Array.isArray(obj)) {
    for (const item of obj) out.push(...collectFilterValues(item));
  }
  return out;
}

const mem = vi.hoisted(() => ({
  nextId: 300,
  changes: [] as Array<Record<string, unknown>>,
  assignments: [] as Array<Record<string, unknown>>,
  assignees: [
    { id: 1, name: "priyansh", tabName: "priyansh", userId: 7, sortOrder: 0, isActive: true },
    { id: 2, name: "daksh", tabName: "daksh", userId: 8, sortOrder: 1, isActive: true },
  ],
  settings: { id: 1, writesEnabled: false, roundRobinIndex: 0, startFrom: null },
}));

vi.mock("@/db", async () => {
  const actualSchema = await vi.importActual<typeof import("@/db/schema")>("@/db/schema");
  const makeRealTx = () => ({
    execute: async () => [],
    insert: (table: unknown) => ({
      values: (vals: Record<string, unknown>) => {
        const execInsert = () => {
          if (table === actualSchema.assignmentSettings) return [mem.settings];
          if (table === actualSchema.rfpAssignments) {
            const row = { id: mem.nextId++, ...vals };
            mem.assignments.push(row);
            return [row];
          }
          return [];
        };
        return {
          onConflictDoNothing: () => ({
            returning: async () => execInsert(),
          }),
          returning: async () => execInsert(),
        };
      },
    }),
    select: () => ({
      from: (table: unknown) => {
        let params: unknown[] = [];
        let joined = false;
        const chain: Record<string, unknown> = {
          leftJoin: () => {
            joined = true;
            return chain;
          },
          where: (w: unknown) => {
            params = collectFilterValues(w);
            return chain;
          },
          orderBy: () => chain,
          limit: async () => resolveSelect(),
          then: (res: (v: unknown) => void) => res(resolveSelect()),
        };
        function resolveSelect(): unknown[] {
          if (table === actualSchema.assignmentSettings) return [mem.settings];
          if (table === actualSchema.assignmentAssignees) return mem.assignees;
          if (table === actualSchema.rfpChanges) {
            if (joined) {
              const target =
                mem.changes.find((c) => params.includes(c.id)) ??
                mem.changes[mem.changes.length - 1];
              if (!target) return [];
              return [
                {
                  change: target,
                  school: {
                    id: 9623,
                    name: "Columbia County School District",
                    agencyId: 1487,
                    connectionId: 1,
                    pageUrl: "https://example.com",
                    normalizedUrl: "example.com",
                    isTest: false,
                  },
                  rfp: {
                    id: 4736,
                    canonicalKey: null,
                    agencyId: 1487,
                    sourcePageUrl: "https://example.com",
                    status: "open",
                  },
                },
              ];
            }
            return mem.changes.filter((c) => !params.includes(c.id));
          }
          if (table === actualSchema.rfpAssignments) {
            return mem.assignments.filter((a) => {
              if (a.status === "reassigned") return false;
              if (a.canonicalIdentity && params.includes(a.canonicalIdentity)) return true;
              if (a.rfpChangeId != null) {
                for (const p of params) {
                  if (Array.isArray(p) && p.includes(a.rfpChangeId)) return true;
                  if (p === a.rfpChangeId) return true;
                }
              }
              return false;
            });
          }
          return [];
        }
        return chain;
      },
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => [],
        }),
      }),
    }),
  });
  const tx = makeRealTx();
  return {
    getDb: () => ({
      transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      ...tx,
    }),
    schema: actualSchema,
  };
});

import { assignRfpChangeIfEligible } from "@/lib/sheets/assign";

describe("Same-moment replay & assignment deduplication", () => {
  const detectedAt = new Date("2026-12-17T13:35:35.000Z");

  beforeEach(() => {
    mem.nextId = 300;
    mem.changes = [];
    mem.assignments = [];
  });

  it("matches an empty-title Manual Review fallback/promoted change against a replayed classification", () => {
    const existing2244: SameMomentChangeCandidate = {
      id: 2244,
      changeKey: "old-hash-other",
      dedupeSignature: "pc:conn:1:school:9623:type:other:ref:0:day:2026-12-17",
      changeType: "new_rfp",
      rfpId: "",
      rfpTitle: "",
      reviewStatus: "reviewed",
      notes: "",
      adminCorrected: true,
      pipelineVersion: "v11",
      needsReclassify: false,
      rawDiff: {
        added_lines: ["CCSD Floor Covering Services HC-01-19-27A rev 1"],
        removed_lines: ["Contract for services"],
        edited_lines: [],
      },
    };

    const matched = findMatchingSameMomentChange([existing2244], new Set<number>(), {
      dedupeSignature:
        "pc:conn:1:school:9623:type:new_rfp:ref:ccsd floor covering services hc 01 19 27a rev 1:day:2026-12-17",
      itemKey: "new-hash-new-rfp",
      resolvedId: "",
      resolvedTitle: "CCSD Floor Covering Services HC-01-19-27A rev 1",
      cleanAddedLines: ["CCSD Floor Covering Services HC-01-19-27A rev 1"],
      cleanEditedNewLines: [],
    });

    expect(matched?.id).toBe(2244);
  });

  it("does not match two distinct RFP numbers from the same check diff", () => {
    const matched = sameMomentItemsMatch(
      {
        id: 100,
        rfpId: "BID-2026-01",
        rfpTitle: "Roof Replacement",
        rawDiff: { added_lines: ["BID-2026-01 Roof Replacement", "BID-2026-02 HVAC Upgrade"] },
      },
      {
        rfpId: "BID-2026-02",
        rfpTitle: "HVAC Upgrade",
        addedLines: ["BID-2026-01 Roof Replacement", "BID-2026-02 HVAC Upgrade"],
      }
    );
    expect(matched).toBe(false);
  });

  it("refuses a second assignment when a sibling same-moment change already owns a written empty-title assignment", async () => {
    const change2244 = {
      id: 2244,
      connectionId: 1,
      schoolId: 9623,
      agencyId: 1487,
      agencyName: "Columbia County School District",
      changeType: "new_rfp",
      needsReview: false,
      rfpTitle: "",
      rfpId: "",
      dueDate: "",
      dueDateParsed: "",
      summary: "Needs manual review",
      rfpRowId: null,
      detectedAt,
      rawDiff: { added_lines: ["CCSD Floor Covering Services HC-01-19-27A rev 1"] },
    };
    const change2331 = {
      id: 2331,
      connectionId: 1,
      schoolId: 9623,
      agencyId: 1487,
      agencyName: "Columbia County School District",
      changeType: "new_rfp",
      needsReview: false,
      rfpTitle: "CCSD Floor Covering Services HC-01-19-27A rev 1",
      rfpId: "",
      dueDate: "",
      dueDateParsed: "",
      summary: "Matched prior user feedback (new_rfp).",
      rfpRowId: 4736,
      detectedAt,
      rawDiff: { added_lines: ["CCSD Floor Covering Services HC-01-19-27A rev 1"] },
    };
    mem.changes.push(change2244, change2331);
    mem.assignments.push({
      id: 264,
      canonicalIdentity: "ag:1487:title::due:",
      rfpChangeId: 2244,
      schoolId: 9623,
      assigneeId: 1,
      assigneeName: "priyansh",
      tabName: "priyansh",
      status: "written",
      assignmentKind: "initial",
      isTest: false,
    });

    const result = await assignRfpChangeIfEligible({ rfpChangeId: 2331 });

    expect(result.assigned).toBe(false);
    expect(result.reason).toBe("already_assigned");
    expect(result.assignment?.id).toBe(264);
    expect(mem.assignments).toHaveLength(1);
  });
});
