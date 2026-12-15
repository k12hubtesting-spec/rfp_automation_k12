import { NextRequest, NextResponse } from "next/server";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireMemberOrAdminApi } from "@/lib/api-auth";
import { mergeMissingRfpFields } from "@/lib/dedupe/service";

const actionSchema = z.object({
  id: z.number().int().positive(),
  action: z.enum(["merge", "dismiss"]),
});

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const db = getDb();
  const pairs = await db
    .select()
    .from(schema.possibleDuplicates)
    .where(eq(schema.possibleDuplicates.status, "pending"))
    .orderBy(desc(schema.possibleDuplicates.similarity))
    .limit(100);

  const rfpIds = Array.from(new Set(pairs.flatMap((p) => [p.rfpIdA, p.rfpIdB])));
  const agencyIds = Array.from(
    new Set(pairs.map((p) => p.agencyId).filter((id): id is number => id != null))
  );

  const [rfpRows, agencyRows] = await Promise.all([
    rfpIds.length > 0
      ? db.select().from(schema.rfps).where(inArray(schema.rfps.id, rfpIds))
      : Promise.resolve([]),
    agencyIds.length > 0
      ? db.select().from(schema.agencies).where(inArray(schema.agencies.id, agencyIds))
      : Promise.resolve([]),
  ]);

  const rfpMap = new Map(rfpRows.map((r) => [r.id, r]));
  const agencyMap = new Map(agencyRows.map((a) => [a.id, a]));

  const items = [];
  for (const p of pairs) {
    const a = rfpMap.get(p.rfpIdA);
    const b = rfpMap.get(p.rfpIdB);
    const ag = p.agencyId ? agencyMap.get(p.agencyId) : undefined;
    if (a && b) {
      items.push({
        id: p.id,
        reason: p.reason,
        similarity: p.similarity,
        agencyName: ag?.canonicalName ?? a.agency ?? b.agency ?? "—",
        rfpA: {
          id: a.id,
          sourceKey: a.sourceKey,
          title: a.title,
          rfpNumber: a.rfpNumber,
          dueDate: a.dueDate,
        },
        rfpB: {
          id: b.id,
          sourceKey: b.sourceKey,
          title: b.title,
          rfpNumber: b.rfpNumber,
          dueDate: b.dueDate,
        },
      });
    }
  }

  return NextResponse.json({ items });
}

export async function POST(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const db = getDb();
  const [pair] = await db
    .select()
    .from(schema.possibleDuplicates)
    .where(eq(schema.possibleDuplicates.id, parsed.data.id))
    .limit(1);

  if (!pair) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (parsed.data.action === "dismiss") {
    await db
      .update(schema.possibleDuplicates)
      .set({ status: "dismissed", resolvedAt: new Date() })
      .where(eq(schema.possibleDuplicates.id, pair.id));
    return NextResponse.json({ ok: true, status: "dismissed" });
  }

  // Merge rfpIdB into rfpIdA
  const [a] = await db.select().from(schema.rfps).where(eq(schema.rfps.id, pair.rfpIdA)).limit(1);
  const [b] = await db.select().from(schema.rfps).where(eq(schema.rfps.id, pair.rfpIdB)).limit(1);
  if (a && b) {
    const merged = mergeMissingRfpFields(a, {
      sourceKey: b.sourceKey,
      title: b.title,
      rfpNumber: b.rfpNumber,
      dueDate: b.dueDate,
      status: b.status,
      description: b.description,
      detailUrl: b.detailUrl,
      documents: b.documents,
      postedDate: b.postedDate,
    });
    await db.update(schema.rfps).set(merged).where(eq(schema.rfps.id, a.id));
    await db
      .update(schema.rfpSources)
      .set({ rfpId: a.id })
      .where(eq(schema.rfpSources.rfpId, b.id));
    await db
      .update(schema.rfpChanges)
      .set({ rfpRowId: a.id })
      .where(eq(schema.rfpChanges.rfpRowId, b.id));
    await db
      .update(schema.possibleDuplicates)
      .set({ status: "merged", resolvedAt: new Date() })
      .where(eq(schema.possibleDuplicates.id, pair.id));
    await db.delete(schema.rfps).where(eq(schema.rfps.id, b.id));
  }

  return NextResponse.json({ ok: true, status: "merged" });
}
