import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// --- Shared in-memory DB state for workspace allocation & URL rotation tests ---
interface MemSchool {
  id: number;
  connectionId: number;
  agencyId: number | null;
  name: string;
  pageUrl: string;
  normalizedUrl: string;
  pagecrawlPageId: string;
  isTest: boolean;
}

interface MemChange {
  id: number;
  connectionId: number;
  schoolId: number;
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
  oldValue: string;
  newValue: string;
  adminCorrected: boolean;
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
  assignedAt: Date;
  writtenAt: Date | null;
  reassignedFromId: number | null;
  isTest: boolean;
}

const mem = {
  users: [] as Array<{ id: number; email: string; role: string; firstName: string; isActive: boolean; autoAssociateAllSchools: boolean }>,
  assignees: [] as Array<{ id: number; name: string; tabName: string; userId: number | null; sortOrder: number; isActive: boolean }>,
  connections: [] as Array<{ id: number; name: string; ownerUserId: number; workspaceId: string; isActive: boolean }>,
  schools: [] as MemSchool[],
  userSchools: [] as Array<{ userId: number; schoolId: number; accessSource: string }>,
  urlRotation: new Map<string, number | null>(),
  changes: [] as MemChange[],
  assignments: [] as MemAssignment[],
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
  nextAssignmentId: 1,
  nextUserId: 100,
  sessionUser: { userId: 89, email: "daksh@example.com", role: "member" as "admin" | "member", effectiveRole: "member" as "admin" | "member" },
};

function resetMemState() {
  mem.users = [
    { id: 81, email: "admin@example.com", role: "admin", firstName: "Admin", isActive: true, autoAssociateAllSchools: false },
    { id: 88, email: "priyansh@example.com", role: "member", firstName: "Priyansh", isActive: true, autoAssociateAllSchools: false },
    { id: 89, email: "daksh@example.com", role: "member", firstName: "Daksh", isActive: true, autoAssociateAllSchools: false },
    { id: 90, email: "vansh@example.com", role: "member", firstName: "Vansh", isActive: true, autoAssociateAllSchools: false },
  ];
  mem.assignees = [
    { id: 1, name: "daksh", tabName: "daksh", userId: 89, sortOrder: 1, isActive: true },
    { id: 2, name: "vansh", tabName: "vansh", userId: 90, sortOrder: 2, isActive: true },
    { id: 3, name: "priyansh", tabName: "priyansh", userId: 88, sortOrder: 3, isActive: true },
  ];
  mem.connections = [
    { id: 1, name: "RFP Collection - Priyansh", ownerUserId: 88, workspaceId: "1218563", isActive: true },
    { id: 2, name: "RFP Collection - Daksh", ownerUserId: 89, workspaceId: "1218562", isActive: true },
    { id: 3, name: "RFP Collection - Akshay", ownerUserId: 90, workspaceId: "1218338", isActive: true },
  ];
  mem.schools = [
    // Exclusive to Daksh (conn 2)
    {
      id: 101,
      connectionId: 2,
      agencyId: 10,
      name: "Daksh Exclusive District",
      pageUrl: "https://daksh-only.k12.us/bids",
      normalizedUrl: "https://daksh-only.k12.us/bids",
      pagecrawlPageId: "p-101",
      isTest: false,
    },
    // Shared URL held by BOTH Daksh (conn 2 -> school 102) and Priyansh (conn 1 -> school 103)
    {
      id: 102,
      connectionId: 2,
      agencyId: 11,
      name: "Shared District (Daksh WS)",
      pageUrl: "https://www.shared-district.org/procurement/",
      normalizedUrl: "https://shared-district.org/procurement",
      pagecrawlPageId: "p-102",
      isTest: false,
    },
    {
      id: 103,
      connectionId: 1,
      agencyId: 11,
      name: "Shared District (Priyansh WS)",
      pageUrl: "https://shared-district.org/procurement?utm_source=pc",
      normalizedUrl: "https://shared-district.org/procurement",
      pagecrawlPageId: "p-103",
      isTest: false,
    },
    // Exclusive to Vansh (conn 3)
    {
      id: 104,
      connectionId: 3,
      agencyId: 12,
      name: "Vansh District",
      pageUrl: "https://vansh-bids.edu/rfp",
      normalizedUrl: "https://vansh-bids.edu/rfp",
      pagecrawlPageId: "p-104",
      isTest: false,
    },
  ];
  mem.userSchools = [
    { userId: 89, schoolId: 101, accessSource: "workspace_sync" },
    { userId: 89, schoolId: 102, accessSource: "workspace_sync" },
    { userId: 88, schoolId: 103, accessSource: "workspace_sync" },
    { userId: 90, schoolId: 104, accessSource: "workspace_sync" },
  ];
  mem.urlRotation = new Map();
  mem.changes = [];
  mem.assignments = [];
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
  mem.nextAssignmentId = 1;
  mem.nextUserId = 100;
  mem.sessionUser = { userId: 89, email: "daksh@example.com", role: "member", effectiveRole: "member" };
}

