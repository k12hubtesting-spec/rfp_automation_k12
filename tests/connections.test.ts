import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { encryptSecret, decryptSecret, maskSecret } from "@/lib/crypto";

let mockSession: { user: { id: string; email: string; role: string } } | null = null;
let mockConnectionRow: {
  id: number;
  webhookSecretEnc: string;
  isActive: boolean;
} | null = null;
let mockAllowedConnections: Array<{ id: number }> = [];
let mockChangeRow: Record<string, unknown> | null = null;
let mockAdminConnectionRows: Array<{
  conn: {
    id: number;
    name: string;
    ownerUserId: number;
    workspaceId: string;
    apiKeyEnc: string;
    webhookSecretEnc: string;
    webhookSecretUpdatedAt: Date | null;
    webhookToken: string;
    isActive: boolean;
    lastImportAt: Date | null;
    createdAt: Date;
  };
  ownerEmail: string;
}> = [];

vi.mock("@/auth", () => ({
  auth: async () => mockSession,
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: (table: { __name?: string }) => ({
        where: () => ({
          limit: async () => {
            if (table?.__name === "pagecrawl_connections") {
              return mockConnectionRow ? [mockConnectionRow] : [];
            }
            if (table?.__name === "rfp_changes") {
              return mockChangeRow ? [mockChangeRow] : [];
            }
            return [];
          },
          then: (resolve: (val: unknown) => void) => {
            if (table?.__name === "pagecrawl_connections") {
              resolve(mockAllowedConnections);
            } else {
              resolve([]);
            }
          },
        }),
        leftJoin: () => ({
          leftJoin: () => ({
            where: () => ({
              limit: async () => (mockChangeRow ? [mockChangeRow] : []),
            }),
          }),
        }),
        innerJoin: () => ({
          leftJoin: () => ({
            where: () => ({
              limit: async () => (mockChangeRow ? [mockChangeRow] : []),
            }),
          }),
          orderBy: async () => mockAdminConnectionRows,
        }),
      }),
    }),
  }),
  schema: {
    pagecrawlConnections: {
      __name: "pagecrawl_connections",
      id: "id",
      ownerUserId: "owner_user_id",
      webhookToken: "webhook_token",
      webhookSecretEncrypted: "webhook_secret_encrypted",
      isActive: "is_active",
    },
    rfpChanges: {
      __name: "rfp_changes",
      id: "id",
      connectionId: "connection_id",
      schoolId: "school_id",
      rfpRowId: "rfp_row_id",
    },
    schools: { id: "id", name: "name", pageUrl: "page_url", pagecrawlLink: "pagecrawl_link" },
    users: { id: "id", email: "email" },
    rfps: { id: "id" },
    webhookEvents: { id: "id" },
  },
}));

vi.mock("@/lib/queue/boss", () => ({
  enqueueWebhookJob: vi.fn(),
}));

import { POST as postTokenWebhook } from "@/app/api/webhooks/pagecrawl/[webhook_token]/route";
import { GET as getAdminUsers } from "@/app/api/admin/users/route";
import { GET as getAdminConnections } from "@/app/api/admin/connections/route";
import { GET as getChangeById } from "@/app/api/changes/[id]/route";
import { getAllowedConnectionIds } from "@/lib/api-auth";

describe("Part D: Encryption, Per-Connection Webhooks & Isolation", () => {
  const originalKey = process.env.ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    mockSession = null;
    mockConnectionRow = null;
    mockAllowedConnections = [];
    mockChangeRow = null;
    mockAdminConnectionRows = [];
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = originalKey;
  });

  it("encrypts and decrypts secrets with AES-256-GCM and masks tail", () => {
    const plain = "pc_live_secret_9876543210";
    const enc = encryptSecret(plain);
    expect(enc).not.toContain(plain);
    expect(decryptSecret(enc)).toBe(plain);
    expect(maskSecret(plain)).toBe("••••3210");
  });

  it("fails fast when ENCRYPTION_KEY is missing", () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() => encryptSecret("test")).toThrow(/ENCRYPTION_KEY/i);
  });

  it("rejects unknown webhook_token or invalid signature with 401", async () => {
    mockConnectionRow = null;
    const req1 = new NextRequest("http://localhost:3000/api/webhooks/pagecrawl/bad-token", {
      method: "POST",
      body: JSON.stringify({ id: 1, page: { id: 2 } }),
      headers: { "content-type": "application/json", "x-pagecrawl-signature": "bad" },
    });
    const res1 = await postTokenWebhook(req1, { params: Promise.resolve({ webhook_token: "bad-token" }) });
    expect(res1.status).toBe(401);

    mockConnectionRow = {
      id: 1,
      webhookSecretEnc: encryptSecret("real-secret"),
      isActive: true,
    };
    const req2 = new NextRequest("http://localhost:3000/api/webhooks/pagecrawl/good-token", {
      method: "POST",
      body: JSON.stringify({ id: 1, page: { id: 2 } }),
      headers: { "content-type": "application/json", "x-pagecrawl-signature": "wrong-sig" },
    });
    const res2 = await postTokenWebhook(req2, { params: Promise.resolve({ webhook_token: "good-token" }) });
    expect(res2.status).toBe(401);
  });

  it("rejects members from admin-only routes (403), defaults to team-wide access, and supports legacy isolation", async () => {
    mockSession = { user: { id: "2", email: "member@example.com", role: "member" } };
    const adminRes = await getAdminUsers();
    expect(adminRes.status).toBe(403);

    // Default teamWideAccess=true (when access_policy_config missing or true): member sees all connections (null)
    const allowedDefault = await getAllowedConnectionIds({
      userId: 2,
      email: "member@example.com",
      role: "member",
    });
    expect(allowedDefault).toBeNull();

    // Legacy isolation mode: member owns connection 2, cross-connection change #99 returns 404
    mockAllowedConnections = [{ id: 2 }];
    mockChangeRow = null;
    const changeRes = await getChangeById(new NextRequest("http://localhost:3000/api/changes/99"), {
      params: Promise.resolve({ id: "99" }),
    });
    expect(changeRes.status).toBe(404);
  });

  it("returns masked webhookUrl for display and unmasked webhookUrlFull for copy", async () => {
    const prevAppUrl = process.env.APP_URL;
    const prevPublic = process.env.PUBLIC_BASE_URL;
    try {
      delete process.env.PUBLIC_BASE_URL;
      process.env.APP_URL = "https://rfpautomationk12.vercel.app/";
      mockSession = { user: { id: "1", email: "admin@example.com", role: "admin" } };
      mockAdminConnectionRows = [
        {
          conn: {
            id: 1,
            name: "Default",
            ownerUserId: 1,
            workspaceId: "ws_1",
            apiKeyEnc: "",
            webhookSecretEnc: "",
            webhookSecretUpdatedAt: null,
            webhookToken: "tok_secret_abcdef1234",
            isActive: true,
            lastImportAt: null,
            createdAt: new Date(),
          },
          ownerEmail: "admin@example.com",
        },
      ];

      const res = await getAdminConnections(
        new NextRequest("https://rfpautomationk12.vercel.app/api/admin/connections")
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.items).toHaveLength(1);
      expect(data.items[0].webhookUrl).toBe(
        "https://rfpautomationk12.vercel.app/api/webhooks/pagecrawl/••••1234"
      );
      expect(data.items[0].webhookUrlFull).toBe(
        "https://rfpautomationk12.vercel.app/api/webhooks/pagecrawl/tok_secret_abcdef1234"
      );
    } finally {
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
      if (prevPublic === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = prevPublic;
    }
  });
});
