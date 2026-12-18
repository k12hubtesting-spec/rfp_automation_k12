import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { importPagesForConnection } from "@/scripts/import-pages";

export const runtime = "nodejs";
export const maxDuration = 60;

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

  try {
    const summary = await importPagesForConnection(conn);
    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Import failed" },
      { status: 502 }
    );
  }
}
