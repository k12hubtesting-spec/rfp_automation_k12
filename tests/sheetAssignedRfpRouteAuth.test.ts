import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
(globalThis as unknown as { React: typeof React }).React = React;

const state = vi.hoisted(() => ({
  sessionUser: { id: "91", email: "agrata.sprigstack@outlook.com", role: "member" },
  allowedConnections: [] as number[] | null,
  assignments: [] as Array<{
    rfpChangeId: number;
    rfpRowId: number | null;
    assigneeId: number | null;
    assigneeName: string;
    tabName: string;
    status: string;
  }>,
  assignees: [
    { id: 4, name: "agrata", tabName: "agrata", userId: 91, sortOrder: 4, isActive: true },
    { id: 2, name: "vansh", tabName: "vansh", userId: 90, sortOrder: 2, isActive: true },
  ],
}));

vi.mock("@/auth", () => ({
  auth: async () => ({ user: state.sessionUser }),
}));

vi.mock("@/lib/api-auth", () => ({
  getAllowedConnectionIds: async () => state.allowedConnections,
  connectionOrSharedScopeCondition: (col: unknown, allowed: number[] | null) =>
    allowed === null ? undefined : { col, allowed },
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: Number(state.sessionUser.id), email: state.sessionUser.email, role: "member" as const },
    effectiveRole: "member" as const,
    policy: {
      teamWideAccess: false,
      blockedPages: [],
      blockedApis: [],
      blockedFields: [],
      blockedActions: [],
    },
  }),
  isActionBlocked: () => false,
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    const e = new Error("NEXT_NOT_FOUND");
    (e as { digest?: string }).digest = "NEXT_NOT_FOUND";
    throw e;
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

function hasAllowedScopeChunk(node: unknown, seen = new Set<unknown>()): boolean {
  if (!node || typeof node !== "object" || seen.has(node)) return false;
  seen.add(node);
  const obj = node as Record<string, unknown>;
  if ("allowed" in obj) return true;
  if (Array.isArray(obj.queryChunks)) {
    for (const c of obj.queryChunks) {
      if (hasAllowedScopeChunk(c, seen)) return true;
    }
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (hasAllowedScopeChunk(item, seen)) return true;
    }
  }
  return false;
}

vi.mock("@/db", async () => {
  const actualSchema = await vi.importActual<typeof import("@/db/schema")>("@/db/schema");
  const changeRow = {
    id: 2401,
    connectionId: 20, // Another workspace's connection
    schoolId: 501,
    rfpRowId: 8801,
    agencyName: "Hillsboro Deering Coop School District",
    sourceKey: "pagecrawl",
    sourceNotice: "",
    changeType: "new_rfp",
    rfpTitle: "RFP-HDES Roofing",
    rfpId: "RFP-HDES",
    dueDate: "01/20/2027",
    oldValue: "",
    newValue: "",
    summary: "New RFP posted",
    confidence: 0.95,
    needsReview: false,
    isImportant: true,
    tags: ["RFP"],
    linksUnavailable: false,
    reviewStatus: "new",
    adminCorrected: false,
    notes: "",
    rawDiff: {},
    rfpDetails: { documents: [] },
    aiSummary: "",
    aiPriorityScore: null,
    postedDate: "",
    detectedAt: new Date("2026-12-20T10:00:00Z"),
  };

  const makeSelectChain = (tbl: unknown) => {
    let whereCond: unknown = null;
    const chain: Record<string, unknown> = {
      leftJoin: () => chain,
      where: (w: unknown) => {
        whereCond = w;
        return chain;
      },
      orderBy: () => chain,
      limit: async () => resolveRows(),
      then: (res: (v: unknown) => void) => res(resolveRows()),
    };
    function resolveRows(): unknown[] {
      if (tbl === actualSchema.rfpChanges) {
        if (state.allowedConnections !== null && hasAllowedScopeChunk(whereCond)) {
          if (!state.allowedConnections.includes(changeRow.connectionId)) return [];
        }
        return [
          {
            change: changeRow,
            school: {
              id: 501,
              name: "Hillsboro Deering Coop School District",
              pageUrl: "https://sau34.org/bids",
              pagecrawlLink: "https://pagecrawl.io/app/pages/12220966",
              labels: [],
            },
            rfp: {
              id: 8801,
              detailUrl: "https://sau34.org/bids",
              documents: [],
              linksFound: false,
              status: "open",
              agency: "Hillsboro Deering Coop School District",
              postedDate: "",
              sourceNotice: "",
              sourcePageUrl: "https://sau34.org/bids",
            },
          },
        ];
      }
      if (tbl === actualSchema.assignmentAssignees) {
        return state.assignees;
      }
      if (tbl === actualSchema.users) {
        return [{ id: 91, isActive: true }, { id: 90, isActive: true }];
      }
      if (tbl === actualSchema.rfpAssignments) {
        return state.assignments;
      }
      return [];
    }
    return chain;
  };

  return {
    schema: actualSchema,
    getDb: () => ({
      select: () => ({
        from: (tbl: unknown) => makeSelectChain(tbl),
      }),
    }),
  };
});

import RfpDetailPage from "@/app/rfp/[id]/page";

describe("/rfp/[id] access for Sheet-assigned cross-connection RFPs", () => {
  beforeEach(() => {
    state.sessionUser = { id: "91", email: "agrata.sprigstack@outlook.com", role: "member" };
    state.allowedConnections = []; // Global member owns 0 PageCrawl connections
    state.assignments = [];
  });

  it("allows a member to open their Sheet-assigned /rfp/[id] even when the change originated on another connection", async () => {
    state.assignments = [
      {
        rfpChangeId: 2401,
        rfpRowId: 8801,
        assigneeId: 4,
        assigneeName: "agrata",
        tabName: "agrata",
        status: "written",
      },
    ];

    const el = await RfpDetailPage({ params: Promise.resolve({ id: "2401" }) });
    expect(el).toBeTruthy();
  });

  it("still returns 404 when the RFP belongs to another connection AND is assigned to a different member", async () => {
    state.assignments = [
      {
        rfpChangeId: 2401,
        rfpRowId: 8801,
        assigneeId: 2,
        assigneeName: "vansh",
        tabName: "vansh",
        status: "written",
      },
    ];

    await expect(RfpDetailPage({ params: Promise.resolve({ id: "2401" }) })).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
  });
});
