import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  assignRfpChangeIfEligible,
  flushPendingAssignmentsToSheet,
  resetAssignmentRuntimeStateForTests,
} from "@/lib/sheets/assign";
import { AssignSheetAdapter } from "@/lib/sheets/assignAdapter";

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
  rfps: new Map<number, { id: number; status: string }>(),
  assignments: [] as MemAssignment[],
  nextAssignmentId: 1,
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
  mem.schools = new Map([
    [
      21,
      {
        id: 21,
        name: "Clarksville-Montgomery County School System",
        agencyId: 201,
        isTest: false,
        pageUrl: "https://vendors.cmcss.net/bids",
      },
    ],
  ]);
  mem.rfps = new Map();
  mem.assignments = [];
  mem.nextAssignmentId = 1;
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
          if (table.__name !== "rfpAssignments") return [];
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
        let params: unknown[] = [];
        const chain: Record<string, unknown> = {
          leftJoin: () => chain,
          where: (w: unknown) => {
            params = collectFilterValues(w);
            return chain;
          },
          orderBy: () => chain,
          limit: async () => resolveSelect(),
          then: (res: (v: unknown) => void) => res(resolveSelect()),
        };
        function resolveSelect(): unknown[] {
          if (table.__name === "assignmentSettings") return [mem.settings];
          if (table.__name === "assignmentAssignees") {
            return mem.assignees
              .filter((a) => a.isActive)
              .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
          }
          if (table.__name === "rfpAssignments") {
            if (params.includes("pending_write")) {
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
              return (
                params.includes(a.canonicalIdentity) ||
                (a.rfpChangeId !== null && params.includes(a.rfpChangeId))
              );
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
      transaction: async <T>(fn: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> =>
        fn(makeTx()),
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
              const rfp = found.rfpRowId ? mem.rfps.get(found.rfpRowId) ?? null : null;
              return [{ change: found, school, rfp }];
            }
            if (table.__name === "assignmentAssignees") return mem.assignees;
            if (table.__name === "rfpAssignments") {
              if (params.includes("written")) {
                return mem.assignments.filter((a) => !a.isTest && a.status === "written");
              }
              const includeFailed = params.includes("failed");
              return mem.assignments
                .filter(
                  (a) =>
                    !a.isTest &&
                    (a.status === "pending_write" || (includeFailed && a.status === "failed"))
                )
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
                    writeAttempts:
                      typeof vals.writeAttempts === "object"
                        ? a.writeAttempts + 1
                        : vals.writeAttempts ?? a.writeAttempts,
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
      assignmentSettings: {
        __name: "assignmentSettings",
        id: "id",
        writesEnabled: "writesEnabled",
        sheetSchemaVersion: "sheetSchemaVersion",
      },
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

function createMockSheetAdapter() {
  const tabs: Record<string, string[][]> = {};
  const sheetIds = new Map<string, number>();
  let nextSheetId = 1;

  function parseTabFromRange(range: string): { tab: string; a1: string } {
    const bang = range.indexOf("!");
    const tab = range.slice(0, bang).replace(/^'|'$/g, "").replace(/''/g, "'");
    const a1 = range.slice(bang + 1);
    return { tab, a1 };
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
    async batchUpdateValues(items) {
      for (const item of items) {
        const { tab, a1 } = parseTabFromRange(item.range);
        const m = a1.match(/^A(\d+):[EF](\d+)$/);
        if (m) {
          const startRow1 = Number(m[1]);
          if (!tabs[tab]) tabs[tab] = [];
          for (let i = 0; i < item.values.length; i++) {
            const idx = startRow1 - 1 + i;
            while (tabs[tab].length <= idx) tabs[tab].push([]);
            tabs[tab][idx] = item.values[i]!.map((c) => String(c));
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
        }
      }
    },
    async formatDateHeaderRow() {},
    async deleteRows() {},
  };

  return { adapter, tabs };
}

describe("mark_new_rfp human override & Sheet write", () => {
  beforeEach(() => {
    resetMem();
    process.env.SHEETS_ASSIGN_ENABLED = "true";
  });

  it("still blocks automatic ingestion on awarded and past-due changes, but writes to Sheet when confirmed by a user", async () => {
    mem.rfps.set(500, { id: 500, status: "awarded" });
    mem.changes.push(
      {
        id: 2722,
        connectionId: 1,
        schoolId: 21,
        agencyId: 201,
        agencyName: "Clarksville-Montgomery County School System",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Athletic Field Maintenance Equipment",
        rfpId: "CMCSS-2026-01",
        dueDate: "2027-04-01",
        dueDateParsed: "2027-04-01",
        summary: "",
        rfpRowId: 500,
        detectedAt: new Date("2026-12-20T09:00:00Z"),
      },
      {
        id: 2725,
        connectionId: 1,
        schoolId: 21,
        agencyId: 201,
        agencyName: "Clarksville-Montgomery County School System",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Roof Replacement Phase 2",
        rfpId: "CMCSS-2026-02",
        dueDate: "2026-06-10",
        dueDateParsed: "2026-06-10",
        summary: "",
        rfpRowId: null,
        detectedAt: new Date("2026-12-20T09:05:00Z"),
      }
    );

    const now = new Date("2026-12-21T10:00:00Z");

    // 1) Automatic run (no preferredUserId) must still enforce closed/awarded & past-due gates
    const autoAwarded = await assignRfpChangeIfEligible({ rfpChangeId: 2722, now });
    expect(autoAwarded.assigned).toBe(false);
    expect(autoAwarded.reason).toBe("closed_or_awarded_rfp:awarded");

    const autoPastDue = await assignRfpChangeIfEligible({ rfpChangeId: 2725, now });
    expect(autoPastDue.assigned).toBe(false);
    expect(autoPastDue.reason).toBe("past_due:2026-06-10");

    // 2) Explicit human "New RFP" promotion (preferredUserId set) overrides those gates and writes to Sheet
    mem.changes[0]!.changeType = "new_rfp";
    const humanAwarded = await assignRfpChangeIfEligible({
      rfpChangeId: 2722,
      respectStartFrom: false,
      preferredUserId: 2, // vansh
      now,
    });
    expect(humanAwarded.assigned).toBe(true);
    expect(humanAwarded.assignment?.assigneeName).toBe("vansh");
    expect(humanAwarded.assignment?.status).toBe("pending_write");

    const humanPastDue = await assignRfpChangeIfEligible({
      rfpChangeId: 2725,
      respectStartFrom: false,
      preferredUserId: 2, // vansh
      now,
    });
    expect(humanPastDue.assigned).toBe(true);
    expect(humanPastDue.assignment?.status).toBe("pending_write");

    const mock = createMockSheetAdapter();
    const flushRes = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flushRes.written).toBe(2);
    expect(mock.tabs.vansh?.length).toBeGreaterThanOrEqual(3);
    const writtenNumbers = mock.tabs.vansh!.map((r) => r[2]);
    expect(writtenNumbers).toContain("CMCSS-2026-01");
    expect(writtenNumbers).toContain("CMCSS-2026-02");
  });

  it("retries an existing failed assignment as pending_write when explicitly promoted with preferredUserId", async () => {
    mem.changes.push({
      id: 2726,
      connectionId: 1,
      schoolId: 21,
      agencyId: 201,
      agencyName: "Clarksville-Montgomery County School System",
      changeType: "new_rfp",
      needsReview: false,
      rfpTitle: "Bus Camera System Upgrade",
      rfpId: "CMCSS-2026-03",
      dueDate: "2027-08-15",
      dueDateParsed: "2027-08-15",
      summary: "",
      rfpRowId: null,
      detectedAt: new Date("2026-12-20T09:10:00Z"),
    });

    mem.assignments.push({
      id: 99,
      canonicalIdentity: "ag:201:num:CMCSS-2026-03",
      rfpChangeId: 2726,
      rfpRowId: null,
      schoolId: 21,
      connectionId: 1,
      assigneeId: 2,
      assigneeName: "vansh",
      tabName: "vansh",
      assignedDateIst: "2026-12-20",
      dateHeader: "Sunday 12/20/2026",
      schoolName: "Clarksville-Montgomery County School System",
      rfpNumber: "CMCSS-2026-03",
      rfpTitle: "Bus Camera System Upgrade",
      portalUrl: "https://rfpautomationk12.vercel.app/rfp/2726",
      assignmentKind: "initial",
      sheetStatusText: "New",
      status: "failed",
      sheetRowNumber: null,
      sheetIndex: null,
      writeAttempts: 3,
      lastError: "Temporary Google Sheets 503",
      assignedAt: new Date("2026-12-20T09:10:00Z"),
      writtenAt: null,
      reassignedFromId: null,
      isTest: false,
    });

    const retried = await assignRfpChangeIfEligible({
      rfpChangeId: 2726,
      respectStartFrom: false,
      preferredUserId: 2,
      now: new Date("2026-12-21T10:00:00Z"),
    });
    expect(retried.assigned).toBe(true);
    expect(retried.assignment?.status).toBe("pending_write");
    expect(retried.assignment?.lastError).toBe("");

    const mock = createMockSheetAdapter();
    const flushRes = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flushRes.written).toBe(1);
    expect(mock.tabs.vansh?.some((r) => r[2] === "CMCSS-2026-03")).toBe(true);
  });

  it("processes a 2-day-old detection under today's Sheet date header when confirmed by a user even if startFrom is today", async () => {
    mem.settings.startFrom = new Date("2026-12-21T00:00:00Z");
    mem.changes.push({
      id: 2730,
      connectionId: 1,
      schoolId: 21,
      agencyId: 201,
      agencyName: "Clarksville-Montgomery County School System",
      changeType: "new_rfp",
      needsReview: false,
      rfpTitle: "Two-Day-Old Filtered Detection Confirmed Today",
      rfpId: "CMCSS-2026-04",
      dueDate: "2027-09-01",
      dueDateParsed: "2027-09-01",
      summary: "",
      rfpRowId: null,
      detectedAt: new Date("2026-12-19T09:00:00Z"),
    });

    const today = new Date("2026-12-21T10:30:00Z");

    // Automatic assignment without human override still respects startFrom
    const autoBeforeStart = await assignRfpChangeIfEligible({
      rfpChangeId: 2730,
      respectStartFrom: true,
      now: today,
    });
    expect(autoBeforeStart.assigned).toBe(false);
    expect(autoBeforeStart.reason).toBe("before_start_from");

    // Explicit human promotion today overrides before_start_from even if respectStartFrom is true
    const confirmedToday = await assignRfpChangeIfEligible({
      rfpChangeId: 2730,
      respectStartFrom: true,
      preferredUserId: 2, // vansh
      now: today,
    });
    expect(confirmedToday.assigned).toBe(true);
    expect(confirmedToday.assignment?.assignedDateIst).toBe("2026-12-21");
    expect(confirmedToday.assignment?.dateHeader).toBe("Monday 12/21/2026");

    const mock = createMockSheetAdapter();
    const flushRes = await flushPendingAssignmentsToSheet({ adapter: mock.adapter });
    expect(flushRes.written).toBe(1);
    expect(mock.tabs.vansh?.[0]?.[0]).toBe("Monday 12/21/2026");
    expect(mock.tabs.vansh?.some((r) => r[2] === "CMCSS-2026-04")).toBe(true);
  });
});
