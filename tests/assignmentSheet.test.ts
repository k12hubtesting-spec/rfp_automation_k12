import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { loadGoogleServiceAccountCredentials } from "@/lib/sheets/credentials";
import {
  formatIstSheetDateHeader,
  parseTabColumnA,
  parseTabSheetRows,
  assignRfpChangeIfEligible,
  flushPendingAssignmentsToSheet,
  rewriteWrittenAssignmentLinksInSheet,
  resetAssignmentRuntimeStateForTests,
} from "@/lib/sheets/assign";
import { AssignSheetAdapter } from "@/lib/sheets/assignAdapter";

// ---- In-memory DB state for assignment engine tests ----
interface MemAssignee {
  id: number;
  name: string;
  tabName: string;
  userId: number | null;
  sortOrder: number;
  isActive: boolean;
}

interface MemChange {
  id: number;
  connectionId: number | null;
  schoolId: number | null;
  agencyId: number | null;
  agencyName: string;
  changeType: string;
  needsReview: boolean;
  rfpTitle: string;
  rfpId: string;
  dueDate: string;
  dueDateParsed: string;
  summary: string;
  rfpRowId: number | null;
  oldValue?: string;
  newValue?: string;
  detectedAt: Date;
}

interface MemAssignment {
  id: number;
  canonicalIdentity: string;
  rfpChangeId: number | null;
  rfpRowId: number | null;
  schoolId: number | null;
  connectionId: number | null;
  assigneeId: number;
  assigneeName: string;
  tabName: string;
  assignedDateIst: string;
  dateHeader: string;
  schoolName: string;
  rfpNumber: string;
  rfpTitle: string;
  portalUrl: string;
  assignmentKind: string;
  sheetStatusText: string;
  status: string;
  sheetRowNumber: number | null;
  sheetIndex: number | null;
  writeAttempts: number;
  lastError: string;
  assignedAt: Date;
  writtenAt: Date | null;
  reassignedFromId: number | null;
  isTest: boolean;
}

const mem = {
  assignees: [] as MemAssignee[],
  settings: {
    id: 1,
    writesEnabled: true,
    startFrom: new Date("2026-12-01T00:00:00Z"),
    lastAssignedAssigneeId: null as number | null,
    lastError: "",
    lastErrorAt: null as Date | null,
    sheetSchemaVersion: 2,
    updatedAt: new Date(),
  },
  changes: [] as MemChange[],
  schools: new Map<number, { id: number; name: string; agencyId: number | null; isTest: boolean; pageUrl: string }>(),
  assignments: [] as MemAssignment[],
  nextAssignmentId: 1,
  lockChain: Promise.resolve(),
};

function resetMem() {
  mem.assignees = [
    { id: 1, name: "daksh", tabName: "daksh", userId: 1, sortOrder: 1, isActive: true },
    { id: 2, name: "vansh", tabName: "vansh", userId: 2, sortOrder: 2, isActive: true },
    { id: 3, name: "priyansh", tabName: "priyansh", userId: 3, sortOrder: 3, isActive: true },
  ];
  mem.settings = {
    id: 1,
    writesEnabled: true,
    startFrom: new Date("2026-12-01T00:00:00Z"),
    lastAssignedAssigneeId: null,
    lastError: "",
    lastErrorAt: null,
    sheetSchemaVersion: 2,
    updatedAt: new Date(),
  };
  mem.changes = [];
  mem.schools = new Map([[10, { id: 10, name: "Test Unified SD", agencyId: 100, isTest: false, pageUrl: "https://example.edu/bids" }]]);
  mem.assignments = [];
  mem.nextAssignmentId = 1;
  mem.lockChain = Promise.resolve();
  resetAssignmentRuntimeStateForTests();
}

vi.mock("drizzle-orm", async () => {
  const actual = await vi.importActual<typeof import("drizzle-orm")>("drizzle-orm");
  return {
    ...actual,
    eq: (col: unknown, val: unknown) => ({ __op: "eq", col, val }),
    ne: (col: unknown, val: unknown) => ({ __op: "ne", col, val }),
    inArray: (col: unknown, vals: unknown[]) => ({ __op: "inArray", col, vals }),
    and: (...conds: unknown[]) => ({ __op: "and", conds }),
  };
});

function collectFilterValues(node: unknown, out: unknown[] = []): unknown[] {
  if (!node || typeof node !== "object") return out;
  const o = node as Record<string, unknown>;
  if (o.__op === "eq") out.push(o.val);
  else if (o.__op === "inArray" && Array.isArray(o.vals)) out.push(...o.vals);
  else if (o.__op === "and" && Array.isArray(o.conds)) {
    for (const c of o.conds) collectFilterValues(c, out);
  }
  return out;
}

