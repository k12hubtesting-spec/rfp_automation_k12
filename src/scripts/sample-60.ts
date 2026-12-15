import "dotenv/config";
import { getPool } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";
import { hasRfpSignals, isNonRfpOnlyText } from "@/lib/pipeline/classifier";

interface SampleRow {
  bucket: string;
  pagecrawlStatus: string;
  schoolName: string;
  pageId: string;
  checkId: string;
  changeId?: number;
  changeType: string;
  needsReview: boolean;
  rfpId: string;
  rfpTitle: string;
  dueDate: string;
  liveAdded: string[];
  liveRemoved: string[];
  liveEdited: Array<{ old: string; new: string }>;
  verdict: "ok" | "false_alarm" | "missed_rfp" | "unverifiable_empty_diff";
  reason: string;
}

function hasRealProcurementListing(lines: string[]): boolean {
  const joined = lines.join("\n").trim();
  if (!joined) return false;
  if (isNonRfpOnlyText(joined) && !hasRfpSignals(joined)) return false;
  if (hasRfpSignals(joined)) return true;
  // Also recognize explicit Bid Number / BDxxxxxx / Open-Close / accepting quotes / RFP title patterns
  if (/\b(?:bid\s*(?:number|no\.?|#)|BD\d{5,}|\d{2}-\d{3}\s+[A-Z]{4,})\b/i.test(joined)) return true;
  if (/\b(?:accepting\s+quotes|food\s+service\s+mgmt\s+rfp|close:\s*[A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4}|\(ADD\s+\d+\))\b/i.test(joined)) return true;
  return false;
}

async function main() {
  const pool = getPool();

  // Pull candidate checks across buckets:
  // 1) shown_new_rfp (~15)
  // 2) shown_needs_review (~12)
  // 3) hidden_other_changes (removed/status_changed/due_date_changed/addendum/other, ~11)
  // 4) hidden_not_relevant (~11)
  // 5) hidden_noise (from processing_log filtered_noise, ~11)
  const { rows: newRfpRows } = await pool.query(`
    SELECT c.id, c.change_type, c.needs_review, c.rfp_id, c.rfp_title, c.due_date, c.detected_at,
           s.name AS school_name, s.pagecrawl_page_id AS page_id, s.status AS pc_status,
           w.dedupe_key, w.connection_id
    FROM rfp_changes c
    JOIN schools s ON s.id = c.school_id
    LEFT JOIN webhook_events w ON w.dedupe_key LIKE 'conn:' || COALESCE(c.connection_id, 1) || ':pc:' || s.pagecrawl_page_id || ':%'
      AND ABS(EXTRACT(EPOCH FROM (COALESCE((w.parsed_body->>'changed_at')::timestamptz, w.received_at) - c.detected_at))) <= 120
    WHERE s.is_test = false AND c.change_type = 'new_rfp' AND c.needs_review = false
      AND w.dedupe_key IS NOT NULL
    ORDER BY random() LIMIT 15
  `);

  const { rows: needsReviewRows } = await pool.query(`
    SELECT c.id, c.change_type, c.needs_review, c.rfp_id, c.rfp_title, c.due_date, c.detected_at,
           s.name AS school_name, s.pagecrawl_page_id AS page_id, s.status AS pc_status,
           w.dedupe_key, w.connection_id
    FROM rfp_changes c
    JOIN schools s ON s.id = c.school_id
    LEFT JOIN webhook_events w ON w.dedupe_key LIKE 'conn:' || COALESCE(c.connection_id, 1) || ':pc:' || s.pagecrawl_page_id || ':%'
      AND ABS(EXTRACT(EPOCH FROM (COALESCE((w.parsed_body->>'changed_at')::timestamptz, w.received_at) - c.detected_at))) <= 120
    WHERE s.is_test = false AND c.needs_review = true AND c.change_type NOT IN ('not_relevant','filtered_noise','baseline')
      AND w.dedupe_key IS NOT NULL
    ORDER BY random() LIMIT 12
  `);

  const { rows: otherRows } = await pool.query(`
    SELECT c.id, c.change_type, c.needs_review, c.rfp_id, c.rfp_title, c.due_date, c.detected_at,
           s.name AS school_name, s.pagecrawl_page_id AS page_id, s.status AS pc_status,
           w.dedupe_key, w.connection_id
    FROM rfp_changes c
    JOIN schools s ON s.id = c.school_id
    LEFT JOIN webhook_events w ON w.dedupe_key LIKE 'conn:' || COALESCE(c.connection_id, 1) || ':pc:' || s.pagecrawl_page_id || ':%'
      AND ABS(EXTRACT(EPOCH FROM (COALESCE((w.parsed_body->>'changed_at')::timestamptz, w.received_at) - c.detected_at))) <= 120
    WHERE s.is_test = false AND c.needs_review = false
      AND c.change_type IN ('removed','status_changed','due_date_changed','addendum','closed_or_awarded','other')
      AND w.dedupe_key IS NOT NULL
    ORDER BY random() LIMIT 11
  `);

  const { rows: notRelRows } = await pool.query(`
    SELECT c.id, c.change_type, c.needs_review, c.rfp_id, c.rfp_title, c.due_date, c.detected_at,
           s.name AS school_name, s.pagecrawl_page_id AS page_id, s.status AS pc_status,
           w.dedupe_key, w.connection_id
    FROM rfp_changes c
    JOIN schools s ON s.id = c.school_id
    LEFT JOIN webhook_events w ON w.dedupe_key LIKE 'conn:' || COALESCE(c.connection_id, 1) || ':pc:' || s.pagecrawl_page_id || ':%'
      AND ABS(EXTRACT(EPOCH FROM (COALESCE((w.parsed_body->>'changed_at')::timestamptz, w.received_at) - c.detected_at))) <= 120
    WHERE s.is_test = false AND c.change_type = 'not_relevant'
      AND w.dedupe_key IS NOT NULL
    ORDER BY random() LIMIT 11
  `);

  const { rows: noiseRows } = await pool.query(`
    SELECT DISTINCT ON (w.id)
           w.id AS event_id, s.name AS school_name, s.pagecrawl_page_id AS page_id, s.status AS pc_status,
           w.dedupe_key, w.connection_id, p.outcome, p.details
    FROM processing_log p
    JOIN webhook_events w ON w.id = p.webhook_event_id
    JOIN schools s ON s.id = p.school_id
    WHERE s.is_test = false AND p.outcome = 'filtered_noise' AND w.dedupe_key LIKE 'conn:%:pc:%:%'
    ORDER BY w.id, random() LIMIT 11
  `);

  const connMap = new Map<number, PageCrawlClient>();
  const { rows: conns } = await pool.query(`SELECT id, api_key_enc, workspace_id FROM pagecrawl_connections`);
  for (const c of conns) {
    connMap.set(
      c.id,
      new PageCrawlClient({
        apiKey: decryptSecret(c.api_key_enc) || process.env.PAGECRAWL_API_KEY || "",
        workspaceId: c.workspace_id || process.env.PAGECRAWL_WORKSPACE_ID || "",
      })
    );
  }

  const { rows: errorStatusRows } = await pool.query(`
    SELECT DISTINCT ON (w.id)
           w.id AS event_id, s.name AS school_name, s.pagecrawl_page_id AS page_id, s.status AS pc_status,
           w.dedupe_key, w.connection_id, p.outcome,
           c.id AS change_id, c.change_type, c.needs_review, c.rfp_id, c.rfp_title, c.due_date
    FROM webhook_events w
    JOIN schools s ON s.connection_id = w.connection_id
      AND w.dedupe_key LIKE 'conn:' || w.connection_id || ':pc:' || s.pagecrawl_page_id || ':%'
    LEFT JOIN processing_log p ON p.webhook_event_id = w.id
    LEFT JOIN rfp_changes c ON c.school_id = s.id
      AND ABS(EXTRACT(EPOCH FROM (COALESCE((w.parsed_body->>'changed_at')::timestamptz, w.received_at) - c.detected_at))) <= 120
    WHERE s.is_test = false
      AND s.status NOT IN ('ok', 'notified')
      AND w.dedupe_key LIKE 'conn:%:pc:%:%'
    ORDER BY w.id DESC
    LIMIT 6
  `);

  const candidates = [
    ...errorStatusRows.map((r) => ({
      bucket: r.change_type === "new_rfp"
        ? "shown_new_rfp"
        : r.needs_review
          ? "shown_needs_review"
          : r.outcome === "filtered_noise"
            ? "hidden_noise"
            : r.change_type === "not_relevant"
              ? "hidden_not_relevant"
              : "hidden_other_changes",
      id: r.change_id ?? undefined,
      change_type: r.change_type || r.outcome || "filtered_noise",
      needs_review: Boolean(r.needs_review),
      rfp_id: r.rfp_id || "",
      rfp_title: r.rfp_title || "",
      due_date: r.due_date || "",
      ...r,
    })),
    ...newRfpRows.map((r) => ({ bucket: "shown_new_rfp", ...r })),
    ...needsReviewRows.map((r) => ({ bucket: "shown_needs_review", ...r })),
    ...otherRows.map((r) => ({ bucket: "hidden_other_changes", ...r })),
    ...notRelRows.map((r) => ({ bucket: "hidden_not_relevant", ...r })),
    ...noiseRows.map((r) => ({
      bucket: "hidden_noise",
      id: undefined,
      change_type: "filtered_noise",
      needs_review: false,
      rfp_id: "",
      rfp_title: "",
      due_date: "",
      ...r,
    })),
  ].slice(0, 60);

  const results: SampleRow[] = [];
  for (const cand of candidates) {
    const parts = String(cand.dedupe_key || "").split(":");
    const checkId = parts[parts.length - 1] || "";
    const pageId = String(cand.page_id || "");
    const client = connMap.get(cand.connection_id ?? 1);
    let md = "";
    if (client && pageId && checkId) {
      try {
        md = await client.getCheckDiffMarkdown(pageId, checkId);
      } catch {
        md = "";
      }
    }
    const parsed = parseMarkdownDiffLines(md);
    const allLive = [
      ...parsed.added_lines,
      ...parsed.removed_lines,
      ...parsed.edited_lines.flatMap((e) => [e.old, e.new]),
    ];

    let verdict: SampleRow["verdict"] = "ok";
    let reason = "Outcome matches live diff";

    if (allLive.length === 0) {
      verdict = "unverifiable_empty_diff";
      reason = "Live PageCrawl diff.markdown returned 0 changed lines";
    } else if (cand.bucket === "shown_new_rfp") {
      const addedHasRfp = hasRealProcurementListing(parsed.added_lines);
      const removedHasSame =
        parsed.removed_lines.length > 0 &&
        Boolean(cand.rfp_id) &&
        parsed.removed_lines.join(" ").toLowerCase().includes(String(cand.rfp_id).toLowerCase());
      if (!addedHasRfp || removedHasSame) {
        verdict = "false_alarm";
        reason = !addedHasRfp
          ? "Added lines in live diff lack real procurement listing signal"
          : "Listing ID also appeared in removed lines (not strictly new)";
      }
    } else if (cand.bucket === "hidden_not_relevant" || cand.bucket === "hidden_noise") {
      // Check if added lines contain an actual new RFP listing that was wrongly hidden
      const addedHasRealRfp = hasRealProcurementListing(parsed.added_lines);
      if (addedHasRealRfp) {
        verdict = "missed_rfp";
        reason = "Added lines contain a real procurement signal/listing despite being hidden";
      }
    } else if (cand.bucket === "hidden_other_changes") {
      // Only a missed new RFP if the diff has added-only procurement listing that wasn't removed/modified
      const addedOnly = parsed.added_lines.length > 0 && parsed.removed_lines.length === 0 && parsed.edited_lines.length === 0;
      if (addedOnly && hasRealProcurementListing(parsed.added_lines) && cand.change_type !== "addendum" && cand.change_type !== "closed_or_awarded") {
        verdict = "missed_rfp";
        reason = "Added-only procurement listing was hidden as other change without needs_review";
      }
    }

    results.push({
      bucket: cand.bucket,
      pagecrawlStatus: String(cand.pc_status || "ok"),
      schoolName: String(cand.school_name || ""),
      pageId,
      checkId,
      changeId: cand.id,
      changeType: String(cand.change_type),
      needsReview: Boolean(cand.needs_review),
      rfpId: String(cand.rfp_id || ""),
      rfpTitle: String(cand.rfp_title || ""),
      dueDate: String(cand.due_date || ""),
      liveAdded: parsed.added_lines.slice(0, 4),
      liveRemoved: parsed.removed_lines.slice(0, 3),
      liveEdited: parsed.edited_lines.slice(0, 2),
      verdict,
      reason,
    });
  }

  const byBucket: Record<string, Record<string, number>> = {};
  const byStatus: Record<string, Record<string, number>> = {};
  for (const r of results) {
    byBucket[r.bucket] = byBucket[r.bucket] || { total: 0, ok: 0, false_alarm: 0, missed_rfp: 0, unverifiable_empty_diff: 0 };
    byBucket[r.bucket].total++;
    byBucket[r.bucket][r.verdict]++;

    byStatus[r.pagecrawlStatus] = byStatus[r.pagecrawlStatus] || { total: 0, ok: 0, false_alarm: 0, missed_rfp: 0, unverifiable_empty_diff: 0 };
    byStatus[r.pagecrawlStatus].total++;
    byStatus[r.pagecrawlStatus][r.verdict]++;
  }

  const wrongItems = results.filter((r) => r.verdict === "false_alarm" || r.verdict === "missed_rfp");
  console.log(
    JSON.stringify(
      {
        totalSampled: results.length,
        byBucket,
        byStatus,
        falseAlarms: wrongItems.filter((w) => w.verdict === "false_alarm").length,
        missedRfps: wrongItems.filter((w) => w.verdict === "missed_rfp").length,
        wrongItems,
      },
      null,
      2
    )
  );
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
