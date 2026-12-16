import { NextRequest, NextResponse } from "next/server";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { getAllowedConnectionIds, requireMemberOrAdminApi } from "@/lib/api-auth";
import { mergeMissingRfpFields } from "@/lib/dedupe/service";

const actionSchema = z.object({
  id: z.number().int().positive(),
  action: z.enum(["merge", "dismiss"]),
});

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const rawPage = Number(sp.get("page") || "1");
  const rawLimit = Number(sp.get("limit") || "25");
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, Math.floor(rawLimit))) : 25;

  const db = getDb();
  const pairs = await db
    .select()
    .from(schema.possibleDuplicates)
    .where(eq(schema.possibleDuplicates.status, "pending"))
    .orderBy(desc(schema.possibleDuplicates.similarity))
    .limit(200);

  const rfpIds = Array.from(new Set(pairs.flatMap((p) => [p.rfpIdA, p.rfpIdB])));
  const agencyIds = Array.from(
    new Set(pairs.map((p) => p.agencyId).filter((id): id is number => id != null))
  );

  const [rfpRows, agencyRows, latestChanges, allowedIds] = await Promise.all([
    rfpIds.length > 0
      ? db.select().from(schema.rfps).where(inArray(schema.rfps.id, rfpIds))
      : Promise.resolve([]),
    agencyIds.length > 0
      ? db.select().from(schema.agencies).where(inArray(schema.agencies.id, agencyIds))
      : Promise.resolve([]),
    rfpIds.length > 0
      ? db
          .select({
            id: schema.rfpChanges.id,
            rfpRowId: schema.rfpChanges.rfpRowId,
            reviewStatus: schema.rfpChanges.reviewStatus,
            detectedAt: schema.rfpChanges.detectedAt,
          })
          .from(schema.rfpChanges)
          .where(inArray(schema.rfpChanges.rfpRowId, rfpIds))
          .orderBy(desc(schema.rfpChanges.detectedAt), desc(schema.rfpChanges.id))
      : Promise.resolve([]),
    getAllowedConnectionIds(authCheck.user, null, authCheck.policy),
  ]);

  const schoolIds = Array.from(
    new Set(rfpRows.map((r) => r.schoolId).filter((id): id is number => id != null))
  );
  const schoolRows =
    schoolIds.length > 0
      ? await db
          .select({
            id: schema.schools.id,
            name: schema.schools.name,
            pageUrl: schema.schools.pageUrl,
            pagecrawlLink: schema.schools.pagecrawlLink,
          })
          .from(schema.schools)
          .where(inArray(schema.schools.id, schoolIds))
      : [];

  const rfpMap = new Map(rfpRows.map((r) => [r.id, r]));
  const agencyMap = new Map(agencyRows.map((a) => [a.id, a]));
  const schoolMap = new Map(schoolRows.map((s) => [s.id, s]));
  const latestChangeByRfp = new Map<
    number,
    { id: number; reviewStatus: string; detectedAt: string | null }
  >();
  for (const ch of latestChanges) {
    if (ch.rfpRowId && !latestChangeByRfp.has(ch.rfpRowId)) {
      latestChangeByRfp.set(ch.rfpRowId, {
        id: ch.id,
        reviewStatus: ch.reviewStatus,
        detectedAt: ch.detectedAt instanceof Date ? ch.detectedAt.toISOString() : String(ch.detectedAt),
      });
    }
  }

  const allowedSet = allowedIds ? new Set(allowedIds) : null;
  const items = [];
  for (const p of pairs) {
    const a = rfpMap.get(p.rfpIdA);
    const b = rfpMap.get(p.rfpIdB);
    const ag = p.agencyId ? agencyMap.get(p.agencyId) : undefined;
    if (a && b) {
      if (
        allowedSet &&
        !(
          (a.connectionId != null && allowedSet.has(a.connectionId)) ||
          (b.connectionId != null && allowedSet.has(b.connectionId)) ||
          (a.connectionId == null && b.connectionId == null)
        )
      ) {
        continue;
      }
      const schoolA = a.schoolId ? schoolMap.get(a.schoolId) : undefined;
      const schoolB = b.schoolId ? schoolMap.get(b.schoolId) : undefined;
      const changeA = latestChangeByRfp.get(a.id);
      const changeB = latestChangeByRfp.get(b.id);
      items.push({
        id: p.id,
        reason: p.reason,
        similarity: p.similarity,
        agencyName: ag?.canonicalName ?? a.agency ?? b.agency ?? "—",
        createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : String(p.createdAt),
        rfpA: {
          id: a.id,
          sourceKey: a.sourceKey,
          title: a.title,
          rfpNumber: a.rfpNumber,
          dueDate: a.dueDate,
          schoolId: a.schoolId,
          schoolName: schoolA?.name ?? a.agency ?? "",
          pageUrl: schoolA?.pageUrl || a.sourcePageUrl || a.detailUrl || "",
          pagecrawlLink: schoolA?.pagecrawlLink ?? "",
          latestChangeId: changeA?.id ?? null,
          reviewStatus:
            changeA?.reviewStatus === "reviewed" || changeA?.reviewStatus === "flagged"
              ? changeA.reviewStatus
              : ("new" as const),
          detectedAt: changeA?.detectedAt ?? (a.lastSeenAt instanceof Date ? a.lastSeenAt.toISOString() : null),
        },
        rfpB: {
          id: b.id,
          sourceKey: b.sourceKey,
          title: b.title,
          rfpNumber: b.rfpNumber,
          dueDate: b.dueDate,
          schoolId: b.schoolId,
          schoolName: schoolB?.name ?? b.agency ?? "",
          pageUrl: schoolB?.pageUrl || b.sourcePageUrl || b.detailUrl || "",
          pagecrawlLink: schoolB?.pagecrawlLink ?? "",
          latestChangeId: changeB?.id ?? null,
          reviewStatus:
            changeB?.reviewStatus === "reviewed" || changeB?.reviewStatus === "flagged"
              ? changeB.reviewStatus
              : ("new" as const),
          detectedAt: changeB?.detectedAt ?? (b.lastSeenAt instanceof Date ? b.lastSeenAt.toISOString() : null),
        },
      });
    }
  }

  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const pagedItems = items.slice((safePage - 1) * limit, safePage * limit);

  return NextResponse.json({
    items: pagedItems,
    total,
    page: safePage,
    limit,
    totalPages,
  });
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