function sqlToText(queryObj: unknown): { text: string; params: unknown[] } {
  const chunks: string[] = [];
  const params: unknown[] = [];
  function walk(node: unknown) {
    if (!node || typeof node !== "object") {
      if (node !== undefined) params.push(node);
      return;
    }
    const o = node as Record<string, unknown>;
    if (Array.isArray(o.value)) {
      chunks.push(o.value.join(""));
      return;
    }
    if (Array.isArray(o.queryChunks)) {
      for (const c of o.queryChunks) {
        if (c && typeof c === "object" && "value" in (c as object)) {
          const val = (c as { value: unknown }).value;
          if (Array.isArray(val)) chunks.push(val.join(""));
          else walk(c);
        } else if (c && typeof c === "object" && "queryChunks" in (c as object)) {
          walk(c);
        } else {
          params.push(c);
          chunks.push(`$${params.length}`);
        }
      }
    }
  }
  walk(queryObj);
  return { text: chunks.join(""), params };
}

function collectFilterValues(node: unknown, out: Array<{ col?: string; val: unknown; op: string }> = []) {
  if (!node || typeof node !== "object") return out;
  const o = node as Record<string, unknown>;
  if (o.__op === "eq" || o.__op === "ne" || o.__op === "inArray") {
    const colName = (o.col as { name?: string } | undefined)?.name;
    out.push({ col: colName, val: o.__op === "inArray" ? o.vals : o.val, op: String(o.__op) });
  } else if (o.__op === "and" && Array.isArray(o.conds)) {
    for (const c of o.conds) collectFilterValues(c, out);
  }
  return out;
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

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: {
      userId: mem.sessionUser.userId,
      email: mem.sessionUser.email,
      role: mem.sessionUser.role,
    },
    effectiveRole: mem.sessionUser.effectiveRole,
  }),
  requireAdminApi: async () => ({
    ok: true,
    user: { userId: 81, email: "admin@example.com", role: "admin" },
    effectiveRole: "admin",
  }),
  getAllowedConnectionIds: async () => null,
  connectionScopeCondition: () => undefined,
}));

