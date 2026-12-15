import "dotenv/config";
import { and, desc, eq } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { classifyDiff, ClassifierRateLimitError } from "@/lib/pipeline/classifier";
import { assertCliGeminiBudget, getValidatedGeminiRpd, getValidatedGeminiRpm } from "@/lib/pipeline/geminiLimiter";

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function classifyPending() {
  getValidatedGeminiRpm();
  getValidatedGeminiRpd();
  const allowGemini = process.argv.includes("--allow-gemini");
  const maxCallsRaw = parseArg("max-calls");
  const maxCalls = maxCallsRaw ? Number(maxCallsRaw) : null;
  await assertCliGeminiBudget({ allowGemini, maxCalls, scriptName: "classify:pending" });

  const limitArg = Number(parseArg("limit") || String(maxCalls));
  const limit = Math.min(maxCalls!, Math.max(1, Number.isFinite(limitArg) ? limitArg : maxCalls!));

  const db = getDb();
  const rows = await db
    .select({
      change: schema.rfpChanges,
      school: schema.schools,
    })
    .from(schema.rfpChanges)
    .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(
      and(
        eq(schema.schools.isTest, false),
        eq(schema.rfpChanges.confidence, 0),
        eq(schema.rfpChanges.changeType, "other")
      )
    )
    .orderBy(desc(schema.rfpChanges.detectedAt))
    .limit(limit);

  console.log(`[classify:pending] Classifying ${rows.length} pending change(s) with Gemini...`);

  let rfpCount = 0;
  let notRelevantCount = 0;

  for (const { change, school } of rows) {
    const raw = change.rawDiff as unknown as NormalizedDiff;
    const diff: NormalizedDiff = {
      page_id: raw.page_id ?? school.pagecrawlPageId,
      school_name: raw.school_name ?? school.name,
      page_url: raw.page_url ?? school.pageUrl,
      pagecrawl_link: raw.pagecrawl_link ?? school.pagecrawlLink,
      detected_at: raw.detected_at ?? change.detectedAt.toISOString(),
      added_lines: Array.isArray(raw.added_lines) ? raw.added_lines : [],
      removed_lines: Array.isArray(raw.removed_lines) ? raw.removed_lines : [],
      edited_lines: Array.isArray(raw.edited_lines) ? raw.edited_lines : [],
      labels: Array.isArray(raw.labels) ? raw.labels : [],
      context: raw.context,
      full_contents: raw.full_contents,
    };

    const survivingLines = [
      ...diff.added_lines,
      ...diff.removed_lines,
      ...diff.edited_lines.flatMap((e) => [e.old, e.new]),
    ].filter(Boolean);

    try {
      const res = await classifyDiff(diff, survivingLines);
      const first = res.items[0];
      if (!first) continue;

      const isRfp = !res.fallbackReason && first.is_rfp_change && first.change_type !== "not_relevant";
      if (isRfp) rfpCount++;
      else notRelevantCount++;

      const fullText =
        diff.full_contents ||
        (change.rfpDetails as { full_text?: string } | null)?.full_text ||
        survivingLines.join("\n");

      await db
        .update(schema.rfpChanges)
        .set({
          changeType: first.change_type,
          rfpTitle: first.rfp_title || change.rfpTitle,
          rfpId: first.rfp_id || change.rfpId,
          dueDate: first.due_date || change.dueDate,
          oldValue: first.old_value || change.oldValue,
          newValue: first.new_value || change.newValue,
          summary: first.summary || change.summary,
          confidence: first.confidence,
          needsReview: Boolean(res.fallbackReason) || (!isRfp ? false : first.confidence < 0.7),
          isImportant: isRfp,
          tags: isRfp ? ["RFP", "Important"] : [],
          rfpDetails: {
            ...(first.rfp_details ?? {}),
            full_text: fullText,
          },
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, change.id));

      console.log(
        `[classify:pending] #${change.id} (${school.name}): ${first.change_type} | isRFP=${isRfp} | title="${first.rfp_title}"`
      );
    } catch (err) {
      if (err instanceof ClassifierRateLimitError) {
        console.warn(`[classify:pending] Hit rate limit; stopping early (${err.message}).`);
        break;
      }
      throw err;
    }
  }

  console.log(
    `[classify:pending] Done. Marked ${rfpCount} as RFP+Important, ${notRelevantCount} as not_relevant.`
  );
  await getPool().end();
}

classifyPending().catch((err) => {
  console.error("[classify:pending] Failed:", err);
  process.exit(1);
});
