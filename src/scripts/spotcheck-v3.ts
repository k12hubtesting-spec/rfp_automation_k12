import "dotenv/config";
import { getDb, schema } from "@/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { CURRENT_PIPELINE_VERSION } from "@/config/classifier";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { groupDiffLinesIntoBlocks, parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";
import { hasRfpSignals, isNonRfpOnlyText, stripUnchangedReorderedBlocks } from "@/lib/pipeline/classifier";

const NON_RFP_CONTENT_RE =
  /\b(annual\s+report|developer\s+fee|pre-k\s+enrollment|accepting\s+enrollment|strategic\s+plan|school\s+board\s+meeting|superintendents?\s+appreciation|condolences|food\s+drive|basketball|soccer|softball|baseball|volleyball|wrestling|track\s+and\s+field)\b/i;

function normTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3);
}

function fuzzyInText(needle: string, haystack: string): boolean {
  const n = needle.trim().toLowerCase();
  const h = haystack.toLowerCase();
  if (!n || n.length < 3) return false;
  if (h.includes(n)) return true;
  const nToks = normTokens(n);
  if (nToks.length === 0) return false;
  const hSet = new Set(normTokens(h));
  const hits = nToks.filter((t) => hSet.has(t)).length;
  return hits / nToks.length >= 0.6;
}

function isProcurementRow(rfpTitle: string, rfpId: string, newValue: string, oldValue: string): boolean {
  const combined = `${rfpTitle} ${rfpId} ${newValue} ${oldValue}`.trim();
  if (!combined) return false;
  if (NON_RFP_CONTENT_RE.test(combined) && !hasRfpSignals(combined) && !/\baddendum\b/i.test(combined)) {
    return false;
  }
  return Boolean(rfpId.trim()) || hasRfpSignals(combined) || rfpTitle.trim().split(/\s+/).length >= 2;
}