vi.mock("@/db", () => {
  const makeTx = () => ({
    execute: async () => [],
    insert: (table: { __name: string }) => ({
      values: (vals: Record<string, unknown>) => {
        const execInsert = () => {
          if (table.__name === "assignmentSettings") {
            return [];
          }
          if (table.__name === "rfpAssignments") {
            const ci = String(vals.canonicalIdentity);
            const cid = (vals.rfpChangeId as number) ?? null;
            const kind = String(vals.assignmentKind ?? "initial");
            const dup = mem.assignments.find(
              (a) =>
                a.status !== "reassigned" &&
                ((kind === "initial" && a.canonicalIdentity === ci && a.assignmentKind === "initial") ||
                  (cid !== null && a.rfpChangeId === cid))
            );
            if (dup) return [];
            const row: MemAssignment = {
              id: mem.nextAssignmentId++,
              canonicalIdentity: ci,
              rfpChangeId: cid,
              rfpRowId: (vals.rfpRowId as number) ?? null,
              schoolId: (vals.schoolId as number) ?? null,
              connectionId: (vals.connectionId as number) ?? null,
              assigneeId: Number(vals.assigneeId),
              assigneeName: String(vals.assigneeName),
              tabName: String(vals.tabName),
              assignedDateIst: String(vals.assignedDateIst),
              dateHeader: String(vals.dateHeader),
              schoolName: String(vals.schoolName ?? ""),
              rfpNumber: String(vals.rfpNumber ?? ""),
              rfpTitle: String(vals.rfpTitle ?? ""),
              portalUrl: String(vals.portalUrl ?? ""),
              assignmentKind: kind,
              sheetStatusText: String(vals.sheetStatusText ?? "New"),
              status: String(vals.status ?? "pending_write"),
              sheetRowNumber: null,
              sheetIndex: null,
              writeAttempts: 0,
              lastError: "",
              assignedAt: (vals.assignedAt as Date) ?? new Date(),
              writtenAt: null,
              reassignedFromId: null,
              isTest: Boolean(vals.isTest),
            };
            mem.assignments.push(row);
            return [row];
          }
          return [];
        };
        return {
          onConflictDoNothing: () => ({
            returning: async () => execInsert(),
            then: (res: (v: unknown) => void) => res(execInsert()),
          }),
          returning: async () => execInsert(),
        };
      },
    }),
    select: () => ({
      from: (table: { __name: string }) => {
        const state: { tableName: string; params: unknown[] } = {
          tableName: table.__name,
          params: [],
        };
        const chain: Record<string, unknown> = {
          leftJoin: () => chain,
          where: (w: unknown) => {
            state.params = collectFilterValues(w);
            return chain;
          },
          orderBy: () => chain,
          limit: async () => resolveSelect(),
          then: (res: (v: unknown) => void) => res(resolveSelect()),
        };
        function resolveSelect(): unknown[] {
          if (state.tableName === "assignmentSettings") return [mem.settings];
          if (state.tableName === "assignmentAssignees") {
            return mem.assignees
              .filter((a) => a.isActive)
              .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
          }
          if (state.tableName === "rfpAssignments") {
            if (state.params.includes("manual_review")) {
              return mem.assignments
                .filter(
                  (a) =>
                    a.assignmentKind === "manual_review" &&
                    !a.isTest &&
                    a.reassignedFromId == null
                )
                .sort((a, b) => b.assignedAt.getTime() - a.assignedAt.getTime() || b.id - a.id);
            }
            if (state.params.includes("pending_write")) {
              return mem.assignments
                .filter(
                  (a) =>
                    a.status === "pending_write" &&
                    a.assignmentKind === "initial" &&
                    !a.isTest &&
                    a.reassignedFromId == null
                )
                .sort((a, b) => b.assignedAt.getTime() - a.assignedAt.getTime() || b.id - a.id);
            }
            return mem.assignments.filter((a) => {
              if (a.status === "reassigned") return false;
              return state.params.includes(a.canonicalIdentity) || (a.rfpChangeId !== null && state.params.includes(a.rfpChangeId));
            });
          }
          return [];
        }
        return chain;
      },
    }),
    update: (table: { __name: string }) => ({
      set: (vals: Record<string, unknown>) => ({
        where: (w: unknown) => {
          const execUpdate = async () => {
            if (table.__name === "assignmentSettings") {
              Object.assign(mem.settings, vals);
              return [mem.settings];
            }
            if (table.__name === "rfpAssignments") {
              const params = collectFilterValues(w);
              const updated: MemAssignment[] = [];
              for (const a of mem.assignments) {
                if (params.includes(a.id)) {
                  Object.assign(a, vals);
                  updated.push(a);
                }
              }
              return updated;
            }
            return [];
          };
          return {
            returning: async () => execUpdate(),
            then: (res: (v: unknown) => void) => res(execUpdate()),
          };
        },
      }),
    }),
  });

  return {
    getDb: () => ({
      transaction: async <T>(fn: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> => {
        // Serialize under advisory lock simulation
        const prev = mem.lockChain;
        let release!: () => void;
        mem.lockChain = new Promise<void>((r) => {
          release = r;
        });
        await prev;
        try {
          return await fn(makeTx());
        } finally {
          release();
        }
      },
      select: () => ({
        from: (table: { __name: string }) => {
          let params: unknown[] = [];
          const chain: Record<string, unknown> = {
            leftJoin: () => chain,
            where: (w: unknown) => {
              params = collectFilterValues(w);
              return chain;
            },
            orderBy: () => chain,
            limit: async () => resolveTopSelect(),
            then: (res: (v: unknown) => void) => res(resolveTopSelect()),
          };
          function resolveTopSelect(): unknown[] {
            if (table.__name === "assignmentSettings") return [mem.settings];
            if (table.__name === "rfpChanges") {
              const targetId = params.find((p) => typeof p === "number");
              const found = mem.changes.find((c) => c.id === targetId);
              if (!found) return [];
              const school = found.schoolId ? mem.schools.get(found.schoolId) ?? null : null;
              return [{ change: found, school, rfp: null }];
            }
            if (table.__name === "assignmentAssignees") {
              return mem.assignees;
            }
            if (table.__name === "rfpAssignments") {
              if (params.includes("written")) {
                return mem.assignments.filter((a) => !a.isTest && a.status === "written");
              }
              const includeFailed = params.includes("failed");
              return mem.assignments
                .filter((a) => !a.isTest && (a.status === "pending_write" || (includeFailed && a.status === "failed")))
                .sort((a, b) => a.assignedAt.getTime() - b.assignedAt.getTime() || a.id - b.id);
            }
            return [];
          }
          return chain;
        },
      }),
      update: (table: { __name: string }) => ({
        set: (vals: Record<string, unknown>) => ({
          where: async (w: unknown) => {
            if (table.__name === "assignmentSettings") {
              Object.assign(mem.settings, vals);
            } else if (table.__name === "rfpAssignments") {
              const params = collectFilterValues(w);
              for (const a of mem.assignments) {
                if (params.includes(a.id)) {
                  Object.assign(a, {
                    ...vals,
                    writeAttempts: typeof vals.writeAttempts === "object" ? a.writeAttempts + 1 : vals.writeAttempts ?? a.writeAttempts,
                  });
                }
              }
            }
          },
        }),
      }),
    }),
    schema: {
      assignmentAssignees: { __name: "assignmentAssignees", isActive: "isActive", sortOrder: "sortOrder", id: "id" },
      assignmentSettings: { __name: "assignmentSettings", id: "id", writesEnabled: "writesEnabled", sheetSchemaVersion: "sheetSchemaVersion" },
      rfpAssignments: {
        __name: "rfpAssignments",
        id: "id",
        canonicalIdentity: "canonicalIdentity",
        rfpChangeId: "rfpChangeId",
        assignmentKind: "assignmentKind",
        reassignedFromId: "reassignedFromId",
        status: "status",
        isTest: "isTest",
        assignedAt: "assignedAt",
        writeAttempts: "writeAttempts",
      },
      rfpChanges: { __name: "rfpChanges", id: "id", schoolId: "schoolId", rfpRowId: "rfpRowId" },
      schools: { __name: "schools", id: "id" },
      rfps: { __name: "rfps", id: "id" },
    },
  };
});

function createMockSheetAdapter(initialTabs: Record<string, string[][]> = {}): {
  adapter: AssignSheetAdapter;
  tabs: Record<string, string[][]>;
  formattedHeaders: Array<{ sheetId: number; rowIndex0: number }>;
  failNextWriteForTab: Set<string>;
} {
  const tabs: Record<string, string[][]> = {};
  for (const [k, v] of Object.entries(initialTabs)) {
    tabs[k] = v.map((r) => [...r]);
  }
  const sheetIds = new Map<string, number>();
  let nextSheetId = 1;
  for (const name of Object.keys(tabs)) sheetIds.set(name, nextSheetId++);
  const formattedHeaders: Array<{ sheetId: number; rowIndex0: number }> = [];
  const failNextWriteForTab = new Set<string>();

  function parseTabFromRange(range: string): { tab: string; a1: string } {
    const bang = range.indexOf("!");
    const rawTab = range.slice(0, bang).replace(/^'|'$/g, "").replace(/''/g, "'");
    const a1 = range.slice(bang + 1);
    return { tab: rawTab, a1 };
  }

  const adapter: AssignSheetAdapter = {
    async getSheetMap() {
      return new Map(sheetIds);
    },
    async ensureTabs(names: string[]) {
      for (const n of names) {
        if (!tabs[n]) {
          tabs[n] = [];
          sheetIds.set(n, nextSheetId++);
        }
      }
      return new Map(sheetIds);
    },
    async getRangeValues(range: string) {
      const { tab, a1 } = parseTabFromRange(range);
      const grid = tabs[tab] ?? [];
      if (a1 === "A:A") {
        return grid.map((r) => [String(r[0] ?? "")]);
      }
      return grid.map((r) => r.map((c) => String(c ?? "")));
    },
    async appendRange(range: string, rows: Array<Array<string | number>>) {
      const { tab } = parseTabFromRange(range);
      if (!tabs[tab]) tabs[tab] = [];
      for (const r of rows) tabs[tab].push(r.map((c) => String(c)));
    },
    async batchUpdateValues(data) {
      for (const item of data) {
        const { tab, a1 } = parseTabFromRange(item.range);
        if (failNextWriteForTab.has(tab)) {
          failNextWriteForTab.delete(tab);
          throw new Error("Simulated Sheets API 503 error");
        }
        const m = a1.match(/^A(\d+):E(\d+)$/);
        if (m) {
          const startRow1 = Number(m[1]);
          if (!tabs[tab]) tabs[tab] = [];
          for (let i = 0; i < item.values.length; i++) {
            const rowIdx0 = startRow1 - 1 + i;
            while (tabs[tab].length <= rowIdx0) tabs[tab].push([]);
            tabs[tab][rowIdx0] = item.values[i]!.map((c) => String(c));
          }
          continue;
        }
        const mCell = a1.match(/^([A-F])(\d+)$/);
        if (mCell) {
          const colIdx0 = mCell[1]!.charCodeAt(0) - "A".charCodeAt(0);
          const rowIdx0 = Number(mCell[2]) - 1;
          if (!tabs[tab]) tabs[tab] = [];
          while (tabs[tab].length <= rowIdx0) tabs[tab].push([]);
          while (tabs[tab][rowIdx0]!.length <= colIdx0) tabs[tab][rowIdx0]!.push("");
          tabs[tab][rowIdx0]![colIdx0] = String(item.values[0]?.[0] ?? "");
          continue;
        }
        const mF = a1.match(/^A(\d+):F(\d+)$/);
        if (!mF) continue;
        const startRow1 = Number(mF[1]);
        if (!tabs[tab]) tabs[tab] = [];
        for (let i = 0; i < item.values.length; i++) {
          const rowIdx0 = startRow1 - 1 + i;
          while (tabs[tab].length <= rowIdx0) tabs[tab].push([]);
          tabs[tab][rowIdx0] = item.values[i]!.map((c) => String(c));
        }
      }
    },
    async formatDateHeaderRow(sheetId: number, rowIndex0: number) {
      formattedHeaders.push({ sheetId, rowIndex0 });
    },
    async deleteRows(sheetId: number, start0: number, end0: number) {
      const entry = [...sheetIds.entries()].find(([, sid]) => sid === sheetId);
      if (!entry) return;
      const [tab] = entry;
      tabs[tab]?.splice(start0, end0 - start0);
    },
  };

  return { adapter, tabs, formattedHeaders, failNextWriteForTab };
}

describe("Assignment Sheet Engine & Rules", () => {
  beforeEach(() => {
    resetMem();
    process.env.SHEETS_ASSIGN_ENABLED = "true";
  });

  it("rotates round-robin over 9 RFPs as daksh, vansh, priyansh x3", async () => {
    const order: string[] = [];
    for (let i = 1; i <= 9; i++) {
      mem.changes.push({
        id: i,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: `RFP Title ${i}`,
        rfpId: `RFP-${i}`,
        dueDate: "2027-02-01",
        dueDateParsed: "2027-02-01",
        summary: `Summary ${i}`,
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:00:00Z"),
      });
      const res = await assignRfpChangeIfEligible({ rfpChangeId: i });
      expect(res.assigned).toBe(true);
      order.push(res.assignment!.assigneeName);
    }
    expect(order).toEqual([
      "daksh", "vansh", "priyansh",
      "daksh", "vansh", "priyansh",
      "daksh", "vansh", "priyansh",
    ]);
  });

  it("assigns 20 concurrent events exactly once with perfect rotation", async () => {
    for (let i = 1; i <= 20; i++) {
      mem.changes.push({
        id: i,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: `Concurrent RFP ${i}`,
        rfpId: `CONC-${i}`,
        dueDate: "2027-02-01",
        dueDateParsed: "2027-02-01",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:00:00Z"),
      });
    }

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, idx) => assignRfpChangeIfEligible({ rfpChangeId: idx + 1 }))
    );

    expect(results.every((r) => r.assigned)).toBe(true);
    expect(mem.assignments).toHaveLength(20);
    const names = mem.assignments.map((a) => a.assigneeName);
    const counts = {
      daksh: names.filter((n) => n === "daksh").length,
      vansh: names.filter((n) => n === "vansh").length,
      priyansh: names.filter((n) => n === "priyansh").length,
    };
    expect(counts).toEqual({ daksh: 7, vansh: 7, priyansh: 6 });
  });

  it("assigns the same RFP identity only once across two sources", async () => {
    mem.changes.push(
      {
        id: 1,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Bus Fleet Electrification",
        rfpId: "RFP-2027-55",
        dueDate: "2027-03-01",
        dueDateParsed: "2027-03-01",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:00:00Z"),
      },
      {
        id: 2,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Bus Fleet Electrification (Duplicate Source)",
        rfpId: "RFP 2027-55",
        dueDate: "2027-03-01",
        dueDateParsed: "2027-03-01",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:05:00Z"),
      }
    );

    const r1 = await assignRfpChangeIfEligible({ rfpChangeId: 1 });
    const r2 = await assignRfpChangeIfEligible({ rfpChangeId: 2 });
    expect(r1.assigned).toBe(true);
    expect(r2.assigned).toBe(false);
    expect(r2.reason).toBe("already_assigned");
    expect(mem.assignments).toHaveLength(1);
  });

  it("skips an inactive person", async () => {
    mem.assignees[1]!.isActive = false; // vansh inactive
    const assigned: string[] = [];
    for (let i = 1; i <= 4; i++) {
      mem.changes.push({
        id: i,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: `RFP ${i}`,
        rfpId: `ACT-${i}`,
        dueDate: "2027-02-01",
        dueDateParsed: "2027-02-01",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:00:00Z"),
      });
      const r = await assignRfpChangeIfEligible({ rfpChangeId: i });
      assigned.push(r.assignment!.assigneeName);
    }
    expect(assigned).toEqual(["daksh", "priyansh", "daksh", "priyansh"]);
  });

  it("skips past-due items, assigns manual review items web-only without writing to sheets, and promotes to sheet once confirmed", async () => {
    mem.changes.push(
      {
        id: 1,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Old Bid",
        rfpId: "OLD-1",
        dueDate: "2025-01-01",
        dueDateParsed: "2025-01-01",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:00:00Z"),
      },
      {
        id: 2,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: true,
        rfpTitle: "Uncertain Bid A",
        rfpId: "UNC-2",
        dueDate: "2027-05-01",
        dueDateParsed: "2027-05-01",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:00:00Z"),
      },
      {
        id: 3,
        connectionId: 1,
        schoolId: 11,
        agencyId: 101,
        agencyName: "North Unified SD",
        changeType: "other",
        needsReview: true,
        rfpTitle: "Uncertain Bid B",
        rfpId: "UNC-3",
        dueDate: "2027-05-01",
        dueDateParsed: "2027-05-01",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:05:00Z"),
      }
    );

    const pastDueRes = await assignRfpChangeIfEligible({
      rfpChangeId: 1,
      now: new Date("2026-12-11T10:00:00Z"),
    });
    expect(pastDueRes.assigned).toBe(false);
    expect(pastDueRes.reason).toContain("past_due");

    const reviewResA = await assignRfpChangeIfEligible({ rfpChangeId: 2 });
    const reviewResB = await assignRfpChangeIfEligible({ rfpChangeId: 3 });
    expect(reviewResA.assigned).toBe(true);
    expect(reviewResA.assignment!.assignmentKind).toBe("manual_review");
    expect(reviewResA.assignment!.status).toBe("web_only");
    expect(reviewResA.assignment!.assigneeName).toBe("daksh");

    expect(reviewResB.assigned).toBe(true);
    expect(reviewResB.assignment!.assignmentKind).toBe("manual_review");
    expect(reviewResB.assignment!.status).toBe("web_only");
    expect(reviewResB.assignment!.assigneeName).toBe("vansh");

    // Web-only manual review items must NEVER be written to Google Sheets while in Manual Review
    const mock = createMockSheetAdapter({});
    const flushWhilePendingReview = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flushWhilePendingReview.written).toBe(0);
    expect(mock.tabs.daksh).toBeUndefined();

    // User confirms item 2 as New RFP -> promotes web_only row to pending_write and writes to Sheet
    mem.changes[1]!.needsReview = false;
    const confirmedRes = await assignRfpChangeIfEligible({
      rfpChangeId: 2,
      respectStartFrom: false,
      preferredUserId: 2, // vansh confirms it
    });
    expect(confirmedRes.assigned).toBe(true);
    expect(confirmedRes.assignment!.assignmentKind).toBe("initial");
    expect(confirmedRes.assignment!.status).toBe("pending_write");
    expect(confirmedRes.assignment!.assigneeName).toBe("vansh");

    const flushAfterConfirm = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flushAfterConfirm.written).toBe(1);
    expect(mock.tabs.vansh).toHaveLength(2);
    expect(mock.tabs.vansh[1]![1]).toBe("Test Unified SD");
  });

  it("formats IST date headers and restarts index at 1 on a new date, and increments 1 then 2 on same date", async () => {
    const day1 = new Date("2026-12-10T09:00:00Z"); // Thursday 12/10/2026 in IST
    const day2 = new Date("2026-12-11T09:00:00Z"); // Friday 12/11/2026 in IST
    expect(formatIstSheetDateHeader(day1).headerText).toBe("Thursday 12/10/2026");
    expect(formatIstSheetDateHeader(day2).headerText).toBe("Friday 12/11/2026");

    mem.settings.sheetSchemaVersion = 1;
    const mock = createMockSheetAdapter({ daksh: [], vansh: [], priyansh: [] });
    // Two assignments to daksh on day1, then one on day2
    mem.assignments.push(
      {
        id: 1,
        canonicalIdentity: "c1",
        rfpChangeId: 101,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-10",
        dateHeader: "Thursday 12/10/2026",
        schoolName: "School A",
        rfpNumber: "R-1",
        rfpTitle: "Title 1",
        portalUrl: "https://portal.example/rfp/101",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: day1,
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      },
      {
        id: 2,
        canonicalIdentity: "c2",
        rfpChangeId: 102,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-10",
        dateHeader: "Thursday 12/10/2026",
        schoolName: "School B",
        rfpNumber: "R-2",
        rfpTitle: "Title 2",
        portalUrl: "https://portal.example/rfp/102",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date(day1.getTime() + 1000),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      }
    );

    const flush1 = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flush1.written).toBe(2);
    expect(mock.tabs.daksh).toEqual([
      ["Thursday 12/10/2026", "", "", "", ""],
      ["1", "School A", "R-1", "https://portal.example/rfp/101", "Title 1"],
      ["2", "School B", "R-2", "https://portal.example/rfp/102", "Title 2"],
    ]);

    // Add a third assignment on day2
    mem.assignments.push({
      id: 3,
      canonicalIdentity: "c3",
      rfpChangeId: 103,
      rfpRowId: null,
      schoolId: 10,
      connectionId: 1,
      assigneeId: 1,
      assigneeName: "daksh",
      tabName: "daksh",
      assignedDateIst: "2026-12-11",
      dateHeader: "Friday 12/11/2026",
      schoolName: "School C",
      rfpNumber: "R-3",
      rfpTitle: "Title 3",
      portalUrl: "https://portal.example/rfp/103",
      assignmentKind: "initial",
      sheetStatusText: "New",
      status: "pending_write",
      sheetRowNumber: null,
      sheetIndex: null,
      writeAttempts: 0,
      lastError: "",
      assignedAt: day2,
      writtenAt: null,
      reassignedFromId: null,
      isTest: false,
    });

    const flush2 = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flush2.written).toBe(1);
    expect(mock.tabs.daksh).toEqual([
      ["Thursday 12/10/2026", "", "", "", ""],
      ["1", "School A", "R-1", "https://portal.example/rfp/101", "Title 1"],
      ["2", "School B", "R-2", "https://portal.example/rfp/102", "Title 2"],
      [],
      ["Friday 12/11/2026", "", "", "", ""],
      ["1", "School C", "R-3", "https://portal.example/rfp/103", "Title 3"],
    ]);
  });

  it("handles failed writes and retries in order without duplicates", async () => {
    const mock = createMockSheetAdapter({ daksh: [] });
    mock.failNextWriteForTab.add("daksh");

    mem.assignments.push({
      id: 1,
      canonicalIdentity: "c-retry",
      rfpChangeId: 201,
      rfpRowId: null,
      schoolId: 10,
      connectionId: 1,
      assigneeId: 1,
      assigneeName: "daksh",
      tabName: "daksh",
      assignedDateIst: "2026-12-11",
      dateHeader: "Friday 12/11/2026",
      schoolName: "Retry SD",
      rfpNumber: "R-201",
      rfpTitle: "Retry RFP",
      portalUrl: "https://portal.example/rfp/201",
      assignmentKind: "initial",
      sheetStatusText: "New",
      status: "pending_write",
      sheetRowNumber: null,
      sheetIndex: null,
      writeAttempts: 0,
      lastError: "",
      assignedAt: new Date("2026-12-11T10:00:00Z"),
      writtenAt: null,
      reassignedFromId: null,
      isTest: false,
    });

    const res1 = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(res1.failed).toBe(1);
    expect(mem.assignments[0]!.status).toBe("failed");

    const res2 = await flushPendingAssignmentsToSheet({ adapter: mock.adapter, includeFailed: true });
    expect(res2.written).toBe(1);
    expect(mem.assignments[0]!.status).toBe("written");
    expect(mock.tabs.daksh).toHaveLength(2);
  });

  it("preserves a top SR. NO. column header row when flushing pending assignments", async () => {
    const mock = createMockSheetAdapter({
      daksh: [
        ["SR. NO.", "SCHOOL NAME", "RFP ID", "RFP MONITOR LINK", "RFP TITLE", "RFP STATUS"],
      ],
    });
    mem.assignments.push({
      id: 1,
      canonicalIdentity: "c-hdr",
      rfpChangeId: 202,
      rfpRowId: null,
      schoolId: 10,
      connectionId: 1,
      assigneeId: 1,
      assigneeName: "daksh",
      tabName: "daksh",
      assignedDateIst: "2026-12-16",
      dateHeader: "Wednesday 12/16/2026",
      schoolName: "Header SD",
      rfpNumber: "R-202",
      rfpTitle: "Header RFP",
      portalUrl: "https://portal.example/rfp/202",
      assignmentKind: "initial",
      sheetStatusText: "New",
      status: "pending_write",
      sheetRowNumber: null,
      sheetIndex: null,
      writeAttempts: 0,
      lastError: "",
      assignedAt: new Date("2026-12-16T05:00:00Z"),
      writtenAt: null,
      reassignedFromId: null,
      isTest: false,
    });

    const res = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(res.written).toBe(1);
    expect(res.failed).toBe(0);
    expect(mock.tabs.daksh).toHaveLength(3);
    expect(mock.tabs.daksh[0]).toEqual([
      "SR. NO.",
      "SCHOOL NAME",
      "RFP ID",
      "RFP MONITOR LINK",
      "RFP TITLE",
      "RFP STATUS",
    ]);
    expect(mock.tabs.daksh[1]![0]).toBe("Wednesday 12/16/2026");
    expect(mock.tabs.daksh[2]![0]).toBe("1");
    expect(mock.formattedHeaders).toEqual([{ sheetId: 1, rowIndex0: 1 }]);
  });

  it("handles human-edited manual entries, flexible dates, blank rows, and custom notes without error", () => {
    const validWithHumanRow = parseTabColumnA("daksh", [
      ["Friday 12/11/2026"],
      ["1"],
      ["2"], // human added row 2
    ]);
    expect(validWithHumanRow.lastUsedRow).toBe(3);
    expect(validWithHumanRow.lastIndexInCurrentBlock).toBe(2);

    // Top column header row like "SR. NO." at A1 is allowed before date blocks
    const headerOnly = parseTabColumnA("daksh", [["SR. NO."]]);
    expect(headerOnly).toEqual({
      lastUsedRow: 1,
      currentHeader: null,
      lastIndexInCurrentBlock: 0,
    });

    const headerWithBlock = parseTabColumnA("daksh", [
      ["SR. NO."],
      [""],
      ["Tuesday 12/15/2026"],
      ["1"],
      [""], // blank row inserted manually inside block
      ["2."],
    ]);
    expect(headerWithBlock).toEqual({
      lastUsedRow: 6,
      currentHeader: { row: 3, text: "Tuesday 12/15/2026" },
      lastIndexInCurrentBlock: 2,
    });

    // Standalone manual section note never throws SheetLayoutError
    const withManualBanner = parseTabColumnA("daksh", [["Friday 12/11/2026"], ["1"], ["HUMAN_NOTE"]]);
    expect(withManualBanner).toEqual({
      lastUsedRow: 3,
      currentHeader: { row: 3, text: "HUMAN_NOTE" },
      lastIndexInCurrentBlock: 0,
    });

    // Manual rows filled in Columns B..F with Column A blank or labeled "Manual" advance lastUsedRow
    const withBlankColAManualRows = parseTabSheetRows("daksh", [
      ["SR. NO.", "SCHOOL NAME", "RFP ID", "RFP MONITOR LINK", "RFP TITLE", "RFP STATUS"],
      ["12/17/2026"],
      ["1", "Auto SD", "R-1", "https://portal.example/rfp/1", "Auto Bid", "New"],
      ["", "Manual Blank A SD", "M-1", "https://manual.example/1", "Manual Bid", "Manual"],
      ["Manual", "Manual Tagged SD", "M-2", "https://manual.example/2", "Manual Bid 2", "Manual"],
    ]);
    expect(withBlankColAManualRows).toEqual({
      lastUsedRow: 5,
      currentHeader: { row: 2, text: "12/17/2026" },
      lastIndexInCurrentBlock: 3,
    });
  });

  it("assigns index 6 automatically after 4 auto rows plus a 5th manual entry (numbered or unnumbered)", async () => {
    const mock = createMockSheetAdapter({
      daksh: [
        ["Thursday 12/17/2026"],
        ["1", "County of Mecklenburg", "487", "https://rfpautomationk12.vercel.app/rfp/1920", "Phase 1", "New"],
        ["2", "Isothermal CC", "102", "https://rfpautomationk12.vercel.app/rfp/1923", "Lighting", "New"],
        ["3", "Jordan District", "27CA13", "https://rfpautomationk12.vercel.app/rfp/1956", "Locks", "New"],
        ["4", "Richland 01", "RFP 2027-008", "https://rfpautomationk12.vercel.app/rfp/2124", "Amendment 1", "Updated: addendum"],
        ["5", "Manual Fifth District", "M-5", "https://manual.example/5", "Manual Entry 5", "Manual"],
      ],
      vansh: [
        ["Thursday 12/17/2026"],
        ["1", "District 1", "R-1", "https://rfpautomationk12.vercel.app/rfp/1", "Bid 1", "New"],
        ["2", "District 2", "R-2", "https://rfpautomationk12.vercel.app/rfp/2", "Bid 2", "New"],
        ["3", "District 3", "R-3", "https://rfpautomationk12.vercel.app/rfp/3", "Bid 3", "New"],
        ["4", "District 4", "R-4", "https://rfpautomationk12.vercel.app/rfp/4", "Bid 4", "New"],
        ["", "Manual Fifth Without Number", "M-5B", "https://manual.example/5b", "Manual Entry 5b", "Manual"],
      ],
    });

    mem.assignments.push(
      {
        id: 10,
        canonicalIdentity: "c-six-1",
        rfpChangeId: 401,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-17",
        dateHeader: "Thursday 12/17/2026",
        schoolName: "Sixth Auto SD",
        rfpNumber: "R-401",
        rfpTitle: "Auto Sixth Bid",
        portalUrl: "https://rfpautomationk12.vercel.app/rfp/401",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-17T07:00:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      },
      {
        id: 11,
        canonicalIdentity: "c-six-2",
        rfpChangeId: 402,
        rfpRowId: null,
        schoolId: 11,
        connectionId: 1,
        assigneeId: 2,
        assigneeName: "vansh",
        tabName: "vansh",
        assignedDateIst: "2026-12-17",
        dateHeader: "Thursday 12/17/2026",
        schoolName: "Sixth Auto SD (After Unnumbered Manual 5th)",
        rfpNumber: "R-402",
        rfpTitle: "Auto Sixth Bid B",
        portalUrl: "https://rfpautomationk12.vercel.app/rfp/402",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-17T07:01:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      }
    );

    const res = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(res.written).toBe(2);
    expect(res.failed).toBe(0);
    expect(res.errors).toEqual([]);
    expect(mock.tabs.daksh[5]![1]).toBe("Manual Fifth District");
    expect(mock.tabs.daksh[6]).toEqual(["6", "Sixth Auto SD", "R-401", "https://rfpautomationk12.vercel.app/rfp/401", "Auto Sixth Bid", "New"]);
    expect(mock.tabs.vansh[5]![1]).toBe("Manual Fifth Without Number");
    expect(mock.tabs.vansh[6]).toEqual(["6", "Sixth Auto SD (After Unnumbered Manual 5th)", "R-402", "https://rfpautomationk12.vercel.app/rfp/402", "Auto Sixth Bid B", "New"]);
  });

  it("flushes auto-assignments cleanly below manual sheet entries without overwriting or throwing layout errors", async () => {
    const mock = createMockSheetAdapter({
      daksh: [
        ["SR. NO.", "SCHOOL NAME", "RFP ID", "RFP MONITOR LINK", "RFP TITLE", "RFP STATUS"],
        ["Thursday 12/17/2026"],
        ["1", "Auto First SD", "R-1", "https://portal.example/rfp/1", "First Bid", "New"],
        [], // blank separator added manually
        ["", "Manual Unnumbered SD", "M-10", "https://manual.example/10", "Manual Bid 10", "Manual"],
        ["Manual", "Manual Label SD", "M-11", "https://manual.example/11", "Manual Bid 11", "Manual"],
      ],
      vansh: [
        ["Manual Top SD", "Manual Without Header SD", "M-20", "https://manual.example/20", "Manual Pre-Header", "Manual"],
      ],
      priyansh: [
        ["12/17/2026"],
        ["1", "Priyansh Manual SD", "M-30", "https://manual.example/30", "Manual Today Block", "Manual"],
      ],
    });

    mem.assignments.push(
      {
        id: 1,
        canonicalIdentity: "c-man-1",
        rfpChangeId: 301,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-17",
        dateHeader: "Thursday 12/17/2026",
        schoolName: "Auto Second SD",
        rfpNumber: "R-301",
        rfpTitle: "Auto Bid 301",
        portalUrl: "https://portal.example/rfp/301",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-17T06:00:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      },
      {
        id: 2,
        canonicalIdentity: "c-man-2",
        rfpChangeId: 302,
        rfpRowId: null,
        schoolId: 11,
        connectionId: 1,
        assigneeId: 2,
        assigneeName: "vansh",
        tabName: "vansh",
        assignedDateIst: "2026-12-17",
        dateHeader: "Thursday 12/17/2026",
        schoolName: "Auto After PreHeader Manual SD",
        rfpNumber: "R-302",
        rfpTitle: "Auto Bid 302",
        portalUrl: "https://portal.example/rfp/302",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-17T06:01:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      },
      {
        id: 3,
        canonicalIdentity: "c-man-3",
        rfpChangeId: 303,
        rfpRowId: null,
        schoolId: 12,
        connectionId: 1,
        assigneeId: 3,
        assigneeName: "priyansh",
        tabName: "priyansh",
        assignedDateIst: "2026-12-17",
        dateHeader: "Thursday 12/17/2026",
        schoolName: "Auto Under Flexible Today Date SD",
        rfpNumber: "R-303",
        rfpTitle: "Auto Bid 303",
        portalUrl: "https://portal.example/rfp/303",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-17T06:02:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      }
    );

    const res = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(res.written).toBe(3);
    expect(res.failed).toBe(0);
    expect(res.errors).toEqual([]);

    // daksh: manual rows at index 4 & 5 preserved; auto row placed at row 7 with Sr. No. 4 (1 auto + 2 unnumbered manual + new 4th)
    expect(mock.tabs.daksh[4]).toEqual(["", "Manual Unnumbered SD", "M-10", "https://manual.example/10", "Manual Bid 10", "Manual"]);
    expect(mock.tabs.daksh[5]).toEqual(["Manual", "Manual Label SD", "M-11", "https://manual.example/11", "Manual Bid 11", "Manual"]);
    expect(mock.tabs.daksh[6]).toEqual(["4", "Auto Second SD", "R-301", "https://portal.example/rfp/301", "Auto Bid 301", "New"]);

    // vansh: unheaded manual row preserved at row 1, blank row 2, auto header at row 3, auto data at row 4
    expect(mock.tabs.vansh[0]![1]).toBe("Manual Without Header SD");
    expect(mock.tabs.vansh[2]![0]).toBe("Thursday 12/17/2026");
    expect(mock.tabs.vansh[3]).toEqual(["1", "Auto After PreHeader Manual SD", "R-302", "https://portal.example/rfp/302", "Auto Bid 302", "New"]);

    // priyansh: manual "12/17/2026" recognized as Thursday 12/17/2026 so auto row continues as Sr. No. 2
    expect(mock.tabs.priyansh[1]![1]).toBe("Priyansh Manual SD");
    expect(mock.tabs.priyansh[2]).toEqual(["2", "Auto Under Flexible Today Date SD", "R-303", "https://portal.example/rfp/303", "Auto Bid 303", "New"]);
  });

  it("loads credentials from file path and inline JSON, and throws clear error on missing file without leaking path", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rfp-sa-test-"));
    const keyPath = path.join(tmpDir, "secret-sa.json");
    const fakeCreds = JSON.stringify({
      type: "service_account",
      client_email: "svc@example.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n",
    });
    fs.writeFileSync(keyPath, fakeCreds, "utf-8");

    const prevFile = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    const prevJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    try {
      // 1. File path via GOOGLE_SERVICE_ACCOUNT_FILE
      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = keyPath;
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = "";
      expect(loadGoogleServiceAccountCredentials()?.clientEmail).toBe("svc@example.iam.gserviceaccount.com");

      // 2. File path via GOOGLE_SERVICE_ACCOUNT_JSON
      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = "";
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = keyPath;
      expect(loadGoogleServiceAccountCredentials()?.clientEmail).toBe("svc@example.iam.gserviceaccount.com");

      // 3. Inline JSON via GOOGLE_SERVICE_ACCOUNT_JSON
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = fakeCreds;
      expect(loadGoogleServiceAccountCredentials()?.clientEmail).toBe("svc@example.iam.gserviceaccount.com");

      // 4. Inline JSON via GOOGLE_SERVICE_ACCOUNT_FILE (e.g. serverless env like Vercel)
      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = fakeCreds;
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = "";
      expect(loadGoogleServiceAccountCredentials()?.clientEmail).toBe("svc@example.iam.gserviceaccount.com");

      // 4b. Quoted JSON & escaped \\n in private_key via GOOGLE_SERVICE_ACCOUNT_FILE
      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = `'${fakeCreds.replace("\\n", "\\\\n")}'`;
      const loadedQuoted = loadGoogleServiceAccountCredentials();
      expect(loadedQuoted?.clientEmail).toBe("svc@example.iam.gserviceaccount.com");
      expect(String(loadedQuoted?.credentials.private_key)).toContain("\n");

      // 4c. Base64-encoded JSON & literal newline inside private_key
      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = Buffer.from(fakeCreds, "utf8").toString("base64");
      expect(loadGoogleServiceAccountCredentials()?.clientEmail).toBe("svc@example.iam.gserviceaccount.com");

      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = fakeCreds.replace("\\n", "\n");
      expect(loadGoogleServiceAccountCredentials()?.clientEmail).toBe("svc@example.iam.gserviceaccount.com");

      // 5. Missing file does not leak path
      const missingSecretPath = path.join(tmpDir, "does-not-exist-secret.json");
      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = missingSecretPath;
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = "";
      let errMsg = "";
      try {
        loadGoogleServiceAccountCredentials();
      } catch (e) {
        errMsg = e instanceof Error ? e.message : String(e);
      }
      expect(errMsg).toContain("missing or unreadable");
      expect(errMsg).not.toContain(missingSecretPath);
      expect(errMsg).not.toContain("does-not-exist-secret.json");
    } finally {
      process.env.GOOGLE_SERVICE_ACCOUNT_FILE = prevFile;
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = prevJson;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("routes an RFP update to the existing owner without advancing rotation and writes Column F", async () => {
    mem.changes.push(
      {
        id: 1,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Gym Roof Replacement",
        rfpId: "RFP-2027-01",
        dueDate: "01/07/2027",
        dueDateParsed: "2027-01-07",
        summary: "New RFP",
        rfpRowId: null,
        detectedAt: new Date("2026-12-11T10:00:00Z"),
      },
      {
        id: 2,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "due_date_changed",
        needsReview: false,
        rfpTitle: "Gym Roof Replacement",
        rfpId: "RFP-2027-01",
        dueDate: "01/21/2027",
        dueDateParsed: "2027-01-21",
        oldValue: "01/07/2027",
        newValue: "01/21/2027",
        summary: "Due date extended",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T10:00:00Z"),
      },
      {
        id: 3,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Next Unrelated RFP",
        rfpId: "RFP-2027-02",
        dueDate: "02/01/2027",
        dueDateParsed: "2027-02-01",
        summary: "Next RFP",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T10:05:00Z"),
      }
    );

    const r1 = await assignRfpChangeIfEligible({ rfpChangeId: 1 });
    expect(r1.assignment?.assigneeName).toBe("daksh");

    // Update goes to daksh, NOT vansh, and repeated call for same update creates no duplicate
    const rUpd = await assignRfpChangeIfEligible({ rfpChangeId: 2 });
    const rUpdDup = await assignRfpChangeIfEligible({ rfpChangeId: 2 });
    expect(rUpd.assigned).toBe(true);
    expect(rUpd.assignment?.assigneeName).toBe("daksh");
    expect(rUpd.assignment?.assignmentKind).toBe("update");
    expect(rUpd.assignment?.sheetStatusText).toBe("Updated: due date extended to 01/21/2027");
    expect(rUpdDup.assigned).toBe(false);

    // Rotation pointer stays on daksh, so next new RFP goes to vansh
    const rNext = await assignRfpChangeIfEligible({ rfpChangeId: 3 });
    expect(rNext.assignment?.assigneeName).toBe("vansh");

    const mock = createMockSheetAdapter({ daksh: [], vansh: [], priyansh: [] });
    const flush = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flush.written).toBe(3);
    expect(mock.tabs.daksh[1]?.[5]).toBe("New");
    expect(mock.tabs.daksh[2]?.[5]).toBe("Updated: due date extended to 01/21/2027");
  });

  it("assigns an update on an unassigned RFP once through rotation and revives past-due RFP on extension", async () => {
    mem.changes.push(
      {
        id: 1,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "due_date_changed",
        needsReview: false,
        rfpTitle: "Revived Past-Due RFP",
        rfpId: "REV-99",
        dueDate: "02/15/2027",
        dueDateParsed: "2027-02-15",
        oldValue: "12/01/2026",
        newValue: "02/15/2027",
        summary: "Extended into future",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T10:00:00Z"),
      },
      {
        id: 2,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "closed_or_awarded",
        needsReview: false,
        rfpTitle: "Bid closed Addendum 2",
        rfpId: "CLS-1",
        dueDate: "01/30/2027",
        dueDateParsed: "2027-01-30",
        summary: "Closed",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T10:00:00Z"),
      }
    );

    const r1 = await assignRfpChangeIfEligible({
      rfpChangeId: 1,
      now: new Date("2026-12-14T10:00:00Z"),
    });
    expect(r1.assigned).toBe(true);
    expect(r1.assignment?.assigneeName).toBe("daksh");
    expect(r1.assignment?.assignmentKind).toBe("initial");
    expect(r1.assignment?.sheetStatusText).toBe("Updated: due date extended to 02/15/2027");

    const rClosed = await assignRfpChangeIfEligible({ rfpChangeId: 2 });
    expect(rClosed.assigned).toBe(false);
    expect(rClosed.reason).toContain("not_assignable_type");
  });

  it("assigns Needs Review confirmation to the confirming user (preferredUserId) and writes to their tab without advancing rotation", async () => {
    mem.changes.push(
      {
        id: 10,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Needs Review Confirmed By Vansh",
        rfpId: "NR-200",
        dueDate: "02/20/2027",
        dueDateParsed: "2027-02-20",
        summary: "Confirmed",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T11:00:00Z"),
      },
      {
        id: 11,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Auto Rotated Item",
        rfpId: "ROT-201",
        dueDate: "02/21/2027",
        dueDateParsed: "2027-02-21",
        summary: "New RFP",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T11:05:00Z"),
      }
    );

    // User 2 (vansh) confirms change #10 -> assigned to vansh and written to vansh tab
    const rConfirm = await assignRfpChangeIfEligible({ rfpChangeId: 10, preferredUserId: 2 });
    expect(rConfirm.assigned).toBe(true);
    expect(rConfirm.assignment?.assigneeName).toBe("vansh");
    expect(rConfirm.assignment?.tabName).toBe("vansh");

    // Next auto-rotated RFP still goes to daksh (rotation pointer was not shifted by manual claim)
    const rRot = await assignRfpChangeIfEligible({ rfpChangeId: 11 });
    expect(rRot.assigned).toBe(true);
    expect(rRot.assignment?.assigneeName).toBe("daksh");

    const mock = createMockSheetAdapter({ daksh: [], vansh: [], priyansh: [] });
    const flush = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flush.written).toBe(2);
    expect(mock.tabs.vansh[1]?.[4]).toBe("Needs Review Confirmed By Vansh");
    expect(mock.tabs.daksh[1]?.[4]).toBe("Auto Rotated Item");
  });

  it("does not create a duplicate Sheet entry for documents_added while still writing addendum updates", async () => {
    mem.changes.push(
      {
        id: 20,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Fayetteville Tech CC",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Funeral Services",
        rfpId: "96-2702",
        dueDate: "01/20/2027",
        dueDateParsed: "2027-01-20",
        summary: "New RFP",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T10:00:00Z"),
      },
      {
        id: 21,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Fayetteville Tech CC",
        changeType: "documents_added",
        needsReview: false,
        rfpTitle: "Funeral Services",
        rfpId: "96-2702",
        dueDate: "01/20/2027",
        dueDateParsed: "2027-01-20",
        oldValue: "1 docs",
        newValue: "2 docs",
        summary: "documents added",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T10:05:00Z"),
      },
      {
        id: 22,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Fayetteville Tech CC",
        changeType: "addendum",
        needsReview: false,
        rfpTitle: "Funeral Services",
        rfpId: "96-2702",
        dueDate: "01/20/2027",
        dueDateParsed: "2027-01-20",
        oldValue: "",
        newValue: "Addendum No. 1",
        summary: "Addendum posted",
        rfpRowId: null,
        detectedAt: new Date("2026-12-14T10:10:00Z"),
      }
    );

    const rInit = await assignRfpChangeIfEligible({ rfpChangeId: 20 });
    expect(rInit.assigned).toBe(true);
    expect(rInit.assignment?.assigneeName).toBe("daksh");

    const rDocs = await assignRfpChangeIfEligible({ rfpChangeId: 21 });
    expect(rDocs.assigned).toBe(false);
    expect(rDocs.reason).toBe("not_assignable_type:documents_added");

    const rAddendum = await assignRfpChangeIfEligible({ rfpChangeId: 22 });
    expect(rAddendum.assigned).toBe(true);
    expect(rAddendum.assignment?.assigneeName).toBe("daksh");
    expect(rAddendum.assignment?.assignmentKind).toBe("update");
  });

  it("keeps Next in Rotation unchanged until an initial assignment is actually written", async () => {
    mem.settings.lastAssignedAssigneeId = 1; // daksh -> Next in Rotation is vansh (id 2)
    mem.changes.push(
      {
        id: 30,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Pending Or Failed Bid",
        rfpId: "ROT-1",
        dueDate: "02/20/2027",
        dueDateParsed: "2027-02-20",
        summary: "New RFP",
        rfpRowId: null,
        detectedAt: new Date("2026-12-16T10:00:00Z"),
      },
      {
        id: 31,
        connectionId: 1,
        schoolId: 10,
        agencyId: 100,
        agencyName: "Test Unified SD",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Replacement Bid",
        rfpId: "ROT-2",
        dueDate: "02/21/2027",
        dueDateParsed: "2027-02-21",
        summary: "New RFP",
        rfpRowId: null,
        detectedAt: new Date("2026-12-16T10:05:00Z"),
      }
    );

    const r1 = await assignRfpChangeIfEligible({ rfpChangeId: 30 });
    expect(r1.assigned).toBe(true);
    expect(r1.assignment?.assigneeName).toBe("vansh");
    // Pending write has NOT committed rotation pointer yet
    expect(mem.settings.lastAssignedAssigneeId).toBe(1);

    // Simulate failed sheet write or withdrawal before writing -> pointer stays on daksh so vansh remains next
    const mockFail = createMockSheetAdapter({ daksh: [], vansh: [], priyansh: [] });
    mockFail.failNextWriteForTab.add("vansh");
    const flushFail = await flushPendingAssignmentsToSheet({ adapter: mockFail.adapter });
    expect(flushFail.failed).toBe(1);
    expect(mem.settings.lastAssignedAssigneeId).toBe(1);

    const r2 = await assignRfpChangeIfEligible({ rfpChangeId: 31 });
    expect(r2.assigned).toBe(true);
    expect(r2.assignment?.assigneeName).toBe("vansh");

    // Once written to sheet, lastAssignedAssigneeId updates to vansh (id 2) -> priyansh becomes next
    const mockOk = createMockSheetAdapter({ daksh: [], vansh: [], priyansh: [] });
    const flushOk = await flushPendingAssignmentsToSheet({ adapter: mockOk.adapter });
    expect(flushOk.written).toBe(1);
    expect(mem.settings.lastAssignedAssigneeId).toBe(2);
  });

  it("rewrites existing Sheet Column D links even when rows shifted under a header row", async () => {
    mem.assignments.push({
      id: 77,
      canonicalIdentity: "sc:test:77",
      rfpChangeId: 505,
      rfpRowId: null,
      schoolId: 10,
      connectionId: 1,
      assigneeId: 1,
      assigneeName: "daksh",
      tabName: "daksh",
      assignedDateIst: "2026-12-16",
      dateHeader: "Wednesday 12/16/2026",
      schoolName: "Oakridge SD",
      rfpNumber: "RFP-505",
      rfpTitle: "Roofing Bid",
      portalUrl: "http://localhost:3000/rfp/505",
      assignmentKind: "initial",
      sheetStatusText: "New",
      status: "written",
      sheetRowNumber: 2, // shifted on sheet down to row 4
      sheetIndex: 1,
      writeAttempts: 1,
      lastError: "",
      assignedAt: new Date(),
      writtenAt: new Date(),
      reassignedFromId: null,
      isTest: false,
    });

    const mock = createMockSheetAdapter({
      daksh: [
        ["SR. NO.", "SCHOOL NAME", "RFP ID", "RFP MONITOR LINK", "RFP TITLE", "RFP STATUS"],
        ["Wednesday 12/16/2026", "", "", "", "", ""],
        ["1", "Legacy Row", "R-1", "https://adriel-variative-compositely.ngrok-free.dev/rfp/99", "Old Title", "New"],
        ["2", "Oakridge SD", "RFP-505", "http://localhost:3000/rfp/505", "Roofing Bid", "New"],
      ],
      vansh: [],
      priyansh: [],
    });

    const res = await rewriteWrittenAssignmentLinksInSheet({
      baseUrl: "https://rfpautomationk12.vercel.app",
      onlyStale: true,
      adapter: mock.adapter,
    });

    expect(res.rewritten).toBe(2);
    expect(mock.tabs.daksh[2]?.[3]).toBe("https://rfpautomationk12.vercel.app/rfp/99");
    expect(mock.tabs.daksh[3]?.[3]).toBe("https://rfpautomationk12.vercel.app/rfp/505");
    expect(mem.assignments[0]?.portalUrl).toBe("https://rfpautomationk12.vercel.app/rfp/505");
    expect(mem.assignments[0]?.sheetRowNumber).toBe(4);
  });

  it("auto-fills new live APP_URL for newly written rows and auto-heals stale rows on flush", async () => {
    const prevAppUrl = process.env.APP_URL;
    const prevPublicUrl = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = "http://localhost:3000";
    process.env.APP_URL = "https://rfpautomationk12.vercel.app";

    try {
      mem.assignments.push({
        id: 88,
        canonicalIdentity: "sc:test:88",
        rfpChangeId: 601,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-16",
        dateHeader: "Wednesday 12/16/2026",
        schoolName: "New Live District",
        rfpNumber: "RFP-601",
        rfpTitle: "Live Solar Project",
        portalUrl: "https://old-ngrok.ngrok-free.dev/rfp/601",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date(),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      });

      const mock = createMockSheetAdapter({
        daksh: [
          ["SR. NO.", "SCHOOL NAME", "RFP ID", "RFP MONITOR LINK", "RFP TITLE", "RFP STATUS"],
          ["Wednesday 12/16/2026", "", "", "", "", ""],
          ["1", "Prior District", "R-1", "http://localhost:3000/rfp/111", "Prior Bid", "New"],
        ],
        vansh: [],
        priyansh: [],
      });

      const flushRes = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
      expect(flushRes.written).toBe(1);
      expect(mock.tabs.daksh[2]?.[3]).toBe("https://rfpautomationk12.vercel.app/rfp/111");
      expect(mock.tabs.daksh[3]?.[3]).toBe("https://rfpautomationk12.vercel.app/rfp/601");
      expect(mem.assignments[0]?.portalUrl).toBe("https://rfpautomationk12.vercel.app/rfp/601");
    } finally {
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
      if (prevPublicUrl === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = prevPublicUrl;
    }
  });

  it("skips writing duplicate sheet row when /rfp/<changeId> already exists on tab or in batch", async () => {
    mem.assignments.push(
      {
        id: 201,
        canonicalIdentity: "ag:99:num:RFQ-2027-4209",
        rfpChangeId: 2883,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-22",
        dateHeader: "Tuesday 12/22/2026",
        schoolName: "Yonkers City School District",
        rfpNumber: "RFQ 2027-4209",
        rfpTitle: "Purchase of Water Rescue Equipment for Police ESU",
        portalUrl: "https://rfpautomationk12.vercel.app/rfp/2883",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-22T06:00:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      },
      {
        id: 202,
        canonicalIdentity: "ag:99:num:RFQ-2027-4209",
        rfpChangeId: 2883,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-22",
        dateHeader: "Tuesday 12/22/2026",
        schoolName: "Yonkers City School District",
        rfpNumber: "RFQ 2027-4209",
        rfpTitle: "Purchase of Water Rescue Equipment for Police ESU",
        portalUrl: "https://rfpautomationk12.vercel.app/rfp/2883",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-22T06:01:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      }
    );

    const mock = createMockSheetAdapter({
      daksh: [
        ["SR. NO.", "SCHOOL NAME", "RFP ID", "RFP MONITOR LINK", "RFP TITLE", "RFP STATUS"],
        ["Tuesday 12/22/2026", "", "", "", "", ""],
        [
          "1",
          "Yonkers City School District",
          "RFQ 2027-4209",
          "https://rfpautomationk12.vercel.app/rfp/2883",
          "Purchase of Water Rescue Equipment for Police ESU",
          "New",
        ],
      ],
      vansh: [],
      priyansh: [],
    });

    const flushRes = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flushRes.written).toBe(0);
    expect(flushRes.failed).toBe(0);
    expect(mock.tabs.daksh).toHaveLength(3);
    expect(mem.assignments[0]?.status).toBe("written");
    expect(mem.assignments[0]?.sheetRowNumber).toBe(3);
    expect(mem.assignments[1]?.status).toBe("written");
    expect(mem.assignments[1]?.sheetRowNumber).toBe(3);
  });

  it("marks DB row written even if formatDateHeaderRow throws, deduplicates same-batch duplicates, and serializes concurrent flushes", async () => {
    mem.assignments.push(
      {
        id: 301,
        canonicalIdentity: "ag:101:num:RFQ-1",
        rfpChangeId: 2900,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-22",
        dateHeader: "Tuesday 12/22/2026",
        schoolName: "Yonkers City School District",
        rfpNumber: "RFQ 2027-4209",
        rfpTitle: "Water Rescue Equipment",
        portalUrl: "https://rfpautomationk12.vercel.app/rfp/2900",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-22T06:00:00Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      },
      {
        id: 302,
        canonicalIdentity: "ag:101:num:RFQ-1",
        rfpChangeId: 2900,
        rfpRowId: null,
        schoolId: 10,
        connectionId: 1,
        assigneeId: 1,
        assigneeName: "daksh",
        tabName: "daksh",
        assignedDateIst: "2026-12-22",
        dateHeader: "Tuesday 12/22/2026",
        schoolName: "Yonkers City School District",
        rfpNumber: "RFQ 2027-4209",
        rfpTitle: "Water Rescue Equipment",
        portalUrl: "https://rfpautomationk12.vercel.app/rfp/2900",
        assignmentKind: "initial",
        sheetStatusText: "New",
        status: "pending_write",
        sheetRowNumber: null,
        sheetIndex: null,
        writeAttempts: 0,
        lastError: "",
        assignedAt: new Date("2026-12-22T06:00:01Z"),
        writtenAt: null,
        reassignedFromId: null,
        isTest: false,
      }
    );

    const mock = createMockSheetAdapter({
      daksh: [["SR. NO.", "SCHOOL NAME", "RFP ID", "RFP MONITOR LINK", "RFP TITLE", "RFP STATUS"]],
      vansh: [],
      priyansh: [],
    });
    const flakyAdapter: AssignSheetAdapter = {
      ...mock.adapter,
      async formatDateHeaderRow() {
        throw new Error("Transient formatting quota error");
      },
    };

    const [res1, res2] = await Promise.all([
      flushPendingAssignmentsToSheet({ adapter: flakyAdapter }),
      flushPendingAssignmentsToSheet({ adapter: flakyAdapter }),
    ]);

    expect(res1.written + res2.written).toBe(1);
    expect(res1.failed).toBe(0);
    expect(res2.failed).toBe(0);
    expect(mem.assignments[0]?.status).toBe("written");
    expect(mem.assignments[1]?.status).toBe("written");
    expect(mem.assignments[1]?.sheetRowNumber).toBe(3);
    // Header + Date banner + 1 data row (never 2 duplicate rows!)
    expect(mock.tabs.daksh).toHaveLength(3);
  });
});
