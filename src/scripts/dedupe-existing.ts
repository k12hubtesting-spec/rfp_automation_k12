import "dotenv/config";
import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import {
  computeCanonicalRfpKey,
  flagPossibleDuplicatesForRfp,
  mergeMissingRfpFields,
  resolveOrCreateAgency,
} from "@/lib/dedupe/service";

async function main() {
  const db = getDb();

  const [beforeCounts] = await db
    .select({
      agencies: sql<number>`(SELECT count(*)::int FROM agencies)`,
      rfps: sql<number>`count(*)::int`,
      rfpSources: sql<number>`(SELECT count(*)::int FROM rfp_sources)`,
      possibleDuplicates: sql<number>`(SELECT count(*)::int FROM possible_duplicates WHERE status = 'pending')`,
    })
    .from(schema.rfps);

  // 1. Link all non-test schools to canonical agencies
  const schools = await db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.isTest, false));

  for (const s of schools) {
    if (!s.agencyId) {
      const { agencyId } = await resolveOrCreateAgency({
        name: s.name,
        pageUrl: s.pageUrl,
        sourceKey: "pagecrawl",
      });
      await db.update(schema.schools).set({ agencyId }).where(eq(schema.schools.id, s.id));
    }
  }

  // Reload school -> agencyId map
  const updatedSchools = await db.select().from(schema.schools);
  const schoolAgencyMap = new Map(updatedSchools.map((s) => [s.id, s.agencyId]));

  // 2. Link rfps + rfp_changes to agencies, compute canonical_key, merge exact duplicates
  const allRfps = await db.select().from(schema.rfps);
  const canonicalOwners = new Map<string, typeof schema.rfps.$inferSelect>();
  const merges: Array<{ keptRfpId: number; mergedRfpId: number; canonicalKey: string; title: string }> = [];

  for (const rfp of allRfps) {
    let agencyId = rfp.agencyId ?? (rfp.schoolId ? schoolAgencyMap.get(rfp.schoolId) ?? null : null);
    if (!agencyId && rfp.agency) {
      const res = await resolveOrCreateAgency({
        name: rfp.agency,
        state: rfp.state,
        pageUrl: rfp.detailUrl || rfp.sourcePageUrl,
        sourceKey: rfp.sourceKey,
      });
      agencyId = res.agencyId;
    }

    const cKey = computeCanonicalRfpKey(agencyId, rfp.rfpNumber, rfp.title, rfp.dueDate);
    const existingOwner = canonicalOwners.get(cKey);

    if (existingOwner && existingOwner.id !== rfp.id) {
      // Exact duplicate! Merge into existingOwner
      const merged = mergeMissingRfpFields(existingOwner, {
        sourceKey: rfp.sourceKey,
        title: rfp.title,
        rfpNumber: rfp.rfpNumber,
        dueDate: rfp.dueDate,
        status: rfp.status,
        description: rfp.description,
        detailUrl: rfp.detailUrl,
        documents: rfp.documents,
        postedDate: rfp.postedDate,
      });
      await db.update(schema.rfps).set(merged).where(eq(schema.rfps.id, existingOwner.id));
      await db
        .insert(schema.rfpSources)
        .values({
          rfpId: existingOwner.id,
          sourceKey: rfp.sourceKey,
          externalId: rfp.externalId || rfp.rfpKey,
          sourceUrl: rfp.detailUrl || rfp.sourcePageUrl,
          raw: rfp.raw ?? {},
        })
        .onConflictDoNothing();
      await db
        .update(schema.rfpChanges)
        .set({ rfpRowId: existingOwner.id, agencyId })
        .where(eq(schema.rfpChanges.rfpRowId, rfp.id));
      await db.delete(schema.rfps).where(eq(schema.rfps.id, rfp.id));
      merges.push({
        keptRfpId: existingOwner.id,
        mergedRfpId: rfp.id,
        canonicalKey: cKey,
        title: rfp.title,
      });
      continue;
    }

    await db
      .update(schema.rfps)
      .set({
        agencyId,
        canonicalKey: cKey,
        fieldSources:
          Object.keys(rfp.fieldSources ?? {}).length > 0
            ? rfp.fieldSources
            : { title: rfp.sourceKey, rfpNumber: rfp.sourceKey, dueDate: rfp.sourceKey },
      })
      .where(eq(schema.rfps.id, rfp.id));

    await db
      .insert(schema.rfpSources)
      .values({
        rfpId: rfp.id,
        sourceKey: rfp.sourceKey,
        externalId: rfp.externalId || rfp.rfpKey,
        sourceUrl: rfp.detailUrl || rfp.sourcePageUrl,
        raw: rfp.raw ?? {},
      })
      .onConflictDoNothing();

    canonicalOwners.set(cKey, { ...rfp, agencyId, canonicalKey: cKey });
  }

  // Link rfp_changes.agencyId
  const changes = await db.select().from(schema.rfpChanges);
  for (const ch of changes) {
    if (!ch.agencyId && ch.schoolId) {
      const agId = schoolAgencyMap.get(ch.schoolId);
      if (agId) {
        await db.update(schema.rfpChanges).set({ agencyId: agId }).where(eq(schema.rfpChanges.id, ch.id));
      }
    }
  }

  // 3. Flag uncertain pairs into possible_duplicates
  const remainingRfps = await db.select().from(schema.rfps);
  for (const rfp of remainingRfps) {
    await flagPossibleDuplicatesForRfp(rfp.id);
  }

  const uncertainPairs = await db
    .select()
    .from(schema.possibleDuplicates)
    .where(eq(schema.possibleDuplicates.status, "pending"));

  const [afterCounts] = await db
    .select({
      agencies: sql<number>`(SELECT count(*)::int FROM agencies)`,
      rfps: sql<number>`count(*)::int`,
      rfpSources: sql<number>`(SELECT count(*)::int FROM rfp_sources)`,
      possibleDuplicates: sql<number>`(SELECT count(*)::int FROM possible_duplicates WHERE status = 'pending')`,
    })
    .from(schema.rfps);

  console.log(
    JSON.stringify(
      {
        beforeCounts,
        afterCounts,
        merges,
        uncertainPairsCount: uncertainPairs.length,
        uncertainPairs,
      },
      null,
      2
    )
  );
  await getPool().end();
}

main().catch((err) => {
  console.error("[dedupe-existing] Failed:", err);
  process.exit(1);
});
