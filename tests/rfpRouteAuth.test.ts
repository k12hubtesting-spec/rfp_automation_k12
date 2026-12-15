import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
(globalThis as unknown as { React: typeof React }).React = React;

let mockSession: { user: { id: string; email: string; role: string } } | null = null;
let mockAllowedConnections: number[] | null = null;
let mockDbRow: Record<string, unknown> | null = null;

vi.mock("@/auth", () => ({
  auth: async () => mockSession,
}));

vi.mock("@/lib/api-auth", () => ({
  getAllowedConnectionIds: async () => mockAllowedConnections,
  connectionOrSharedScopeCondition: (col: unknown, allowed: number[] | null) =>
    allowed === null ? undefined : { col, allowed },
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    const e = new Error("NEXT_NOT_FOUND");
    (e as { digest?: string }).digest = "NEXT_NOT_FOUND";
    throw e;
  },
  redirect: (url: string) => {
    const e = new Error(`NEXT_REDIRECT:${url}`);
    throw e;
  },
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          leftJoin: () => ({
            where: (cond: unknown) => ({
              limit: async () => {
                if (!mockDbRow) return [];
                // Enforce connection scoping in mock if cond has allowed list
                const str = JSON.stringify(cond ?? "");
                if (mockAllowedConnections !== null && str.includes("allowed")) {
                  const rowConn = (mockDbRow.change as { connectionId?: number | null }).connectionId;
                  if (rowConn !== null && rowConn !== undefined && !mockAllowedConnections.includes(rowConn)) {
                    return [];
                  }
                }
                return [mockDbRow];
              },
            }),
          }),
        }),
      }),
    }),
  }),
  schema: {
    rfpChanges: { id: "id", schoolId: "school_id", rfpRowId: "rfp_row_id", connectionId: "connection_id" },
    schools: { id: "id" },
    rfps: { id: "id" },
  },
}));

import RfpDetailPage from "@/app/rfp/[id]/page";

describe("/rfp/[id] portal route access control", () => {
  beforeEach(() => {
    mockSession = null;
    mockAllowedConnections = null;
    mockDbRow = {
      change: {
        id: 1196,
        connectionId: 2,
        schoolId: 10,
        agencyName: "Asheville City Schools",
        sourceKey: "pagecrawl",
        sourceNotice: "",
        changeType: "new_rfp",
        rfpTitle: "Tuckpointing and Masonry Joint Repair",
        rfpId: "148-MAINT-060",
        dueDate: "1/27/2027 2:00 PM",
        summary: "New RFP posted",
        detectedAt: new Date("2026-12-11T10:00:00Z"),
        rfpDetails: { documents: [] },
      },
      school: {
        id: 10,
        name: "Asheville City Schools",
        pageUrl: "https://example.edu/bids",
      },
      rfp: {
        detailUrl: "https://example.edu/bids/148",
        documents: [],
        sourcePageUrl: "https://example.edu/bids",
      },
    };
  });

  it("redirects unauthenticated requests to /login", async () => {
    await expect(RfpDetailPage({ params: Promise.resolve({ id: "1196" }) })).rejects.toThrow(
      "NEXT_REDIRECT:/login"
    );
  });

  it("allows admins to view any connection's RFP", async () => {
    mockSession = { user: { id: "1", email: "admin@example.com", role: "admin" } };
    mockAllowedConnections = null;
    const el = await RfpDetailPage({ params: Promise.resolve({ id: "1196" }) });
    expect(el).toBeTruthy();
  });

  it("blocks members from opening another connection's RFP", async () => {
    mockSession = { user: { id: "2", email: "member@example.com", role: "member" } };
    mockAllowedConnections = [1]; // row is connectionId 2
    await expect(RfpDetailPage({ params: Promise.resolve({ id: "1196" }) })).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
  });

  it("allows members to open their own connection's RFP", async () => {
    mockSession = { user: { id: "2", email: "member@example.com", role: "member" } };
    mockAllowedConnections = [2];
    const el = await RfpDetailPage({ params: Promise.resolve({ id: "1196" }) });
    expect(el).toBeTruthy();
  });
});
