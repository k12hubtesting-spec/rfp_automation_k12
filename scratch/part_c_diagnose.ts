import "dotenv/config";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { fetchSchoolPage } from "@/lib/scraper/fetchSchoolPage";
import { extractRfpCandidates } from "@/lib/scraper/extractRfpCandidates";

async function main() {
  const db = getDb();

  // 1. Baseline leak check
  const [leakStats] = (
    await db.execute(sql`
      SELECT
        count(*) FILTER (WHERE is_baseline = true)::int AS total_baseline_rfps,
        (SELECT count(*)::int FROM rfp_changes rc JOIN rfps r ON rc.rfp_row_id = r.id WHERE r.is_baseline = true AND rc.change_type = 'new_rfp') AS baseline_in_new_rfp,
        (SELECT count(*)::int FROM rfp_assignments ra JOIN rfp_changes rc ON ra.rfp_change_id = rc.id JOIN rfps r ON rc.rfp_row_id = r.id WHERE r.is_baseline = true AND rc.change_type = 'new_rfp') AS baseline_assigned,
        (SELECT count(*)::int FROM rfp_assignments WHERE assigned_at >= '2026-12-14T07:25:00Z') AS assignments_since_baseline
      FROM rfps
    `)
  ).rows;
  console.log("=== 1. BASELINE LEAK CHECK ===");
  console.log(JSON.stringify(leakStats, null, 2));

  // 3. Listings without a number / due date
  const [noNumStats] = (
    await db.execute(sql`
      SELECT
        count(*)::int AS total_baseline,
        count(*) FILTER (WHERE rfp_number = '')::int AS without_number,
        count(*) FILTER (WHERE rfp_number = '' AND due_date = '')::int AS without_number_and_due_date
      FROM rfps WHERE is_baseline = true
    `)
  ).rows;
  console.log("\n=== 3. BASELINE WITHOUT NUMBER / DUE DATE ===");
  console.log(JSON.stringify(noNumStats, null, 2));

  // 4. Inspect the 10 named zero-listing schools
  const namedIds = [923, 997, 800, 805, 816, 826, 829, 1026, 879, 867];
  const zeroNamed = await db.select().from(schema.schools).where(inArray(schema.schools.id, namedIds));
  console.log("\n=== 4. 10 NAMED ZERO-LISTING SCHOOLS ===");
  for (const s of zeroNamed) {
    const snap = (s.lastContentSnapshot || "").trim();
    let htmlDiag = "no_url";
    if (s.pageUrl && /^https?:\/\//i.test(s.pageUrl)) {
      const res = await fetchSchoolPage(s.pageUrl);
      if (!res.ok) {
        htmlDiag = `fetch_err:${res.reason}`;
      } else {
        const ext = extractRfpCandidates(res.html, res.finalUrl);
        htmlDiag = ext.jsOnly ? "js_only" : `html_200(cands=${ext.candidates.length},len=${res.html.length})`;
      }
    }
    console.log(
      `[${s.id}] ${s.name}: snapLen=${snap.length}, html=${htmlDiag}, snapSample=${JSON.stringify(snap.slice(0, 120))}`
    );
  }

  // Total schools with 0 baseline listings
  const [zeroTotal] = (
    await db.execute(sql`
      SELECT count(*)::int AS schools_with_zero_baseline
      FROM schools s
      WHERE s.is_test = false
        AND NOT EXISTS (SELECT 1 FROM rfps r WHERE r.school_id = s.id AND r.is_baseline = true)
    `)
  ).rows;
  console.log("Total non-test schools with 0 baseline listings:", JSON.stringify(zeroTotal));

  // 5. Links coverage per source
  const linkCoverage = await db.execute(sql`
    SELECT
      source_key,
      count(*)::int AS total_listings,
      count(*) FILTER (WHERE jsonb_array_length(documents) > 0)::int AS with_documents,
      count(*) FILTER (WHERE jsonb_array_length(documents) > 0 OR detail_url <> '')::int AS with_doc_or_detail
    FROM rfps
    WHERE status <> 'no longer on page'
    GROUP BY 1
    ORDER BY total_listings DESC
  `);
  console.log("\n=== 5. LINKS COVERAGE PER SOURCE ===");
  console.log(JSON.stringify(linkCoverage.rows, null, 2));

  await getPool().end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