vi.mock("@/db", () => {
  const makeSchemaTable = (name: string, cols: Record<string, string>) => {
    const obj: Record<string, unknown> = { __name: name };
    for (const [k, v] of Object.entries(cols)) obj[k] = { name: v };
    return obj;
  };

  const dbSchema = {
    users: makeSchemaTable("users", {
      id: "id",
      email: "email",
      passwordHash: "password_hash",
      role: "role",
      firstName: "first_name",
      isActive: "is_active",
      mustChangePassword: "must_change_password",
      autoAssociateAllSchools: "auto_associate_all_schools",
      createdAt: "created_at",
    }),
    pagecrawlConnections: makeSchemaTable("pagecrawlConnections", {
      id: "id",
      name: "name",
      ownerUserId: "owner_user_id",
      workspaceId: "workspace_id",
      isActive: "is_active",
    }),
    schools: makeSchemaTable("schools", {
      id: "id",
      connectionId: "connection_id",
      agencyId: "agency_id",
      name: "name",
      pageUrl: "page_url",
      normalizedUrl: "normalized_url",
      pagecrawlPageId: "pagecrawl_page_id",
      pagecrawlLink: "pagecrawl_link",
      labels: "labels",
      contentState: "content_state",
      contentStateReason: "content_state_reason",
      lastContentSeenAt: "last_content_seen_at",
      isTest: "is_test",
    }),
    userSchools: makeSchemaTable("userSchools", {
      userId: "user_id",
      schoolId: "school_id",
      accessSource: "access_source",
    }),
    urlRotationState: makeSchemaTable("urlRotationState", {
      normalizedUrl: "normalized_url",
      lastAssignedAssigneeId: "last_assigned_assignee_id",
    }),
    assignmentAssignees: makeSchemaTable("assignmentAssignees", {
      id: "id",
      name: "name",
      tabName: "tab_name",
      userId: "user_id",
      sortOrder: "sort_order",
      isActive: "is_active",
    }),
    assignmentSettings: makeSchemaTable("assignmentSettings", {
      id: "id",
      writesEnabled: "writes_enabled",
      startFrom: "start_from",
      lastAssignedAssigneeId: "last_assigned_assignee_id",
    }),
    rfpChanges: makeSchemaTable("rfpChanges", {
      id: "id",
      schoolId: "school_id",
      connectionId: "connection_id",
      agencyId: "agency_id",
      agencyName: "agency_name",
      changeType: "change_type",
      needsReview: "needs_review",
      rfpTitle: "rfp_title",
      rfpId: "rfp_id",
      dueDate: "due_date",
      dueDateParsed: "due_date_parsed",
      summary: "summary",
      rfpRowId: "rfp_row_id",
      detectedAt: "detected_at",
    }),
    rfps: makeSchemaTable("rfps", { id: "id", sourcePageUrl: "source_page_url", canonicalKey: "canonical_key", status: "status", agencyId: "agency_id" }),
    rfpAssignments: makeSchemaTable("rfpAssignments", {
      id: "id",
      canonicalIdentity: "canonical_identity",
      rfpChangeId: "rfp_change_id",
      rfpRowId: "rfp_row_id",
      schoolId: "school_id",
      connectionId: "connection_id",
      assigneeId: "assignee_id",
      assigneeName: "assignee_name",
      tabName: "tab_name",
      status: "status",
      assignmentKind: "assignment_kind",
      isTest: "is_test",
      reassignedFromId: "reassigned_from_id",
      assignedAt: "assigned_at",
      writtenAt: "written_at",
    }),
    processingLog: makeSchemaTable("processingLog", { id: "id" }),
  };

  const makeTx = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const txObj: Record<string, any> = {
      execute: async (rawQuery: unknown) => {
        const { text, params } = sqlToText(rawQuery);
        if (text.includes("table_name = 'user_schools'") || text.includes("table_name = 'url_rotation_state'")) {
          return [{ ok: 1 }];
        }
        if (text.includes("FROM user_schools us") && text.includes("INNER JOIN schools s")) {
          const url = typeof params[0] === "string" ? params[0] : "";
          const sid = typeof params[1] === "number" ? params[1] : typeof params[0] === "number" ? params[0] : null;
          const matchingSchoolIds = new Set(
            mem.schools
              .filter(
                (s) =>
                  !s.isTest &&
                  ((url && s.normalizedUrl === url) || (sid != null && s.id === sid))
              )
              .map((s) => s.id)
          );
          const uids = Array.from(
            new Set(mem.userSchools.filter((us) => matchingSchoolIds.has(us.schoolId)).map((us) => us.userId))
          );
          return uids.map((uid) => ({ user_id: uid }));
        }
        if (text.includes("FROM pagecrawl_connections") && text.includes("owner_user_id")) {
          const cid = Number(params[0]);
          const conn = mem.connections.find((c) => c.id === cid);
          return conn ? [{ owner_user_id: conn.ownerUserId }] : [];
        }
        if (text.includes("INSERT INTO url_rotation_state")) {
          const url = String(params[0] ?? "");
          if (params.length >= 2 && typeof params[1] === "number") {
            mem.urlRotation.set(url, params[1]);
          } else if (!mem.urlRotation.has(url)) {
            mem.urlRotation.set(url, null);
          }
          return [];
        }
        if (text.includes("FROM url_rotation_state") && text.includes("FOR UPDATE")) {
          const url = String(params[0] ?? "");
          return [{ last_assigned_assignee_id: mem.urlRotation.get(url) ?? null }];
        }
        if (text.includes("FROM rfp_assignments ra") && text.includes("INNER JOIN schools s")) {
          const url = String(params[0] ?? "");
          const urlSchoolIds = new Set(mem.schools.filter((s) => s.normalizedUrl === url).map((s) => s.id));
          const hit = [...mem.assignments]
            .filter(
              (a) =>
                a.schoolId != null &&
                urlSchoolIds.has(a.schoolId) &&
                a.assignmentKind === "initial" &&
                !a.isTest &&
                a.reassignedFromId == null &&
                a.status !== "withdrawn" &&
                a.status !== "reassigned"
            )
            .sort((a, b) => b.assignedAt.getTime() - a.assignedAt.getTime() || b.id - a.id)[0];
          return hit ? [{ assignee_id: hit.assigneeId }] : [];
        }
        return [];
      },
      insert: (table: { __name: string }) => ({
        values: (vals: Record<string, unknown> | Array<Record<string, unknown>>) => {
          const arr = Array.isArray(vals) ? vals : [vals];
          const exec = () => {
            if (table.__name === "users") {
              const u = arr[0]!;
              const row = {
                id: mem.nextUserId++,
                email: String(u.email),
                role: String(u.role ?? "member"),
                firstName: String(u.firstName ?? ""),
                isActive: u.isActive !== false,
                autoAssociateAllSchools: Boolean(u.autoAssociateAllSchools),
                mustChangePassword: true,
                createdAt: new Date(),
              };
              mem.users.push(row);
              return [row];
            }
            if (table.__name === "userSchools") {
              for (const item of arr) {
                const uid = Number(item.userId);
                const sid = Number(item.schoolId);
                if (!mem.userSchools.some((x) => x.userId === uid && x.schoolId === sid)) {
                  mem.userSchools.push({
                    userId: uid,
                    schoolId: sid,
                    accessSource: String(item.accessSource ?? "auto_global"),
                  });
                }
              }
              return arr;
            }
            if (table.__name === "assignmentAssignees") {
              const a = arr[0]!;
              const row = {
                id: mem.assignees.length + 1,
                name: String(a.name),
                tabName: String(a.tabName),
                userId: a.userId != null ? Number(a.userId) : null,
                sortOrder: Number(a.sortOrder ?? mem.assignees.length + 1),
                isActive: a.isActive !== false,
              };
              mem.assignees.push(row);
              return [row];
            }
            if (table.__name === "rfpAssignments") {
              const item = arr[0]!;
              const ci = String(item.canonicalIdentity);
              const cid = (item.rfpChangeId as number) ?? null;
              const kind = String(item.assignmentKind ?? "initial");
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
                rfpRowId: (item.rfpRowId as number) ?? null,
                schoolId: (item.schoolId as number) ?? null,
                connectionId: (item.connectionId as number) ?? null,
                assigneeId: Number(item.assigneeId),
                assigneeName: String(item.assigneeName),
                tabName: String(item.tabName),
                assignedDateIst: String(item.assignedDateIst),
                dateHeader: String(item.dateHeader),
                schoolName: String(item.schoolName ?? ""),
                rfpNumber: String(item.rfpNumber ?? ""),
                rfpTitle: String(item.rfpTitle ?? ""),
                portalUrl: String(item.portalUrl ?? ""),
                assignmentKind: kind,
                sheetStatusText: String(item.sheetStatusText ?? "New"),
                status: String(item.status ?? "pending_write"),
                assignedAt: (item.assignedAt as Date) ?? new Date(),
                writtenAt: null,
                reassignedFromId: null,
                isTest: Boolean(item.isTest),
              };
              mem.assignments.push(row);
              return [row];
            }
            return [];
          };
          return {
            onConflictDoNothing: () => ({
              returning: async () => exec(),
              then: (res: (v: unknown) => void) => res(exec()),
            }),
            returning: async () => exec(),
          };
        },
      }),
      update: (table: { __name: string }) => ({
        set: (vals: Record<string, unknown>) => ({
          where: () => ({
            returning: async () => {
              if (table.__name === "assignmentSettings" && vals.lastAssignedAssigneeId !== undefined) {
                mem.settings.lastAssignedAssigneeId = vals.lastAssignedAssigneeId as number | null;
              }
              return [];
            },
          }),
        }),
      }),
      select: (proj?: Record<string, unknown>) => ({
        from: (table: { __name: string }) => {
          let whereNode: unknown = null;
          let limitVal = 1000;
          let offsetVal = 0;
          const execSelect = () => {
            const filters = collectFilterValues(whereNode);
            if (table.__name === "users") {
              const emailFilter = filters.find((f) => f.col === "email");
              const res = emailFilter
                ? mem.users.filter((u) => u.email === emailFilter.val)
                : mem.users;
              return res.slice(offsetVal, offsetVal + limitVal);
            }
            if (table.__name === "assignmentSettings") {
              return [mem.settings];
            }
            if (table.__name === "assignmentAssignees") {
              return mem.assignees.filter((a) => a.isActive).sort((a, b) => a.sortOrder - b.sortOrder);
            }
            if (table.__name === "schools") {
              let filtered = mem.schools.filter((s) => !s.isTest);
              if (mem.sessionUser.effectiveRole === "member") {
                const allowedSchoolIds = new Set(
                  mem.userSchools.filter((us) => us.userId === mem.sessionUser.userId).map((us) => us.schoolId)
                );
                filtered = filtered.filter((s) => allowedSchoolIds.has(s.id));
              }
              if (proj && "count" in proj) {
                return [{ count: filtered.length }];
              }
              return filtered.slice(offsetVal, offsetVal + limitVal).map((s) => ({
                id: s.id,
                name: s.name,
                pageUrl: s.pageUrl,
                pagecrawlPageId: s.pagecrawlPageId,
                pagecrawlLink: null,
                labels: [],
                contentState: "active",
                contentStateReason: "",
                lastContentSeenAt: null,
              }));
            }
            if (table.__name === "rfpChanges") {
              const cid = filters.find((f) => f.col === "id")?.val;
              const c = mem.changes.find((x) => x.id === cid);
              if (!c) return [];
              const s = mem.schools.find((x) => x.id === c.schoolId) ?? null;
              return [{ change: c, school: s, rfp: null }];
            }
            if (table.__name === "rfpAssignments") {
              let list = mem.assignments.filter((a) => a.status !== "reassigned");
              const cidFilter = filters.find((f) => f.col === "rfp_change_id");
              if (cidFilter) list = list.filter((a) => a.rfpChangeId === cidFilter.val);
              const ciFilter = filters.find((f) => f.col === "canonical_identity");
              if (ciFilter) list = list.filter((a) => a.canonicalIdentity === ciFilter.val);
              return list.slice(0, limitVal);
            }
            return [];
          };
          const chain = {
            leftJoin: () => chain,
            where: (w: unknown) => {
              whereNode = w;
              return chain;
            },
            orderBy: () => chain,
            limit: (n: number) => {
              limitVal = n;
              return chain;
            },
            offset: (n: number) => {
              offsetVal = n;
              return chain;
            },
            then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
              Promise.resolve(execSelect()).then(res, rej),
          };
          return chain;
        },
      }),
      transaction: async <T>(fn: (t: typeof txObj) => Promise<T>) => fn(txObj),
    };
    return txObj;
  };

  return {
    getDb: () => makeTx(),
    schema: dbSchema,
  };
});

