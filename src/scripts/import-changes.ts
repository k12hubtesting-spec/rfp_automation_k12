import "dotenv/config";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import {
  finalizeCheckLedgerOutcome,
  upsertCheckLedgerBeforeAnalysis,
} from "@/lib/pagecrawl/checkLedger";
import { parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { filterNoise } from "@/lib/pipeline/noiseFilter";
import { classifyDiff, ClassifierRateLimitError } from "@/lib/pipeline/classifier";
import { assertCliGeminiBudget, getValidatedGeminiRpd, getValidatedGeminiRpm } from "@/lib/pipeline/geminiLimiter";

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function importChanges() {
  const client = new PageCrawlClient();
  if (!client.isConfigured) {
    console.warn("[import:changes] PAGECRAWL_API_KEY is not set. Skipping.");
    return;
  }

  const limitArg = Number(parseArg("limit") || "50");
  const useAll = hasFlag("all");
  const useClassify = hasFlag("classify");
  if (useClassify) {
    getValidatedGeminiRpm();
    getValidatedGeminiRpd();
    const maxCallsRaw = parseArg("max-calls");
    const maxCalls = maxCallsRaw ? Number(maxCallsRaw) : null;
    await assertCliGeminiBudget({
      allowGemini: hasFlag("allow-gemini"),
      maxCalls,
      scriptName: "import:changes --classify",
    });
  }
  const limit = useAll ? Infinity : Math.max(1, Number.isFinite(limitArg) ? limitArg : 50);

  console.log(
    `[import:changes] Fetching pages from PageCrawl (limit=${useAll ? "all" : limit}, classify=${useClassify})...`
  );

  const url = new URL("https://pagecrawl.io/api/pages?simple=1&folder=*");
  if (process.env.PAGECRAWL_WORKSPACE_ID) {
    url.searchParams.set("workspace_id", process.env.PAGECRAWL_WORKSPACE_ID);
  }
  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${process.env.PAGECRAWL_API_KEY}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`PageCrawl API ${res.status}: ${await res.text()}`);
  }
  const rawPages = (await res.json()) as Array<Record<string, unknown>>;

  // Filter pages that have a latest change regardless of PageCrawl status, sorted newest first
  const changedPages = rawPages
    .filter((p) => {
      const latest = p.latest as Record<string, unknown> | null | undefined;
      return Boolean(latest && typeof latest.changed_at === "string");
    })
    .sort((a, b) => {
      const aTime = String((a.latest as Record<string, unknown>).changed_at ?? "");
      const bTime = String((b.latest as Record<string, unknown>).changed_at ?? "");
      return bTime.localeCompare(aTime);
    })
    .slice(0, limit);

  console.log(`[import:changes] Processing ${changedPages.length} recently changed page(s)...`);

  const db = getDb();
  let saved = 0;
  let skippedNoise = 0;
  let skippedExisting = 0;

  for (const p of changedPages) {
    const pageId = String(p.id ?? "");
    const name = String(p.name ?? "Unnamed School");
    const pageUrl = String(p.url ?? "");
    const slug = typeof p.slug === "string" ? p.slug : "";
    const pagecrawlLink = slug
      ? `https://pagecrawl.io/app/pages/${slug}`
      : `https://pagecrawl.io/monitor/${pageId}`;
    const latest = p.latest as Record<string, unknown>;
    const rawChangedAt = String(latest.changed_at);
    const detectedAtIso = rawChangedAt.includes("T")
      ? rawChangedAt
      : `${rawChangedAt.replace(" ", "T")}Z`;
    const humanDiff = typeof latest.human_difference === "string" ? latest.human_difference : "";
    const contents = typeof latest.contents === "string" ? latest.contents : "";

    const [school] = await db
      .select({ id: schema.schools.id })
      .from(schema.schools)
      .where(eq(schema.schools.pagecrawlPageId, pageId))
      .limit(1);

    if (!school) continue;

    // Fetch latest check ID & markdown diff if available
    let checkId = "";
    let markdownDiff = "";
    let aiSummary = "";
    let aiPriorityScore: number | null = null;
    try {
      const histUrl = new URL(`https://pagecrawl.io/api/pages/${encodeURIComponent(pageId)}/history?simple=1&take=1`);
      if (process.env.PAGECRAWL_WORKSPACE_ID) {
        histUrl.searchParams.set("workspace_id", process.env.PAGECRAWL_WORKSPACE_ID);
      }
      const hRes = await fetch(histUrl.toString(), {
        headers: {
          Authorization: `Bearer ${process.env.PAGECRAWL_API_KEY}`,
          Accept: "application/json",
        },
      });
      if (hRes.ok) {
        const hData = (await hRes.json()) as { checks?: Array<Record<string, unknown>> };
        const latestCheck = hData.checks?.[0];
        if (latestCheck?.id) {
          checkId = String(latestCheck.id);
          if (typeof latestCheck.ai_summary === "string") aiSummary = latestCheck.ai_summary;
          if (typeof latestCheck.priority_score === "number") aiPriorityScore = latestCheck.priority_score;
          markdownDiff = await client.getCheckDiffMarkdown(pageId, checkId).catch(() => "");
        }
      }
    } catch {
      // Fall back to latest.contents / human_difference
    }

    const parsedMd = markdownDiff ? parseMarkdownDiffLines(markdownDiff) : null;
    const hasDiff = Boolean(
      parsedMd && (parsedMd.added_lines.length > 0 || parsedMd.removed_lines.length > 0 || parsedMd.edited_lines.length > 0)
    );
    if (checkId) {
      await upsertCheckLedgerBeforeAnalysis({
        connectionId: null,
        pageId,
        checkId,
        sourcePath: "import",
        hasDiff,
        diffSize: markdownDiff.length,
        contentsSize: contents.length,
        rawPagecrawlStatus: String(p.status ?? "").toLowerCase(),
      });
    }
    if (!hasDiff || !parsedMd) {
      if (checkId) {
        await finalizeCheckLedgerOutcome({
          connectionId: null,
          pageId,
          checkId,
          outcome: "no_content_change",
          outcomeDetail: "empty_diff_in_import",
        });
      }
      // Never dump whole-page contents into added_lines when no diff lines exist
      continue;
    }

    const diff: NormalizedDiff = {
      page_id: pageId,
      school_name: name,
      page_url: pageUrl,
      pagecrawl_link: pagecrawlLink,
      detected_at: detectedAtIso,
      added_lines: parsedMd.added_lines,
      removed_lines: parsedMd.removed_lines,
      edited_lines: parsedMd.edited_lines,
      labels: [],
      context: humanDiff || undefined,
      full_contents: contents || undefined,
    };

    const noise = filterNoise(diff);
    if (noise.isNoise) {
      skippedNoise++;
      continue;
    }

    const changeKey = crypto
      .createHash("sha256")
      .update(`backfill:${pageId}:${checkId || detectedAtIso}`)
      .digest("hex");

    let changeType = "other";
    let rfpTitle = "";
    let rfpId = "";
    let dueDate = "";
    let oldValue = diff.removed_lines.join(" | ").slice(0, 500);
    let newValue = noise.survivingLines.join(" | ").slice(0, 500);
    let summary = humanDiff || `Existing change imported from PageCrawl (${detectedAtIso.slice(0, 10)}).`;
    let confidence = 0;
    let needsReview = true;
    let isImportant = false;
    let tags: string[] = [];
    let rfpDetails: Record<string, unknown> = {
      full_text: contents || noise.survivingLines.join("\n"),
    };

    if (useClassify) {
      try {
        const resCls = await classifyDiff(diff, noise.survivingLines, undefined, { callerType: "backfill" });
        const first = resCls.items[0];
        if (first && (!first.is_rfp_change || first.change_type === "not_relevant")) {
          skippedNoise++;
          continue;
        }
        if (first) {
          changeType = first.change_type;
          rfpTitle = first.rfp_title;
          rfpId = first.rfp_id;
          dueDate = first.due_date;
          oldValue = first.old_value || oldValue;
          newValue = first.new_value || newValue;
          summary = first.summary || summary;
          confidence = first.confidence;
          needsReview = Boolean(resCls.fallbackReason) || confidence < 0.7;
          if (!resCls.fallbackReason && first.is_rfp_change) {
            isImportant = true;
            tags = ["RFP", "Important"];
          }
          rfpDetails = {
            ...(first.rfp_details ?? {}),
            full_text: contents || noise.survivingLines.join("\n"),
          };
        }
      } catch (err) {
        if (err instanceof ClassifierRateLimitError) {
          console.warn(`[import:changes] Rate-limited by LLM; saving remaining items to Needs Review.`);
        }
      }
    }

    const inserted = await db
      .insert(schema.rfpChanges)
      .values({
        changeKey,
        schoolId: school.id,
        detectedAt: new Date(detectedAtIso),
        changeType,
        rfpTitle,
        rfpId,
        dueDate,
        oldValue,
        newValue,
        summary,
        confidence,
        needsReview,
        isImportant,
        tags,
        rfpDetails,
        reviewStatus: "new",
        notes: "",
        rawDiff: diff as unknown as Record<string, unknown>,
        aiSummary,
        aiPriorityScore,
      })
      .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
      .returning({ id: schema.rfpChanges.id });

    if (inserted[0]) saved++;
    else skippedExisting++;
  }

  console.log(
    `[import:changes] Summary: processed=${changedPages.length}, saved=${saved}, skipped_noise=${skippedNoise}, skipped_existing=${skippedExisting}`
  );
  await getPool().end();
}

importChanges().catch((err) => {
  console.error("[import:changes] Failed:", err);
  process.exit(1);
});
