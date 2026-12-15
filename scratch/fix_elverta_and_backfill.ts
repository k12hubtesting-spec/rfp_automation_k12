import "dotenv/config";
import { eq, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { mergeDocuments } from "@/lib/scraper/extractRfpCandidates";
import { runSourceSync } from "@/lib/sources/ingest";

async function main() {
  const db = getDb();

  console.log("=== 1. BEFORE: DOCS PER SCHOOL & ELVERTA ===");
  const [beforeDocs] = (
    await db.execute(sql`
      SELECT
        count(DISTINCT school_id) FILTER (WHERE school_id IS NOT NULL AND jsonb_array_length(documents) > 0)::int AS schools_with_docs,
        count(*) FILTER (WHERE school_id IS NOT NULL AND jsonb_array_length(documents) > 0)::int AS listings_with_docs
      FROM rfps
    `)
  ).rows;
  console.log("Before baseline doc stats:", JSON.stringify(beforeDocs));

  const elvertaRfpsBefore = await db
    .select({ id: schema.rfps.id, rfpNumber: schema.rfps.rfpNumber, title: schema.rfps.title, status: schema.rfps.status, isBaseline: schema.rfps.isBaseline, documents: schema.rfps.documents })
    .from(schema.rfps)
    .where(eq(schema.rfps.schoolId, 792));
  console.log("Elverta rfps BEFORE:", JSON.stringify(elvertaRfpsBefore, null, 2));

  // Fix Elverta: 2 RFPs (27_105, 27_110), 3 documents, 1 update (#1591 -> documents_added on 1626)
  const doc105 = {
    url: "https://4.files.edl.io/3374/11/13/26/231317-e62c8f6b-efa1-449b-975f-8ea74c43a80c.pdf",
    label: "Elverta YR 30 RFP 27_105 Switch Power Supplies",
    file_type: "pdf",
  };
  const doc110Main = {
    url: "https://4.files.edl.io/b5fb/11/13/26/231319-7e93d0af-0fbf-42b0-aeb6-91f9ff963080.pdf",
    label: "Elverta YR 30 RFP 27_110 Cabling Infrastructure",
    file_type: "pdf",
  };
  const doc110Qa = {
    url: "https://4.files.edl.io/707f/12/11/26/205614-152fc45d-6794-4713-9949-d55c30d3a32a.pdf",
    label: "Elverta YR30 RFP 27_110 QandA",
    file_type: "pdf",
  };

  await db
    .update(schema.rfps)
    .set({
      rfpNumber: "27_105",
      status: "existing",
      isBaseline: true,
      documents: mergeDocuments([], [doc105]),
      linksFound: true,
    })
    .where(eq(schema.rfps.id, 1625));

  await db
    .update(schema.rfps)
    .set({
      rfpNumber: "27_110",
      status: "existing",
      isBaseline: true,
      documents: mergeDocuments([], [doc110Main, doc110Qa]),
      linksFound: true,
    })
    .where(eq(schema.rfps.id, 1626));

  await db
    .update(schema.rfpChanges)
    .set({
      changeType: "documents_added",
      rfpRowId: 1626,
      rfpId: "27_110",
      rfpTitle: "Elverta YR 30 RFP 27_110 Cabling Infrastructure",
      oldValue: "",
      newValue: "Q&A posted",
      summary: "Q&A posted for Elverta YR 30 RFP 27_110 Cabling Infrastructure.",
      needsReview: false,
      adminCorrected: true,
    })
    .where(eq(schema.rfpChanges.id, 1591));

  // Delete standalone QandA RFP row #1711 now that #1591 is linked to parent #1626
  await db.delete(schema.rfps).where(eq(schema.rfps.id, 1711));

  const elvertaRfpsAfter = await db
    .select({ id: schema.rfps.id, rfpNumber: schema.rfps.rfpNumber, title: schema.rfps.title, status: schema.rfps.status, isBaseline: schema.rfps.isBaseline, documents: schema.rfps.documents })
    .from(schema.rfps)
    .where(eq(schema.rfps.schoolId, 792));
  const [change1591] = await db
    .select({ id: schema.rfpChanges.id, changeType: schema.rfpChanges.changeType, rfpRowId: schema.rfpChanges.rfpRowId, rfpId: schema.rfpChanges.rfpId, rfpTitle: schema.rfpChanges.rfpTitle, newValue: schema.rfpChanges.newValue, summary: schema.rfpChanges.summary })
    .from(schema.rfpChanges)
    .where(eq(schema.rfpChanges.id, 1591));
  console.log("Elverta rfps AFTER:", JSON.stringify(elvertaRfpsAfter, null, 2));
  console.log("Elverta change #1591 AFTER:", JSON.stringify(change1591, null, 2));

  console.log("\n=== 2. NC eVP ATTACHMENT BACKFILL (maxRequests=25) ===");
  const ncSummary = await runSourceSync("nc_evp", { maxRequests: 25, force: true });
  console.log("NC eVP ingest summary:", JSON.stringify(ncSummary, null, 2));

  const ncWithDocs = await db
    .select({
      id: schema.rfps.id,
      rfpNumber: schema.rfps.rfpNumber,
      title: schema.rfps.title,
      agency: schema.rfps.agency,
      documents: schema.rfps.documents,
    })
    .from(schema.rfps)
    .where(sql`${schema.rfps.sourceKey} = 'nc_evp' AND jsonb_array_length(${schema.rfps.documents}) > 0`)
    .limit(10);
  console.log("NC eVP solicitations with documents:", JSON.stringify(ncWithDocs, null, 2));

  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
