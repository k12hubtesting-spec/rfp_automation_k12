import "dotenv/config";
import crypto from "crypto";
import { asc, eq } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { filterNoise } from "@/lib/pipeline/noiseFilter";
import { classifyDiff, ClassifierRateLimitError } from "@/lib/pipeline/classifier";
import { assertCliGeminiBudget, getValidatedGeminiRpd, getValidatedGeminiRpm } from "@/lib/pipeline/geminiLimiter";
import { fetchSchoolPage } from "@/lib/scraper/fetchSchoolPage";
import { extractRfpCandidates } from "@/lib/scraper/extractRfpCandidates";

async function reprocessAll() {
  getValidatedGeminiRpm();
  getValidatedGeminiRpd();
  const allowGemini = process.argv.includes("--allow-gemini");
  const maxCallsRaw = process.argv.find((a) => a.startsWith("--max-calls="))?.split("=")[1];
  const maxCalls = maxCallsRaw ? Number(maxCallsRaw) : null;
  await assertCliGeminiBudget({ allowGemini, maxCalls, scriptName: "reprocess:existing" });

  const db = getDb();
  const client = new PageCrawlClient();

  const rows = await db
    .select({
      change: schema.rfpChanges,
      school: schema.schools,
    })
    .from(schema.rfpChanges)
    .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(eq(schema.schools.isTest, false))
    .orderBy(asc(schema.rfpChanges.id));

  console.log(`[reprocess] Found ${rows.length} existing rfp_changes rows.`);
  console.log(
    "ID | School                         | Old Type          | New Type          | Title                                    | RFP #            | Due Date          | Docs"
  );
  console.log("-".repeat(155));

  for (const { change, school } of rows) {
    const oldType = change.changeType;
    const raw = change.rawDiff as unknown as NormalizedDiff;

    // 1. Fetch real PageCrawl diff.markdown for latest check
    let md = "";
    try {
      const hUrl = new URL(
        `https://pagecrawl.io/api/pages/${encodeURIComponent(school.pagecrawlPageId)}/history?simple=1&take=1`
      );
      if (process.env.PAGECRAWL_WORKSPACE_ID) {
        hUrl.searchParams.set("workspace_id", process.env.PAGECRAWL_WORKSPACE_ID);
      }
      const hRes = await fetch(hUrl.toString(), {
        headers: {
          Authorization: `Bearer ${process.env.PAGECRAWL_API_KEY}`,
          Accept: "application/json",
        },
      });
      if (hRes.ok) {
        const hData = (await hRes.json()) as { checks?: Array<Record<string, unknown>> };
        const chkId = hData.checks?.[0]?.id ? String(hData.checks[0].id) : "";
        if (chkId) {
          md = await client.getCheckDiffMarkdown(school.pagecrawlPageId, chkId).catch(() => "");
        }
      }
    } catch {
      // Keep existing raw diff if API fails
    }

    const parsedMd = md ? parseMarkdownDiffLines(md) : null;
    const fixedDiff: NormalizedDiff = {
      page_id: raw.page_id ?? school.pagecrawlPageId,
      school_name: raw.school_name ?? school.name,
      page_url: raw.page_url ?? school.pageUrl,
      pagecrawl_link: school.pagecrawlLink || raw.pagecrawl_link || "",
      detected_at: raw.detected_at ?? change.detectedAt.toISOString(),
      added_lines: parsedMd ? parsedMd.added_lines : raw.added_lines ?? [],
      removed_lines: parsedMd ? parsedMd.removed_lines : raw.removed_lines ?? [],
      edited_lines: parsedMd ? parsedMd.edited_lines : raw.edited_lines ?? [],
      labels: raw.labels ?? [],
      context: raw.context,
      full_contents: raw.full_contents,
    };

    const noise = filterNoise(fixedDiff);
    if (noise.isNoise) {
      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "not_relevant",
          isImportant: false,
          tags: [],
          needsReview: false,
          confidence: 1,
          summary: `Filtered as noise (${noise.droppedLines.length} lines matched noise rules).`,
          rawDiff: fixedDiff as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, change.id));

      console.log(
        `${String(change.id).padStart(2)} | ${school.name.slice(0, 30).padEnd(30)} | ${oldType.padEnd(17)} | ${"filtered_noise".padEnd(17)} | ${"".padEnd(40)} | ${"".padEnd(16)} | ${"".padEnd(17)} | 0`
      );
      continue;
    }

    // Only re-run Gemini on rows that were previously classified (id <= 44) or have RFP signals, to respect free-tier daily quota
    const shouldClassify = change.id <= 44;
    if (!shouldClassify) {
      await db
        .update(schema.rfpChanges)
        .set({
          rawDiff: fixedDiff as unknown as Record<string, unknown>,
          oldValue: fixedDiff.removed_lines.join(" | ").slice(0, 500),
          newValue: noise.survivingLines.join(" | ").slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, change.id));
      continue;
    }

    // Live fetch for document links
    let linksUnavailable = false;
    let docCount = 0;
    let rfpRowId: number | null = change.rfpRowId ?? null;

    const fetchRes = await fetchSchoolPage(school.pageUrl);
    if (!fetchRes.ok) {
      linksUnavailable = true;
    } else {
      const ext = extractRfpCandidates(fetchRes.html, fetchRes.finalUrl);
      if (ext.jsOnly) {
        linksUnavailable = true;
      } else if (ext.candidates.length > 0) {
        const cand = ext.candidates[0];
        docCount = cand.documents.length;
        const [upserted] = await db
          .insert(schema.rfps)
          .values({
            schoolId: school.id,
            rfpKey: cand.rfpKey,
            title: cand.title,
            rfpNumber: cand.rfpNumber,
            dueDate: cand.dueDate,
            status: cand.status,
            detailUrl: cand.detailUrl,
            documents: cand.documents,
            sourcePageUrl: fetchRes.finalUrl,
            linksFound: cand.linksFound,
          })
          .onConflictDoUpdate({
            target: [schema.rfps.schoolId, schema.rfps.rfpKey],
            set: {
              documents: cand.documents,
              detailUrl: cand.detailUrl,
              linksFound: cand.linksFound,
              lastSeenAt: new Date(),
            },
          })
          .returning({ id: schema.rfps.id });
        rfpRowId = upserted.id;
      }
    }

    try {
      const res = await classifyDiff(fixedDiff, noise.survivingLines);
      if (res.items.length === 0) continue;

      for (let idx = 0; idx < res.items.length; idx++) {
        const item = res.items[idx];
        const isRfp = !res.fallbackReason && item.is_rfp_change && item.change_type !== "not_relevant";

        if (idx === 0) {
          await db
            .update(schema.rfpChanges)
            .set({
              rfpRowId,
              linksUnavailable,
              changeType: item.change_type,
              rfpTitle: item.rfp_title,
              rfpId: item.rfp_id,
              dueDate: item.due_date,
              oldValue: item.old_value || fixedDiff.removed_lines.join(" | ").slice(0, 500),
              newValue: item.new_value || noise.survivingLines.join(" | ").slice(0, 500),
              summary: item.summary,
              confidence: item.confidence,
              needsReview: Boolean(res.fallbackReason) || (isRfp ? item.confidence < 0.7 : false),
              isImportant: isRfp,
              tags: isRfp ? ["RFP", "Important"] : [],
              rawDiff: fixedDiff as unknown as Record<string, unknown>,
              rfpDetails: {
                ...(item.rfp_details ?? {}),
                full_text: fixedDiff.full_contents || noise.survivingLines.join("\n"),
              },
              updatedAt: new Date(),
            })
            .where(eq(schema.rfpChanges.id, change.id));

          console.log(
            `${String(change.id).padStart(2)} | ${school.name.slice(0, 30).padEnd(30)} | ${oldType.padEnd(17)} | ${item.change_type.padEnd(17)} | ${(item.rfp_title || "").slice(0, 40).padEnd(40)} | ${(item.rfp_id || "").slice(0, 16).padEnd(16)} | ${(item.due_date || "").slice(0, 17).padEnd(17)} | ${docCount}`
          );
        } else if (isRfp) {
          const extraKey = crypto
            .createHash("sha256")
            .update(`${change.changeKey}:multi:${idx}:${item.rfp_title}:${item.rfp_id}`)
            .digest("hex");
          const [extra] = await db
            .insert(schema.rfpChanges)
            .values({
              changeKey: extraKey,
              schoolId: school.id,
              rfpRowId,
              linksUnavailable,
              detectedAt: change.detectedAt,
              changeType: item.change_type,
              rfpTitle: item.rfp_title,
              rfpId: item.rfp_id,
              dueDate: item.due_date,
              oldValue: item.old_value || "",
              newValue: item.new_value || "",
              summary: item.summary,
              confidence: item.confidence,
              needsReview: item.confidence < 0.7,
              isImportant: true,
              tags: ["RFP", "Important"],
              reviewStatus: "new",
              notes: "",
              rawDiff: fixedDiff as unknown as Record<string, unknown>,
              rfpDetails: {
                ...(item.rfp_details ?? {}),
                full_text: fixedDiff.full_contents || noise.survivingLines.join("\n"),
              },
            })
            .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
            .returning({ id: schema.rfpChanges.id });

          console.log(
            `${String(extra?.id ?? "+").padStart(2)} | ${school.name.slice(0, 30).padEnd(30)} | ${"(multi-item)".padEnd(17)} | ${item.change_type.padEnd(17)} | ${(item.rfp_title || "").slice(0, 40).padEnd(40)} | ${(item.rfp_id || "").slice(0, 16).padEnd(16)} | ${(item.due_date || "").slice(0, 17).padEnd(17)} | ${docCount}`
          );
        }
      }
    } catch (err) {
      if (err instanceof ClassifierRateLimitError) {
        console.warn(`[reprocess] Rate limited at #${change.id}: ${err.message}`);
        break;
      }
      throw err;
    }
  }

  await getPool().end();
}

reprocessAll().catch((err) => {
  console.error("[reprocess] Failed:", err);
  process.exit(1);
});
