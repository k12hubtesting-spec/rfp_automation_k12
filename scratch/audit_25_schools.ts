import "dotenv/config";
import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { extractBaselineCandidatesFromText } from "@/lib/pagecrawl/baselineListings";
import { extractRfpCandidates, extractRfpNumber } from "@/lib/scraper/extractRfpCandidates";
import { fetchSchoolPage } from "@/lib/scraper/fetchSchoolPage";

const normalizeRfpNumber = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const normalizeTitle = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

async function main() {
  const db = getDb();
  const [conn] = await db.select().from(schema.pagecrawlConnections).limit(1);
  const apiKey = conn?.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : process.env.PAGECRAWL_API_KEY;
  const workspaceId = conn?.workspaceId || process.env.PAGECRAWL_WORKSPACE_ID;
  const client = new PageCrawlClient({ apiKey, workspaceId });

  const sampleSchools = await db
    .select()
    .from(schema.schools)
    .where(and(eq(schema.schools.isTest, false), eq(schema.schools.isProcurementPage, true)))
    .orderBy(sql`random()`)
    .limit(25);

  console.log(`Auditing ${sampleSchools.length} random procurement schools...\n`);

  let totalOnPage = 0;
  let totalInDb = 0;
  let totalMissing = 0;
  const rows: Array<{
    id: number;
    name: string;
    onPage: number;
    inDb: number;
    missing: string[];
    htmlStatus: string;
    docsInDb: number;
  }> = [];

  for (const s of sampleSchools) {
    let pcContents = "";
    try {
      const hist = await client.getPageHistoryWithLatest(s.pagecrawlPageId, 1);
      pcContents = hist.latestContents || s.lastContentSnapshot || "";
    } catch {
      pcContents = s.lastContentSnapshot || "";
    }

    const pageCands = extractBaselineCandidatesFromText(pcContents, s.name, true);
    let htmlStatus = "skipped";
    if (s.pageUrl && /^https?:\/\//i.test(s.pageUrl)) {
      const htmlRes = await fetchSchoolPage(s.pageUrl);
      htmlStatus = htmlRes.ok ? "200" : `err:${htmlRes.reason ?? "fetch"}`;
      if (htmlRes.ok) {
        const htmlExt = extractRfpCandidates(htmlRes.html, htmlRes.finalUrl);
        if (htmlExt.jsOnly) htmlStatus = "jsOnly";
        else {
          for (const hc of htmlExt.candidates) {
            const hNum = normalizeRfpNumber(hc.rfpNumber);
            const hTitle = normalizeTitle(hc.title);
            const dup = pageCands.some(
              (p) =>
                (hNum && normalizeRfpNumber(p.rfpNumber) === hNum) ||
                (hTitle.length >= 10 && normalizeTitle(p.title).includes(hTitle.slice(0, 20)))
            );
            if (!dup) {
              pageCands.push({
                title: hc.title,
                rfpNumber: hc.rfpNumber,
                dueDate: hc.dueDate,
                detailUrl: hc.detailUrl,
                documents: hc.documents,
              });
            }
          }
        }
      }
    }

    const dbRfps = await db
      .select()
      .from(schema.rfps)
      .where(and(eq(schema.rfps.schoolId, s.id), ne(schema.rfps.status, "no longer on page")));

    const missing: string[] = [];
    for (const pc of pageCands) {
      const pNum = normalizeRfpNumber(pc.rfpNumber || extractRfpNumber(pc.title));
      const pTitle = normalizeTitle(pc.title);
      const found = dbRfps.some((d) => {
        const dNum = normalizeRfpNumber(d.rfpNumber || extractRfpNumber(d.title));
        const dTitle = normalizeTitle(d.title);
        if (pNum && dNum && (pNum === dNum || dNum.includes(pNum) || pNum.includes(dNum))) return true;
        if (pTitle.length >= 10 && dTitle.length >= 10) {
          return dTitle.includes(pTitle.slice(0, 20)) || pTitle.includes(dTitle.slice(0, 20));
        }
        return false;
      });
      if (!found) missing.push(pc.title.slice(0, 80));
    }

    const docsInDb = dbRfps.reduce((acc, d) => acc + (d.documents?.length ?? 0), 0);
    totalOnPage += pageCands.length;
    totalInDb += dbRfps.length;
    totalMissing += missing.length;
    rows.push({
      id: s.id,
      name: s.name,
      onPage: pageCands.length,
      inDb: dbRfps.length,
      missing,
      htmlStatus,
      docsInDb,
    });
    await new Promise((r) => setTimeout(r, 120));
  }

  console.log("=== 25-SCHOOL ACCURACY AUDIT ===");
  console.log(JSON.stringify({ schoolsAudited: rows.length, totalOnPage, totalInDb, totalMissing }, null, 2));
  for (const r of rows) {
    console.log(
      `[${r.id}] ${r.name}: onPage=${r.onPage}, inDb=${r.inDb}, missing=${r.missing.length}, html=${r.htmlStatus}, docs=${r.docsInDb}${
        r.missing.length ? ` | MISSING: ${JSON.stringify(r.missing)}` : ""
      }`
    );
  }

  const [afterDocs] = (
    await db.execute(sql`
      SELECT
        count(DISTINCT school_id) FILTER (WHERE school_id IS NOT NULL AND jsonb_array_length(documents) > 0)::int AS schools_with_docs,
        count(*) FILTER (WHERE school_id IS NOT NULL AND jsonb_array_length(documents) > 0)::int AS listings_with_docs
      FROM rfps
    `)
  ).rows;
  console.log("After baseline doc stats:", JSON.stringify(afterDocs));

  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