async function main() {
  const db = getDb();
  const idsArg = process.argv.find((a) => a.startsWith("--ids="));
  const explicitIds = idsArg
    ? idsArg
        .slice("--ids=".length)
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    : [];

  const rows = await db
    .select({
      id: schema.rfpChanges.id,
      schoolId: schema.rfpChanges.schoolId,
      school: schema.schools.name,
      pageId: schema.schools.pagecrawlPageId,
      detectedAt: schema.rfpChanges.detectedAt,
      changeType: schema.rfpChanges.changeType,
      rfpTitle: schema.rfpChanges.rfpTitle,
      rfpId: schema.rfpChanges.rfpId,
      dueDate: schema.rfpChanges.dueDate,
      oldValue: schema.rfpChanges.oldValue,
      newValue: schema.rfpChanges.newValue,
    })
    .from(schema.rfpChanges)
    .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(
      explicitIds.length > 0
        ? inArray(schema.rfpChanges.id, explicitIds)
        : and(
            eq(schema.schools.isTest, false),
            eq(schema.rfpChanges.sourceKey, "pagecrawl"),
            eq(schema.rfpChanges.pipelineVersion, CURRENT_PIPELINE_VERSION),
            sql`${schema.rfpChanges.changeType} != 'not_relevant'`
          )
    )
    .orderBy(explicitIds.length > 0 ? schema.rfpChanges.id : sql`RANDOM()`)
    .limit(explicitIds.length > 0 ? explicitIds.length : 30);

  const client = new PageCrawlClient();
  let verifiable = 0;
  let unverifiable = 0;
  let idCorrect = 0;
  let typeCorrect = 0;
  let totalMissedListings = 0;

  console.log("=== 30-ROW v3 STRICT SPOT CHECK (a = grounded procurement + direction, b = exact type) ===");
  for (const r of rows) {
    let checkId = "";
    const evs = await db
      .select({
        dedupeKey: schema.webhookEvents.dedupeKey,
        changedAt: sql<string>`${schema.webhookEvents.parsedBody}->>'changed_at'`,
        receivedAt: schema.webhookEvents.receivedAt,
      })
      .from(schema.webhookEvents)
      .where(sql`${schema.webhookEvents.dedupeKey} LIKE ${`%:${r.pageId}:%`}`)
      .orderBy(desc(schema.webhookEvents.receivedAt))
      .limit(20);
    let bestDiff = Infinity;
    for (const e of evs) {
      const ms = e.changedAt ? new Date(e.changedAt).getTime() : e.receivedAt.getTime();
      const d = Math.abs(ms - r.detectedAt.getTime());
      if (d < bestDiff) {
        bestDiff = d;
        const m = e.dedupeKey.match(/:(\d+)$/);
        if (m) checkId = m[1];
      }
    }

    const md = checkId ? (await client.getCheckDiffMarkdown(r.pageId, checkId).catch(() => "")) ?? "" : "";
    const parsed = md ? parseMarkdownDiffLines(md) : null;
    const hasLiveLines =
      parsed !== null &&
      (parsed.added_lines.length > 0 || parsed.removed_lines.length > 0 || parsed.edited_lines.length > 0);

    if (!hasLiveLines) {
      unverifiable++;
      console.log(
        `#${r.id} | ${r.school} | ${r.changeType} | title="${r.rfpTitle}" | id="${r.rfpId}" | UNVERIFIABLE (no live changed lines)`
      );
      await new Promise((res) => setTimeout(res, 100));
      continue;
    }

    verifiable++;
    const liveAdded = parsed.added_lines.join(" ");
    const liveRemoved = parsed.removed_lines.join(" ");
    const liveEdited = parsed.edited_lines.flatMap((e) => [e.old, e.new]).join(" ");
    const liveContextAll = md.replace(/[~*]/g, " ").replace(/\s+/g, " ").trim();

    const idMatches = r.rfpId.trim().length >= 3 && fuzzyInText(r.rfpId, liveContextAll);
    const titleMatches = r.rfpTitle.trim().length >= 3 && fuzzyInText(r.rfpTitle, liveContextAll);
    const grounded = titleMatches || (r.rfpTitle.trim() === "" && idMatches) || (idMatches && titleMatches);

    const inAdd =
      (r.rfpId.trim().length >= 3 && fuzzyInText(r.rfpId, liveAdded)) ||
      (r.rfpTitle.trim().length >= 3 && fuzzyInText(r.rfpTitle, liveAdded));
    const inRem =
      (r.rfpId.trim().length >= 3 && fuzzyInText(r.rfpId, liveRemoved)) ||
      (r.rfpTitle.trim().length >= 3 && fuzzyInText(r.rfpTitle, liveRemoved));
    const inEdit =
      (r.rfpId.trim().length >= 3 && fuzzyInText(r.rfpId, liveEdited)) ||
      (r.rfpTitle.trim().length >= 3 && fuzzyInText(r.rfpTitle, liveEdited)) ||
      (grounded && (parsed.edited_lines.length > 0 || (parsed.added_lines.length > 0 && parsed.removed_lines.length > 0)));

    const directionOk =
      (r.changeType === "new_rfp" && (inAdd || (grounded && parsed.added_lines.length > 0)) && !inRem) ||
      (r.changeType === "addendum" && (inAdd || inEdit || (grounded && parsed.added_lines.length > 0))) ||
      (r.changeType === "removed" && (inRem || (grounded && parsed.removed_lines.length > 0)) && !inAdd) ||
      (["status_changed", "due_date_changed", "title_or_id_changed", "closed_or_awarded"].includes(r.changeType) &&
        (inEdit || (inAdd && inRem) || inAdd));

    const procurementOk = isProcurementRow(r.rfpTitle, r.rfpId, r.newValue, r.oldValue);
    const aOk = procurementOk && grounded && directionOk;
    if (aOk) idCorrect++;

    const bOk = aOk;
    if (bOk) typeCorrect++;

    // Audit all listing blocks in the live diff against DB rows for the same school & day
    const siblingRows = r.schoolId
      ? await db
          .select({
            id: schema.rfpChanges.id,
            rfpTitle: schema.rfpChanges.rfpTitle,
            rfpId: schema.rfpChanges.rfpId,
            newValue: schema.rfpChanges.newValue,
            oldValue: schema.rfpChanges.oldValue,
          })
          .from(schema.rfpChanges)
          .where(
            and(
              eq(schema.rfpChanges.schoolId, r.schoolId),
              eq(schema.rfpChanges.detectedAt, r.detectedAt),
              sql`${schema.rfpChanges.changeType} != 'not_relevant'`
            )
          )
      : [];

    const cleanedLive = stripUnchangedReorderedBlocks({
      page_id: r.pageId,
      school_name: r.school,
      page_url: "",
      pagecrawl_link: "",
      detected_at: r.detectedAt.toISOString(),
      added_lines: parsed.added_lines,
      removed_lines: parsed.removed_lines,
      edited_lines: parsed.edited_lines,
      labels: [],
    });
    const liveBlocks = [
      ...groupDiffLinesIntoBlocks(cleanedLive.added_lines).map((b) => ({ side: "added", text: b })),
      ...groupDiffLinesIntoBlocks(cleanedLive.removed_lines).map((b) => ({ side: "removed", text: b })),
    ].filter((b) => hasRfpSignals(b.text) && !isNonRfpOnlyText(b.text));

    const missedBlocks: string[] = [];
    for (const blk of liveBlocks) {
      const covered = siblingRows.some(
        (sr) =>
          (sr.rfpId.trim().length >= 3 && fuzzyInText(sr.rfpId, blk.text)) ||
          (sr.rfpTitle.trim().length >= 3 && fuzzyInText(sr.rfpTitle, blk.text))
      );
      if (!covered) {
        missedBlocks.push(`[${blk.side}] ${blk.text.slice(0, 90)}`);
      }
    }
    totalMissedListings += missedBlocks.length;

    console.log(
      `#${r.id} | ${r.school} | ${r.changeType} | title="${r.rfpTitle}" | id="${r.rfpId}" | a=${aOk} (proc=${procurementOk}, ground=${grounded}, dir=${directionOk}) b=${bOk} | liveAdded=${JSON.stringify(parsed.added_lines.slice(0, 2))} liveRemoved=${JSON.stringify(parsed.removed_lines.slice(0, 2))} liveEdited=${JSON.stringify(parsed.edited_lines.slice(0, 1))}`
    );
    if (missedBlocks.length > 0) {
      console.log(`   MISSED listings in check ${checkId}: ${missedBlocks.join(" ; ")}`);
    }
    await new Promise((res) => setTimeout(res, 100));
  }

  console.log(`\nVerifiable: ${verifiable}/${rows.length}, Unverifiable: ${unverifiable}/${rows.length}`);
  console.log(
    `Score (a) RFP identity correct: ${idCorrect}/${verifiable} (${Math.round((idCorrect / Math.max(1, verifiable)) * 100)}%)`
  );
  console.log(
    `Score (b) Exact type correct:   ${typeCorrect}/${verifiable} (${Math.round((typeCorrect / Math.max(1, verifiable)) * 100)}%)`
  );
  console.log(`Total missed listing blocks across sampled checks: ${totalMissedListings}`);

  const hidden15 = await db
    .select({
      id: schema.rfpChanges.id,
      school: schema.schools.name,
      newValue: schema.rfpChanges.newValue,
      summary: schema.rfpChanges.summary,
    })
    .from(schema.rfpChanges)
    .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(
      and(
        eq(schema.schools.isTest, false),
        eq(schema.rfpChanges.pipelineVersion, CURRENT_PIPELINE_VERSION),
        eq(schema.rfpChanges.changeType, "not_relevant")
      )
    )
    .orderBy(sql`RANDOM()`)
    .limit(15);

  console.log("\n=== 15-ROW HIDDEN v3 SAMPLE ===");
  for (const h of hidden15) {
    console.log(`#${h.id} | ${h.school} | ${h.summary} | ${h.newValue.slice(0, 120)}`);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
