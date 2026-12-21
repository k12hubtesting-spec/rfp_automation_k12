import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: 1, email: "admin@rfpmonitor.local", role: "admin" as const },
    effectiveRole: "admin" as const,
    policy: {
      teamWideAccess: true,
      blockedPages: [],
      blockedApis: [],
      blockedFields: [],
      blockedActions: [],
    },
  }),
  getAllowedConnectionIds: async () => null,
  connectionScopeCondition: () => undefined,
}));

vi.mock("@/lib/sheets/resolveAssignee", () => ({
  lookupUserAssigneeName: async () => ({ assigneeName: null, hasAssigneesConfigured: false }),
}));

vi.mock("@/lib/workspace/urlScope", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace/urlScope")>("@/lib/workspace/urlScope");
  return {
    ...actual,
    detectUserSchoolsTable: async () => false,
    detectNormalizedUrlColumn: async () => false,
  };
});

vi.mock("@/db", async () => {
  const actualSchema = await vi.importActual<typeof import("@/db/schema")>("@/db/schema");
  return {
    schema: actualSchema,
    getDb: () => ({
      select: (proj?: Record<string, unknown>) => ({
        from: (tbl: unknown) => {
          const isCount = Boolean(proj && "count" in proj);
          const chain: Record<string, unknown> = {
            innerJoin: () => chain,
            leftJoin: () => chain,
            where: () => chain,
            groupBy: () => chain,
            orderBy: () => chain,
            limit: () => chain,
            offset: async () => resolveRows(),
            then: (res: (v: unknown) => void) => res(resolveRows()),
            catch: async () => resolveRows(),
          };
          function resolveRows(): unknown[] {
            if (isCount) return [{ count: 1 }];
            if (tbl === actualSchema.schools) {
              if (proj && "assigneeName" in proj) {
                return [{ schoolId: 101, assigneeName: "priyansh" }];
              }
              return [
                {
                  id: 101,
                  name: "Columbia County School District",
                  pageUrl: "https://www.ccboe.net/bids",
                  pagecrawlPageId: "12219859",
                  pagecrawlLink: "https://pagecrawl.io/app/pages/12219859",
                  labels: [],
                  contentState: "active",
                  contentStateReason: "",
                  lastContentSeenAt: new Date("2026-12-20T10:00:00Z"),
                },
              ];
            }
            if (tbl === actualSchema.rfpAssignments) {
              return [{ schoolId: 101, assigneeName: "daksh" }];
            }
            return [];
          }
          return chain;
        },
      }),
    }),
  };
});

import { GET as getSchools } from "@/app/api/schools/route";

describe("GET /api/schools assignedTo column", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("includes sorted deduplicated assignedTo names from workspace owners and active RFP assignments", async () => {
    const req = new NextRequest("http://localhost:3000/api/schools?limit=25");
    const res = await getSchools(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.items).toHaveLength(1);
    expect(json.items[0].assignedTo).toEqual(["daksh", "priyansh"]);
  });
});
