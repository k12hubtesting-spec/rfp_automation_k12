import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  role: "member" as "admin" | "member",
  effectiveRole: "member" as "admin" | "member",
  userId: 90,
  email: "vansh@example.com",
  users: [
    { id: 89, email: "daksh@example.com", firstName: "Daksh", role: "member", isActive: true },
    { id: 90, email: "vansh@example.com", firstName: "Vansh", role: "member", isActive: true },
    { id: 91, email: "disabled@example.com", firstName: "Disabled", role: "member", isActive: false },
  ] as Array<{ id: number; email: string; firstName: string; role: string; isActive: boolean }>,
  assignees: [
    { id: 1, name: "daksh", tabName: "daksh", userId: 89, sortOrder: 1, isActive: true },
    { id: 2, name: "vansh", tabName: "vansh", userId: 90, sortOrder: 2, isActive: true },
    // Intentionally left isActive=true to prove users.isActive=false still blocks assignment
    { id: 13, name: "disabled", tabName: "disabled", userId: 91, sortOrder: 3, isActive: true },
  ] as Array<{ id: number; name: string; tabName: string; userId: number | null; sortOrder: number; isActive: boolean }>,
  schools: [
    { id: 101, name: "Vansh URL School", pageUrl: "https://vansh-school.edu/bids", normalizedUrl: "https://vansh-school.edu/bids", connectionId: 1, isTest: false },
    { id: 202, name: "Other Workspace School", pageUrl: "https://other-school.edu/bids", normalizedUrl: "https://other-school.edu/bids", connectionId: 2, isTest: false },
  ],
  userSchools: [{ userId: 90, schoolId: 101 }],
  changes: [
    {
      id: 1,
      connectionId: 1,
      schoolId: 101,
      agencyId: 10,
      agencyName: "Vansh URL School",
      changeType: "new_rfp",
      needsReview: false,
      rfpTitle: "New HVAC Bid",
      rfpId: "RFP-101",
      dueDate: "2027-04-01",
      dueDateParsed: "2027-04-01",
      summary: "New RFP",
      rfpRowId: null,
      oldValue: "",
      newValue: "",
      adminCorrected: false,
      reviewStatus: "new",
      isImportant: false,
      sourceKey: "pagecrawl",
      rawDiff: {},
      detectedAt: new Date("2026-12-18T10:00:00Z"),
    },
    {
      id: 2,
      connectionId: 2,
      schoolId: 202,
      agencyId: 20,
      agencyName: "Other Workspace School",
      changeType: "not_relevant",
      needsReview: false,
      rfpTitle: "Board Minutes",
      rfpId: "",
      dueDate: "",
      dueDateParsed: "",
      summary: "Filtered out",
      rfpRowId: null,
      oldValue: "",
      newValue: "",
      adminCorrected: false,
      reviewStatus: "new",
      isImportant: false,
      sourceKey: "pagecrawl",
      rawDiff: {},
      detectedAt: new Date("2026-12-18T10:00:00Z"),
    },
  ],
  assignments: [] as Array<Record<string, unknown>>,
  executedSqlStrings: [] as string[],
}));

function flattenSqlChunks(node: unknown): string {
  if (!node || typeof node !== "object") return String(node ?? "");
  const obj = node as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(obj.queryChunks)) {
    return obj.queryChunks.map(flattenSqlChunks).join("");
  }
  if (Array.isArray(obj.value)) return obj.value.join("");
  return "";
}

vi.mock("@/lib/api-auth", () => ({
  requireAdminApi: async () => ({
    ok: true,
    user: { userId: 1, email: "admin@example.com", role: "admin" as const },
  }),
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: state.userId, email: state.email, role: state.role },
    effectiveRole: state.effectiveRole,
    policy: {
      teamWideAccess: true,
      blockedPages: [],
      blockedApis: [],
      blockedFields: [],
      blockedActions: [],
    },
  }),
  getAllowedConnectionIds: async () => null,
  connectionOrSharedScopeCondition: () => undefined,
  connectionScopeCondition: () => undefined,
}));