import {
  WORKSPACE_USER_MAPPINGS,
  associateNewUserWithAllSchools,
  formatWorkspaceConnectionLabel,
  normalizeWebsiteUrl,
  resetWorkspaceScopeCachesForTests,
  resolveMappedAssigneeForWorkspaceName,
} from "@/lib/workspace/urlScope";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { assignRfpChangeIfEligible, ensureAssigneeSheetTab, resetAssignmentRuntimeStateForTests } from "@/lib/sheets/assign";
import { DEFAULT_ASSIGN_SHEET_HEADERS, type AssignSheetAdapter } from "@/lib/sheets/assignAdapter";
import { GET as getSchools } from "@/app/api/schools/route";
import { POST as createUser } from "@/app/api/admin/users/route";

describe("Workspace allocation & website-scoped round-robin", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetMemState();
    resetWorkspaceScopeCachesForTests();
    resetAssignmentRuntimeStateForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("maps all 6 PageCrawl workspace names to exact portal assignees and formats labels cleanly", () => {
    expect(WORKSPACE_USER_MAPPINGS).toHaveLength(6);
    expect(resolveMappedAssigneeForWorkspaceName("RFP Collection - Akshay")).toBe("vansh");
    expect(resolveMappedAssigneeForWorkspaceName("RFP Collection - Daksh")).toBe("daksh");
    expect(resolveMappedAssigneeForWorkspaceName("RFP Collection - Manan")).toBe("priyansh");
    expect(resolveMappedAssigneeForWorkspaceName("RFP Collection - Mehil")).toBe("vansh");
    expect(resolveMappedAssigneeForWorkspaceName("RFP Collection - Pratham")).toBe("daksh");
    expect(resolveMappedAssigneeForWorkspaceName("RFP Collection - Priyansh")).toBe("priyansh");
    expect(resolveMappedAssigneeForWorkspaceName("My Workspace")).toBeNull();

    expect(formatWorkspaceConnectionLabel("Default (from .env)")).toBe("Default");
    expect(formatWorkspaceConnectionLabel("RFP Collection - Daksh")).toBe("RFP Collection - Daksh");

    expect(normalizeWebsiteUrl("https://www.Example.EDU/Bids/?utm_source=pc&page=2#top")).toBe(
      "https://example.edu/Bids?page=2"
    );
    expect(normalizeWebsiteUrl("https://example.edu:443/Bids/?page=2#section")).toBe(
      "https://example.edu/Bids?page=2"
    );
  });

  it("falls back to paginated /pages when simple=1&folder=* returns HTTP 500 (Daksh workspace)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("simple=1")) {
        return new Response(JSON.stringify({ message: "Server Error" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("page=1")) {
        return new Response(
          JSON.stringify({
            current_page: 1,
            last_page: 2,
            data: [{ id: 10, name: "School 10", url: "https://s10.edu/bids" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("page=2")) {
        return new Response(
          JSON.stringify({
            current_page: 2,
            last_page: 2,
            data: [{ id: 11, name: "School 11", url: "https://s11.edu/bids" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("[]", { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = new PageCrawlClient({ apiKey: "test-key", workspaceId: "1218562" });
    const pages = await client.listPages();

    expect(pages.map((p) => p.id)).toEqual(["10", "11"]);
    expect(pages.map((p) => p.url)).toEqual(["https://s10.edu/bids", "https://s11.edu/bids"]);
  });

  it("routes single-owner websites only to their owner and alternates shared URLs persistently", async () => {
    // 2 consecutive RFPs on Daksh Exclusive District -> BOTH must assign to daksh (never Vansh or Priyansh)
    mem.changes.push(
      {
        id: 1,
        connectionId: 2,
        schoolId: 101,
        agencyId: 10,
        agencyName: "Daksh Exclusive District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "HVAC Retrofit",
        rfpId: "RFP-1",
        dueDate: "2027-02-01",
        dueDateParsed: "2027-02-01",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T05:00:00Z"),
      },
      {
        id: 2,
        connectionId: 2,
        schoolId: 101,
        agencyId: 10,
        agencyName: "Daksh Exclusive District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Roof Replacement",
        rfpId: "RFP-2",
        dueDate: "2027-02-05",
        dueDateParsed: "2027-02-05",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T05:01:00Z"),
      }
    );

    const r1 = await assignRfpChangeIfEligible({ rfpChangeId: 1 });
    const r2 = await assignRfpChangeIfEligible({ rfpChangeId: 2 });
    expect(r1.assigned && r1.assignment?.assigneeName).toBe("daksh");
    expect(r2.assigned && r2.assignment?.assigneeName).toBe("daksh");

    // Shared URL held by Daksh (school 102) & Priyansh (school 103) -> alternates Daksh -> Priyansh -> Daksh
    mem.changes.push(
      {
        id: 3,
        connectionId: 2,
        schoolId: 102,
        agencyId: 11,
        agencyName: "Shared District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Shared Bid A",
        rfpId: "SH-A",
        dueDate: "2027-02-10",
        dueDateParsed: "2027-02-10",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T05:02:00Z"),
      },
      {
        id: 4,
        connectionId: 1,
        schoolId: 103,
        agencyId: 11,
        agencyName: "Shared District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Shared Bid B",
        rfpId: "SH-B",
        dueDate: "2027-02-11",
        dueDateParsed: "2027-02-11",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T05:03:00Z"),
      },
      // Duplicate of Shared Bid B arriving via Daksh's workspace -> must NOT rotate or reassign!
      {
        id: 5,
        connectionId: 2,
        schoolId: 102,
        agencyId: 11,
        agencyName: "Shared District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Shared Bid B",
        rfpId: "SH-B",
        dueDate: "2027-02-11",
        dueDateParsed: "2027-02-11",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T05:04:00Z"),
      },
      {
        id: 6,
        connectionId: 1,
        schoolId: 103,
        agencyId: 11,
        agencyName: "Shared District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Shared Bid C",
        rfpId: "SH-C",
        dueDate: "2027-02-12",
        dueDateParsed: "2027-02-12",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T05:05:00Z"),
      }
    );

    const s1 = await assignRfpChangeIfEligible({ rfpChangeId: 3 });
    const s2 = await assignRfpChangeIfEligible({ rfpChangeId: 4 });
    const sDup = await assignRfpChangeIfEligible({ rfpChangeId: 5 });
    const s3 = await assignRfpChangeIfEligible({ rfpChangeId: 6 });

    expect(s1.assigned && s1.assignment?.assigneeName).toBe("daksh");
    expect(s2.assigned && s2.assignment?.assigneeName).toBe("priyansh");
    expect(sDup.assigned).toBe(false);
    expect(sDup.reason).toBe("already_assigned");
    // Cursor remained on Priyansh after duplicate, so SH-C rotates cleanly back to Daksh
    expect(s3.assigned && s3.assignment?.assigneeName).toBe("daksh");
  });

  it("gives newly created users global school associations without altering existing users' My Schools", async () => {
    // Existing member Daksh sees ONLY schools 101 & 102 via /api/schools
    mem.sessionUser = { userId: 89, email: "daksh@example.com", role: "member", effectiveRole: "member" };
    const dakshRes = await getSchools(new NextRequest("http://localhost:3000/api/schools?limit=25"));
    const dakshBody = await dakshRes.json();
    expect(dakshBody.items.map((x: { id: number }) => x.id)).toEqual([101, 102]);

    // Admin creates a new member -> automatically associated with ALL 4 non-test schools
    mem.sessionUser = { userId: 81, email: "admin@example.com", role: "admin", effectiveRole: "admin" };
    const createRes = await createUser(
      new NextRequest("http://localhost:3000/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "newuser@example.com", password: "Password@123", role: "member" }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    const newUserId = Number(createdBody.user.id);

    mem.sessionUser = { userId: newUserId, email: "newuser@example.com", role: "member", effectiveRole: "member" };
    const newUserRes = await getSchools(new NextRequest("http://localhost:3000/api/schools?limit=25"));
    const newUserBody = await newUserRes.json();
    // 102 and 103 share the same normalized URL, so /api/schools deduplicates them to 1 entry
    expect(mem.userSchools.filter((us) => us.userId === newUserId).map((us) => us.schoolId)).toEqual([101, 102, 103, 104]);
    expect(newUserBody.items.map((x: { id: number }) => x.id)).toEqual([101, 102, 104]);

    // Re-running associateNewUserWithAllSchools stays idempotent and keeps Daksh scoped to [101, 102]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await associateNewUserWithAllSchools((await import("@/db")).getDb() as any, newUserId);
    mem.sessionUser = { userId: 89, email: "daksh@example.com", role: "member", effectiveRole: "member" };
    const dakshResAfter = await getSchools(new NextRequest("http://localhost:3000/api/schools?limit=25"));
    const dakshBodyAfter = await dakshResAfter.json();
    expect(dakshBodyAfter.items.map((x: { id: number }) => x.id)).toEqual([101, 102]);
  });

  it("shows a duplicate school URL only once even when one user holds it across multiple mapped workspaces", async () => {
    // Priyansh already holds school 103 (conn 1 -> https://shared-district.org/procurement?utm_source=pc).
    // Add another copy from Manan's workspace (also mapped to Priyansh -> userId 88) sharing the same URL.
    mem.schools.push({
      id: 105,
      connectionId: 4,
      agencyId: 11,
      name: "Shared District (Manan WS)",
      pageUrl: "https://www.shared-district.org/procurement/",
      normalizedUrl: "https://shared-district.org/procurement",
      pagecrawlPageId: "p-105",
      isTest: false,
    });
    mem.userSchools.push({ userId: 88, schoolId: 105, accessSource: "workspace_sync" });

    mem.sessionUser = { userId: 88, email: "priyansh@example.com", role: "member", effectiveRole: "member" };
    const priyanshRes = await getSchools(new NextRequest("http://localhost:3000/api/schools?limit=25"));
    const priyanshBody = await priyanshRes.json();
    expect(priyanshBody.items.map((x: { id: number }) => x.id)).toEqual([103]);
  });

  it("provisions round-robin assignee & copies Sheet header tab when creating a new member user", async () => {
    mem.sessionUser = { userId: 81, email: "admin@example.com", role: "admin", effectiveRole: "admin" };
    const createRes = await createUser(
      new NextRequest("http://localhost:3000/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "xyz@example.com", password: "Password@123", role: "member" }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    expect(createdBody.assignee).toMatchObject({
      name: "xyz",
      tabName: "xyz",
      sortOrder: 4,
    });
    const newUserId = Number(createdBody.user.id);

    // New member xyz joins round-robin on Daksh's URL (now eligible pool = [daksh, xyz])
    mem.changes.push(
      {
        id: 50,
        connectionId: 2,
        schoolId: 101,
        agencyId: 10,
        agencyName: "Daksh Exclusive District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Bid After New Member 1",
        rfpId: "NEW-1",
        dueDate: "2027-03-01",
        dueDateParsed: "2027-03-01",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T06:00:00Z"),
      },
      {
        id: 51,
        connectionId: 2,
        schoolId: 101,
        agencyId: 10,
        agencyName: "Daksh Exclusive District",
        changeType: "new_rfp",
        needsReview: false,
        rfpTitle: "Bid After New Member 2",
        rfpId: "NEW-2",
        dueDate: "2027-03-02",
        dueDateParsed: "2027-03-02",
        summary: "New RFP",
        rfpRowId: null,
        oldValue: "",
        newValue: "",
        adminCorrected: false,
        detectedAt: new Date("2026-12-18T06:01:00Z"),
      }
    );

    const a1 = await assignRfpChangeIfEligible({ rfpChangeId: 50 });
    const a2 = await assignRfpChangeIfEligible({ rfpChangeId: 51 });
    expect([a1.assignment?.assigneeName, a2.assignment?.assigneeName]).toEqual(["daksh", "xyz"]);
    expect(mem.assignees.find((a) => a.userId === newUserId)?.tabName).toBe("xyz");

    // Verify Sheet tab creation with copied Row 1 header via AssignSheetAdapter
    const tabs = new Map<string, number>([["daksh", 11]]);
    const tabRows = new Map<string, string[][]>([["daksh", [DEFAULT_ASSIGN_SHEET_HEADERS]]]);
    const mockAdapter: AssignSheetAdapter = {
      getSheetMap: async () => tabs,
      ensureTabs: async (names) => {
        for (const n of names) {
          if (!tabs.has(n)) tabs.set(n, tabs.size + 100);
        }
        return tabs;
      },
      ensureTabWithHeader: async (tabName) => {
        const created = !tabs.has(tabName);
        if (created) {
          tabs.set(tabName, 200);
          tabRows.set(tabName, [tabRows.get("daksh")![0]!]);
        }
        return { sheetId: tabs.get(tabName)!, created, copiedFromTemplate: true };
      },
      getRangeValues: async (range) => {
        const tab = range.split("!")[0]!.replace(/^'|'$/g, "");
        return tabRows.get(tab) ?? [];
      },
      appendRange: async () => {},
      batchUpdateValues: async () => {},
      formatDateHeaderRow: async () => {},
      deleteRows: async () => {},
    };
    const sheetRes = await ensureAssigneeSheetTab("xyz", { adapter: mockAdapter });
    expect(sheetRes.created).toBe(true);
    expect(sheetRes.copiedFromTemplate).toBe(true);
    expect(tabRows.get("xyz")?.[0]).toEqual(DEFAULT_ASSIGN_SHEET_HEADERS);
  });
});
