import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const connId = Number(id);
  if (!Number.isInteger(connId) || connId <= 0) {
    return NextResponse.json({ error: "Invalid connection ID" }, { status: 400 });
  }

  const db = getDb();
  const [conn] = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.id, connId))
    .limit(1);

  if (!conn) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const apiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : "";
  if (!apiKey) {
    return NextResponse.json({ ok: false, error: "Connection has no API key" }, { status: 400 });
  }

  try {
    const client = new PageCrawlClient({
      apiKey,
      workspaceId: conn.workspaceId || undefined,
    });
    const pages = await client.listPages();
    return NextResponse.json({ ok: true, pageCount: pages.length });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Test failed" },
      { status: 502 }
    );
  }
}
