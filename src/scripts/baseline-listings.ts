import "dotenv/config";
import { and, eq, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { detectErrorPageInContent, isProcurementPageSchool } from "@/lib/pagecrawl/contentState";
import { baselineSchoolListings, type BaselineSchoolResult } from "@/lib/pagecrawl/baselineListings";

function parseArgs(argv: string[]) {
  let limit = Infinity;
  let schoolId: number | null = null;
  let allowGemini = false;
  let maxCalls = 20;
  let fetchHtml = true;

  for (const arg of argv) {
    if (arg.startsWith("--limit=")) limit = Math.max(1, Number(arg.slice(8)) || 1);
    else if (arg.startsWith("--school-id=")) schoolId = Number(arg.slice(12)) || null;
    else if (arg === "--allow-gemini") allowGemini = true;
    else if (arg.startsWith("--max-calls=")) maxCalls = Math.max(1, Number(arg.slice(12)) || 20);
    else if (arg === "--no-html") fetchHtml = false;
  }

  return { limit, schoolId, allowGemini, maxCalls, fetchHtml };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const db = getDb();

  const connections = await db.select().from(schema.pagecrawlConnections);
  const clientByConn = new Map<number, PageCrawlClient>();
  const pageContentsByConnPage = new Map<string, string>();

  for (const conn of connections) {
    const apiKey = conn.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : process.env.PAGECRAWL_API_KEY;
    const workspaceId = conn.workspaceId || process.env.PAGECRAWL_WORKSPACE_ID;
    if (!apiKey) continue;
    const client = new PageCrawlClient({ apiKey, workspaceId });
    clientByConn.set(conn.id, client);
  }

  const allSchools = await db
    .select()
    .from(schema.schools)
    .where(
      args.schoolId
        ? and(eq(schema.schools.id, args.schoolId), eq(schema.schools.isTest, false))
        : eq(schema.schools.isTest, false)
    );

  const changeCountRows = await db
    .select({
      schoolId: schema.rfpChanges.schoolId,
      cnt: sql<number>`count(*)::int`,
    })
    .from(schema.rfpChanges)
    .groupBy(schema.rfpChanges.schoolId);
  const changeCounts = new Map<number, number>();
  for (const r of changeCountRows) {
    if (r.schoolId !== null) changeCounts.set(r.schoolId, r.cnt);
  }

  const results: BaselineSchoolResult[] = [];
  const zeroProcSchools: Array<{ id: number; name: string; pageUrl: string }> = [];
  let geminiCallsUsed = 0;

  const targetSchools = allSchools.slice(0, Number.isFinite(args.limit) ? args.limit : allSchools.length);
  console.log(`[baseline:listings] Processing ${targetSchools.length} schools (allowGemini=${args.allowGemini}, fetchHtml=${args.fetchHtml})...`);

  for (let i = 0; i < targetSchools.length; i++) {
    const s = targetSchools[i];
    const connKey = `${s.connectionId ?? 0}:${s.pagecrawlPageId}`;
    let contents = pageContentsByConnPage.get(connKey) || s.lastContentSnapshot || "";

    if (!contents && s.connectionId && clientByConn.has(s.connectionId)) {
      try {
        const client = clientByConn.get(s.connectionId)!;
        const hist = await client.getPageHistoryWithLatest(s.pagecrawlPageId, 1);
        contents = hist.latestContents ?? "";
        await new Promise((r) => setTimeout(r, 120));
      } catch {
        // continue with empty contents
      }
    }

    if (!contents.trim() || detectErrorPageInContent(contents).isErrorPage) {
      const isProc =
        s.isProcurementPage ||
        isProcurementPageSchool({ name: s.name, pageUrl: s.pageUrl, labels: s.labels }, changeCounts.get(s.id) ?? 0);
      if (isProc) zeroProcSchools.push({ id: s.id, name: s.name, pageUrl: s.pageUrl });
      continue;
    }

    try {
      const canUseGemini = args.allowGemini && geminiCallsUsed < args.maxCalls;
      const res = await baselineSchoolListings(
        {
          id: s.id,
          connectionId: s.connectionId,
          name: s.name,
          pageUrl: s.pageUrl,
          labels: s.labels,
          isProcurementPage: s.isProcurementPage,
          rfpChangeCount: changeCounts.get(s.id) ?? 0,
        },
        contents,
        { allowGemini: canUseGemini, fetchHtml: args.fetchHtml }
      );
      if (canUseGemini && res.listingsExtracted > 0) geminiCallsUsed++;
      results.push(res);

      if (res.listingsExtracted === 0) {
        const isProc =
          s.isProcurementPage ||
          isProcurementPageSchool({ name: s.name, pageUrl: s.pageUrl, labels: s.labels }, changeCounts.get(s.id) ?? 0);
        if (isProc) zeroProcSchools.push({ id: s.id, name: s.name, pageUrl: s.pageUrl });
      }
    } catch (err) {
      results.push({
        schoolId: s.id,
        schoolName: s.name,
        listingsExtracted: 0,
        inserted: 0,
        updated: 0,
        markedGone: 0,
        withNumber: 0,
        withDueDate: 0,
        withDocuments: 0,
        htmlFetchOk: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if ((i + 1) % 25 === 0 || i + 1 === targetSchools.length) {
      console.log(`[baseline:listings] Progress: ${i + 1}/${targetSchools.length}`);
    }
  }

  const totalListings = results.reduce((s, r) => s + r.listingsExtracted, 0);
  const totalInserted = results.reduce((s, r) => s + r.inserted, 0);
  const totalUpdated = results.reduce((s, r) => s + r.updated, 0);
  const totalWithNumber = results.reduce((s, r) => s + r.withNumber, 0);
  const totalWithDueDate = results.reduce((s, r) => s + r.withDueDate, 0);
  const totalWithDocs = results.reduce((s, r) => s + r.withDocuments, 0);

  console.log("\n=== BASELINE SUMMARY ===");
  console.log(
    JSON.stringify(
      {
        schoolsProcessed: results.length,
        totalListings,
        inserted: totalInserted,
        updated: totalUpdated,
        withNumber: totalWithNumber,
        withDueDate: totalWithDueDate,
        withDocuments: totalWithDocs,
        errors: results.filter((r) => r.error).length,
      },
      null,
      2
    )
  );

  const top10 = [...results]
    .sort((a, b) => b.listingsExtracted - a.listingsExtracted)
    .slice(0, 10)
    .map((r) => ({ id: r.schoolId, name: r.schoolName, listings: r.listingsExtracted, withDocs: r.withDocuments }));
  console.log("\nTop 10 schools by extracted listings:", JSON.stringify(top10, null, 2));
  console.log(
    "\n10 procurement-like schools with 0 listings:",
    JSON.stringify(zeroProcSchools.slice(0, 10).map((s) => ({ id: s.id, name: s.name })), null, 2)
  );

  await getPool().end();
}

main().catch((err) => {
  console.error("[baseline:listings] Failed:", err);
  process.exit(1);
});