vi.mock("@/lib/sheets/assignTrigger", () => ({
  triggerAssignmentForChangesDetailed: async () => ({ assignedCount: 1 }),
}));

vi.mock("@/lib/dataset/labelledDataset", () => ({
  recordLabelledExample: async () => {},
}));

vi.mock("@/db", () => {
  const makeSelectChain = (tbl?: Record<string, unknown>, proj?: Record<string, unknown>) => {
    let whereCond: unknown = null;
    const chain: Record<string, unknown> = {
      from: (t: Record<string, unknown>) => makeSelectChain(t, proj),
      leftJoin: () => chain,
      innerJoin: () => chain,
      where: (w: unknown) => {
        whereCond = w;
        return chain;
      },
      orderBy: () => chain,
      limit: () => chain,
      then: (resolve: (v: unknown) => void) => {
        const name = String(tbl?.__name ?? "");
        const debug = flattenSqlChunks(whereCond);
        if (name === "assignmentAssignees") {
          if (debug.includes("91") || debug.includes("id = 13")) {
            resolve(state.assignees.filter((a) => a.id === 13));
            return;
          }
          resolve(state.assignees.filter((a) => a.isActive));
          return;
        }
        if (name === "users") {
          if (debug.includes("= 91")) {
            resolve(state.users.filter((u) => u.id === 91));
            return;
          }
          resolve(state.users);
          return;
        }
        if (name === "assignmentSettings") {
          resolve([{ id: 1, writesEnabled: false, startFrom: null, lastAssignedAssigneeId: null }]);
          return;
        }
        if (name === "rfpChanges") {
          if (proj && "rc" in proj) {
            const c2 = state.changes[1]!;
            resolve([{ rc: c2, id: c2.id, schoolId: c2.schoolId, schoolName: c2.agencyName, schoolUrl: "", pagecrawlLink: "" }]);
            return;
          }
          resolve([{ change: state.changes[0], school: state.schools[0], rfp: null }]);
          return;
        }
        if (name === "rfpAssignments") {
          resolve(state.assignments);
          return;
        }
        resolve([]);
      },
    };
    return chain;
  };

  const dbObj: Record<string, unknown> = {
    select: (proj?: Record<string, unknown>) => makeSelectChain(undefined, proj),
    insert: (tbl: Record<string, unknown>) => ({
      values: (vals: Record<string, unknown>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (String(tbl.__name) === "rfpAssignments") {
              const row = { id: state.assignments.length + 1, ...vals };
              state.assignments.push(row);
              return [row];
            }
            return [{ id: 99, ...vals }];
          },
        }),
        returning: async () => [{ id: 99, ...vals }],
      }),
    }),
    update: (tbl: Record<string, unknown>) => ({
      set: (vals: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            if (String(tbl.__name) === "users") {
              return [{ id: 91, email: "disabled@example.com", firstName: "Disabled", role: "member", isActive: Boolean(vals.isActive), createdAt: new Date() }];
            }
            return [{ id: 2, ...vals }];
          },
          catch: async () => [],
        }),
      }),
    }),
    execute: async (sqlObj: unknown) => {
      const q = flattenSqlChunks(sqlObj);
      state.executedSqlStrings.push(q);
      if (q.includes("information_schema.tables") && q.includes("user_schools")) {
        return { rows: [{ ok: 1 }] };
      }
      if (q.includes("information_schema.tables") && q.includes("dismissed_records")) {
        return { rows: [{ ok: 1 }] };
      }
      if (q.includes("FROM schools s") && q.includes("s.id =")) {
        // Return accessible only when school_id=101 is checked, empty when 202
        return q.includes("202") ? { rows: [] } : { rows: [{ ok: 1 }] };
      }
      if (q.includes("FROM user_schools us") && q.includes("us.user_id")) {
        return { rows: state.userSchools.map((u) => ({ user_id: u.userId })) };
      }
      if (q.includes("AS total_checked")) {
        return {
          rows: [
            {
              total_checked: 0,
              accepted_webhooks: 0,
              rejected_webhooks: 0,
              saved_checks: 0,
              filtered_out_count: 0,
              past_due_hidden_count: 0,
              non_new_rfp_count: 0,
              duplicate_count: 0,
              undoable_dismiss_count: 0,
            },
          ],
        };
      }
      return { rows: [] };
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(dbObj),
  };

  const makeTable = (name: string) =>
    new Proxy({ __name: name } as Record<string, unknown>, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return { name: String(prop), table: name };
      },
    });

  return {
    getDb: () => dbObj,
    schema: {
      users: makeTable("users"),
      userSchools: makeTable("userSchools"),
      schools: makeTable("schools"),
      rfps: makeTable("rfps"),
      rfpChanges: makeTable("rfpChanges"),
      rfpAssignments: makeTable("rfpAssignments"),
      assignmentAssignees: makeTable("assignmentAssignees"),
      assignmentSettings: makeTable("assignmentSettings"),
      pagecrawlConnections: makeTable("pagecrawlConnections"),
      checkLedger: makeTable("checkLedger"),
      processingLog: makeTable("processingLog"),
      webhookAttempts: makeTable("webhookAttempts"),
      webhookEvents: makeTable("webhookEvents"),
      possibleDuplicates: makeTable("possibleDuplicates"),
      hiddenSampleReviews: makeTable("hiddenSampleReviews"),
      dismissedRecords: makeTable("dismissedRecords"),
    },
  };
});

