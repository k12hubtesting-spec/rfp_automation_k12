import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";

const reqSchema = z.object({
  apiKey: z.string().optional(),
  connectionId: z.number().int().positive().optional(),
});

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = reqSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  let apiKey = parsed.data.apiKey?.trim() ?? "";
  if (!apiKey && parsed.data.connectionId) {
    const db = getDb();
    const [conn] = await db
      .select({ apiKeyEnc: schema.pagecrawlConnections.apiKeyEnc })
      .from(schema.pagecrawlConnections)
      .where(eq(schema.pagecrawlConnections.id, parsed.data.connectionId))
      .limit(1);
    if (conn?.apiKeyEnc) {
      apiKey = decryptSecret(conn.apiKeyEnc);
    }
  }

  if (!apiKey) {
    return NextResponse.json({ error: "Provide apiKey or connectionId" }, { status: 400 });
  }

  try {
    const client = new PageCrawlClient({ apiKey });
    const workspaces = await client.listWorkspaces();
    return NextResponse.json({ ok: true, workspaces });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to list workspaces" },
      { status: 502 }
    );
  }
}
