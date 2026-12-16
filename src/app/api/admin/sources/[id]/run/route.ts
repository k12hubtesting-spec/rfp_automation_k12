import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { flushPendingAssignmentsToSheet } from "@/lib/sheets/assign";
import { runSourceSync } from "@/lib/sources/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const sourceId = Number(id);
  if (!Number.isInteger(sourceId) || sourceId <= 0) {
    return NextResponse.json({ error: "Invalid source ID" }, { status: 400 });
  }

  const db = getDb();
  const [src] = await db
    .select()
    .from(schema.sources)
    .where(eq(schema.sources.id, sourceId))
    .limit(1);

  if (!src) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (!src.isActive) {
    return NextResponse.json(
      { error: "Source is disabled. Enable it first before running." },
      { status: 400 }
    );
  }

  const summary = await runSourceSync(src.key, { maxRequests: 18 });
  const sheetFlush = await flushPendingAssignmentsToSheet({ includeFailed: false }).catch(
    () => null
  );
  return NextResponse.json({ ok: true, summary, ...(sheetFlush ? { sheetFlush } : {}) });
}
