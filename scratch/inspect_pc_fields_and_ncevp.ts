import "dotenv/config";
import { sql } from "drizzle-orm";

async function main() {
  const { getDb } = await import("../src/db");
  const db = getDb();
  const { rfps, pagecrawlConnections } = await import("../src/db/schema");
  const { decryptSecret } = await import("../src/lib/crypto");
  // 1. Get PageCrawl credentials from default connection
  const [conn] = await db.select().from(pagecrawlConnections).limit(1);
  const apiKey = conn?.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : process.env.PAGECRAWL_API_KEY;
  const workspaceId = conn?.workspaceId || process.env.PAGECRAWL_WORKSPACE_ID;

  const pcHeaders = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "User-Agent": "RFPTracker-Audit/1.0",
  };

  const base = `https://pagecrawl.io/api`;
  const wsParam = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : "";
  const elvertaPageId = "12219073";
  const checkIds = ["329849221", "329217886", "320477212", "317178630"];

  console.log("=== 1. ELVERTA CHECKS ===");
  for (const cid of checkIds) {
    const mdRes = await fetch(`${base}/pages/${elvertaPageId}/checks/${cid}/diff.markdown${wsParam}`, { headers: pcHeaders });
    const mdText = mdRes.ok ? await mdRes.text() : `HTTP ${mdRes.status}`;
    const htmlRes = await fetch(`${base}/pages/${elvertaPageId}/checks/${cid}/diff.html${wsParam}`, { headers: pcHeaders });
    const htmlText = htmlRes.ok ? await htmlRes.text() : `HTTP ${htmlRes.status}`;
    const detailRes = await fetch(`${base}/pages/${elvertaPageId}/checks/${cid}${wsParam}`, { headers: pcHeaders });
    const detailJson = detailRes.ok ? await detailRes.json() : { status: detailRes.status };
    console.log(`Check ${cid}:`);
    console.log(`  diff.markdown (${mdRes.status}): ${JSON.stringify(mdText.slice(0, 500))}`);
    console.log(`  diff.html (${htmlRes.status}): ${JSON.stringify(htmlText.slice(0, 500))}`);
    console.log(`  check detail (${detailRes.status}) keys: ${Object.keys(detailJson?.data || detailJson || {}).join(", ")}`);
    const d = detailJson?.data || detailJson;
    if (d && typeof d === "object") {
      console.log(`  check detail html_difference len=${d.html_difference?.length ?? "null"}, page_elements=${Array.isArray(d.page_elements) ? d.page_elements.length : typeof d.page_elements}`);
      if (Array.isArray(d.page_elements) && d.page_elements.length > 0) {
        console.log(`  page_elements[0] keys: ${Object.keys(d.page_elements[0] || {}).join(", ")}`);
      }
    }
  }

  // Also check /pages/{id} and /pages/{id}/elements
  const pageRes = await fetch(`${base}/pages/${elvertaPageId}${wsParam}`, { headers: pcHeaders });
  const pageJson = pageRes.ok ? await pageRes.json() : { status: pageRes.status };
  const pData = pageJson?.data || pageJson;
  console.log("Page detail keys:", Object.keys(pData || {}).join(", "));
  if (pData?.latest) {
    console.log("Page latest keys:", Object.keys(pData.latest).join(", "));
    if (Array.isArray(pData.latest.page_elements) && pData.latest.page_elements.length > 0) {
      console.log("Page latest page_elements[0] keys:", Object.keys(pData.latest.page_elements[0] || {}).join(", "));
      console.log("Page latest page_elements[0] sample:", JSON.stringify(pData.latest.page_elements[0]).slice(0, 400));
    }
  }
  // Check elements on Page detail & diff.html body for links
  console.log("Page elements sample:", JSON.stringify(pData?.elements || null).slice(0, 500));
  const check329849221Html = await (await fetch(`${base}/pages/${elvertaPageId}/checks/329849221/diff.html${wsParam}`, { headers: pcHeaders })).text();
  console.log("diff.html <a href matches:", JSON.stringify([...check329849221Html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1], text: m[2].replace(/<[^>]+>/g, "").trim() }))));
  console.log("diff.html body tail:", JSON.stringify(check329849221Html.slice(-600)));

  // 2. Live fetch of Elverta page
  console.log("\n=== 2. ELVERTA LIVE HTML FETCH ===");
  try {
    const liveRes = await fetch("https://www.ejesd.net/apps/pages/index.jsp?uREC_ID=3660334&type=d&pREC_ID=2417108", {
      headers: { "User-Agent": "RFPTracker/1.0 (procurement-monitor)" },
    });
    const liveHtml = await liveRes.text();
    console.log(`Live fetch status=${liveRes.status}, len=${liveHtml.length}`);
    const matches = [...liveHtml.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .filter((m) => /27_105|27_110|Elverta|RFP|Switch|Cabling|QandA/i.test(m[0]))
      .map((m) => ({ href: m[1], text: m[2].replace(/<[^>]+>/g, "").trim() }));
    console.log("Matching anchors on live Elverta page:", JSON.stringify(matches, null, 2));
  } catch (err) {
    console.log("Live Elverta fetch error:", err instanceof Error ? err.message : String(err));
  }

  // 3. Live webhook html_difference stats
  console.log("\n=== 3. WEBHOOK_EVENTS HTML_DIFFERENCE STATS ===");
  const allStats = await db.execute(sql`
    SELECT
      coalesce(headers->>'x-ingest-source', 'live_webhook') as source,
      count(*)::int AS total,
      count(*) FILTER (WHERE parsed_body->'page'->'latest'->>'html_difference' IS NOT NULL AND parsed_body->'page'->'latest'->>'html_difference' <> '')::int AS with_html_diff,
      count(*) FILTER (WHERE parsed_body->'page'->'latest'->>'html_difference' ~* '<a\s')::int AS with_anchor_tags
    FROM webhook_events
    GROUP BY 1
    ORDER BY total DESC
  `);
  console.log("All webhook_events html_difference stats by source:", JSON.stringify(allStats.rows));

  const elvertaRows = await db.execute(sql`
    SELECT id, change_key, change_type, rfp_id, rfp_title, rfp_row_id, needs_review, ai_summary
    FROM rfp_changes WHERE school_id = 792 ORDER BY id DESC
  `);
  console.log("Elverta rfp_changes:", JSON.stringify(elvertaRows.rows, null, 2));

  const elvertaRfps = await db.execute(sql`
    SELECT id, rfp_number, title, status, documents, detail_url FROM rfps WHERE school_id = 792 ORDER BY id DESC
  `);
  console.log("Elverta rfps:", JSON.stringify(elvertaRfps.rows, null, 2));

  // 4. Inspect NC eVP solicitation 27582-PQB-RB1
  console.log("\n=== 4. NC eVP 27582-PQB-RB1 ===");
  const ncRows = await db
    .select({
      id: rfps.id,
      rfpNumber: rfps.rfpNumber,
      title: rfps.title,
      detailUrl: rfps.detailUrl,
      externalId: rfps.externalId,
      documents: rfps.documents,
      raw: rfps.raw,
    })
    .from(rfps)
    .where(sql`${rfps.rfpNumber} ILIKE '%27582-PQB-RB1%' OR ${rfps.title} ILIKE '%New Regional Outpatient Behavioral Health%'`)
    .limit(5);
  console.log("NC eVP DB rows:", JSON.stringify(ncRows.map((r) => ({ id: r.id, rfpNumber: r.rfpNumber, title: r.title, detailUrl: r.detailUrl, externalId: r.externalId, docs: r.documents })), null, 2));

  const targetUrl = ncRows[0]?.detailUrl;
  if (targetUrl) {
    console.log("Fetching NC eVP detail page...");
    const ncRes = await fetch(targetUrl, {
      headers: { "User-Agent": "RFPTracker/1.0 (procurement-monitor)" },
    });
    const ncHtml = await ncRes.text();
    console.log(`NC eVP detail status=${ncRes.status}, len=${ncHtml.length}`);
    // Look for attachment / file / subgrid / entityform / webapi / notes / annotation patterns
    const snippets = [
      ...ncHtml.matchAll(/.{0,120}(?:attach|annotation|download|file|__RequestVerificationToken|entity-notes|notes-control|data-url|subgrid).{0,180}/gi),
    ]
      .slice(0, 25)
      .map((m) => m[0].replace(/\s+/g, " ").trim());
    console.log("NC eVP HTML attachment/token snippets:", JSON.stringify(snippets, null, 2));
    // Also check if PDF filename appears directly in HTML
    const hasPdf = ncHtml.includes("27582-PQB-RB1.pdf") || ncHtml.includes("124.53");
    console.log("PDF filename or size directly in initial HTML:", hasPdf);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
