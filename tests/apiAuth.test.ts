import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

let mockSession: { user: { id: string; email: string; role: string } } | null = null;

vi.mock("@/auth", () => ({
  auth: async () => mockSession,
}));

vi.mock("@/db", () => {
  let selectCall = 0;
  const makeChain = (): Record<string, unknown> => {
    const chain: Record<string, unknown> = {
      from: () => makeChain(),
      innerJoin: () => makeChain(),
      leftJoin: () => makeChain(),
      where: () => makeChain(),
      groupBy: () => makeChain(),
      orderBy: () => makeChain(),
      limit: () => makeChain(),
      offset: async () => [{ id: 1, schoolName: "Kent ISD", changeType: "new_rfp", connectionId: 1 }],
      then: (resolve: (val: unknown) => void) => {
        selectCall++;
        if (selectCall === 1) {
          // owners list for admin
          resolve([{ userId: 1, email: "admin@example.com", connectionId: 1 }]);
        } else if (selectCall === 2) {
          // count query
          resolve([{ count: 1 }]);
        } else {
          resolve([{ id: 1, schoolName: "Kent ISD", changeType: "new_rfp", connectionId: 1 }]);
        }
      },
    };
    return chain;
  };
  return {
    getDb: () => ({
      select: () => makeChain(),
    }),
    schema: {
      rfpChanges: {
        id: "id",
        connectionId: "connection_id",
        changeKey: "change_key",
        schoolId: "school_id",
        detectedAt: "detected_at",
        changeType: "change_type",
        rfpTitle: "rfp_title",
        rfpId: "rfp_id",
        dueDate: "due_date",
        oldValue: "old_value",
        newValue: "new_value",
        summary: "summary",
        confidence: "confidence",
        needsReview: "needs_review",
        isImportant: "is_important",
        tags: "tags",
        rfpRowId: "rfp_row_id",
        linksUnavailable: "links_unavailable",
        reviewStatus: "review_status",
        notes: "notes",
        aiSummary: "ai_summary",
        aiPriorityScore: "ai_priority_score",
      },
      schools: { id: "id", name: "name", pageUrl: "page_url", pagecrawlLink: "pagecrawl_link", isTest: "is_test", connectionId: "connection_id" },
      rfps: { id: "id", detailUrl: "detail_url", documents: "documents", connectionId: "connection_id" },
      pagecrawlConnections: { id: "id", ownerUserId: "owner_user_id", isActive: "is_active" },
      users: { id: "id", email: "email" },
    },
  };
});

import { GET as getChanges } from "@/app/api/changes/route";
import { GET as getSchools } from "@/app/api/schools/route";
import { GET as getStats } from "@/app/api/stats/route";
import { GET as getErrors } from "@/app/api/errors/route";
import { GET as getAdminJobs } from "@/app/api/admin/jobs/route";

describe("API Authentication & Pagination", () => {
  beforeEach(() => {
    mockSession = null;
  });

  it("rejects unauthenticated requests to all protected endpoints with 401", async () => {
    const req = new NextRequest("http://localhost:3000/api/changes");
    expect((await getChanges(req)).status).toBe(401);
    expect((await getSchools(req)).status).toBe(401);
    expect((await getStats(req)).status).toBe(401);
    expect((await getErrors(req)).status).toBe(401);
    expect((await getAdminJobs(req)).status).toBe(401);
  });

  it("allows authenticated admin requests to /api/changes with pagination", async () => {
    mockSession = { user: { id: "1", email: "admin@example.com", role: "admin" } };
    const req = new NextRequest("http://localhost:3000/api/changes?page=2&limit=10");
    const res = await getChanges(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.page).toBe(2);
    expect(json.limit).toBe(10);
  });
});
