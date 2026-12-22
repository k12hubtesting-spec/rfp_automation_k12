import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  clearAllCachedLists,
  getCachedList,
  invalidateCachedList,
  setCachedList,
} from "@/lib/clientListCache";

const sqlTexts: string[] = [];

vi.mock("@/lib/api-auth", () => ({
  requireMemberOrAdminApi: async () => ({
    ok: true,
    user: { userId: 1, email: "admin@example.com", role: "admin" as const },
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
  connectionOrSharedScopeCondition: () => undefined,
  connectionScopeCondition: () => undefined,
  memberAssociatedConnectionsSql: () => ({}),
  memberAssociatedSchoolUrlSql: () => ({}),
}));

vi.mock("@/lib/dismissed/service", () => ({
  detectDismissedRecordsTable: async () => true,
  buildDiffPreviewLines: () => "",
  recordDismissedItem: async () => {},
  resolveDismissedItemByRef: async () => {},
}));

function extractSqlStrings(node: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (!node || typeof node !== "object" || seen.has(node)) return out;
  seen.add(node);
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj.value)) {
    for (const v of obj.value) extractSqlStrings(v, out, seen);
  }
  if (Array.isArray(obj.queryChunks)) {
    for (const ch of obj.queryChunks) extractSqlStrings(ch, out, seen);
  }
  return out;
}

vi.mock("@/db", () => ({
  getDb: () => ({
    execute: async (q: unknown) => {
      const sql = extractSqlStrings(q).join(" ");
      sqlTexts.push(sql);
      if (sql.includes("COUNT(*) FILTER")) {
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
  }),
  schema: {
    rfpChanges: { __name: "rfpChanges", id: "id" },
    checkLedger: { __name: "checkLedger", id: "id" },
    schools: { __name: "schools", id: "id" },
    webhookEvents: { __name: "webhookEvents", id: "id" },
    webhookAttempts: { __name: "webhookAttempts", id: "id" },
    processingLog: { __name: "processingLog", id: "id" },
    possibleDuplicates: { __name: "possibleDuplicates", id: "id" },
  },
}));

import { GET as getFilteredReports } from "@/app/api/filtered-reports/route";

describe("Client List Cache & Filtered-Reports TOAST Avoidance", () => {
  beforeEach(() => {
    clearAllCachedLists();
    sqlTexts.length = 0;
  });

  it("caches list entries, invalidates by prefix, and clears on logout", () => {
    setCachedList("changes:page=1", { items: [{ id: 1 }], total: 1 });
    setCachedList("filtered:all:all:1:", { items: [{ uid: "ledger:5" }], total: 1 });
    setCachedList("schools:page=1", { items: [{ id: 10 }], total: 1 });

    expect(getCachedList<{ total: number }>("changes:page=1")?.data.total).toBe(1);
    invalidateCachedList("filtered:");
    expect(getCachedList("filtered:all:all:1:")).toBeNull();
    expect(getCachedList("schools:page=1")).not.toBeNull();

    clearAllCachedLists();
    expect(getCachedList("changes:page=1")).toBeNull();
    expect(getCachedList("schools:page=1")).toBeNull();
  });

  it("does not join webhook_events TOAST jsonb inside ledger_visible during filtered-reports queries", async () => {
    const req = new NextRequest("http://localhost:3000/api/filtered-reports?category=all&page=1&limit=25");
    const res = await getFilteredReports(req);
    expect(res.status).toBe(200);

    const combinedSql = sqlTexts.join("\n");
    expect(combinedSql).toContain("ledger_visible");
    expect(combinedSql).not.toContain("we_sig");
  });
});