import { assignRfpChangeIfEligible, resetAssignmentRuntimeStateForTests } from "@/lib/sheets/assign";
import { PATCH as patchAssignment } from "@/app/api/admin/assignments/route";
import { GET as getFilteredReports, POST as postFilteredReports } from "@/app/api/filtered-reports/route";

describe("Disabled users & Filtered-Out Records URL scoping", () => {
  beforeEach(() => {
    resetAssignmentRuntimeStateForTests();
    state.role = "member";
    state.effectiveRole = "member";
    state.userId = 90;
    state.assignments = [];
    state.executedSqlStrings = [];
  });

  it("never assigns RFPs to disabled users even if preferredUserId or stale assignee isActive=true", async () => {
    const res = await assignRfpChangeIfEligible({
      rfpChangeId: 1,
      respectStartFrom: false,
      preferredUserId: 91, // disabled user
    });

    expect(res.assigned).toBe(true);
    expect(res.assignment?.assigneeName).toBe("vansh");
    expect(res.assignment?.assigneeId).not.toBe(13);
  });

  it("blocks activating an assignee row when its linked user account is disabled", async () => {
    const req = new NextRequest("http://localhost:3000/api/admin/assignments", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "update_assignee", id: 13, isActive: true, userId: 91 }),
    });
    const res = await patchAssignment(req);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/disabled user/i);
  });

  it("applies member associated URL filter to Filtered-Out Records SQL for members, not admins", async () => {
    state.role = "member";
    state.effectiveRole = "member";
    state.userId = 90;
    const memberReq = new NextRequest("http://localhost:3000/api/filtered-reports?window=24h");
    const memberRes = await getFilteredReports(memberReq);
    expect(memberRes.status).toBe(200);
    const memberSqlJoined = state.executedSqlStrings.join("\n");
    expect(memberSqlJoined).toContain("FROM user_schools us");
    expect(memberSqlJoined).toContain("s_own.normalized_url");

    state.executedSqlStrings = [];
    state.role = "admin";
    state.effectiveRole = "admin";
    state.userId = 1;
    const adminReq = new NextRequest("http://localhost:3000/api/filtered-reports?window=24h");
    const adminRes = await getFilteredReports(adminReq);
    expect(adminRes.status).toBe(200);
    const adminSqlJoined = state.executedSqlStrings.join("\n");
    expect(adminSqlJoined).not.toContain("s_own.normalized_url");
  });

  it("blocks restricted members from acting on unassociated school URLs in Filtered-Out Records", async () => {
    state.role = "member";
    state.effectiveRole = "member";
    state.userId = 90;

    const req = new NextRequest("http://localhost:3000/api/filtered-reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "mark_new_rfp", refKind: "rfp_change", id: 2 }),
    });
    const res = await postFilteredReports(req);
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/not associated/i);
  });
});
