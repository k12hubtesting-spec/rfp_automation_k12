import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import {
  finalizeCheckLedgerOutcome,
  recordPayloadInCheckLedger,
  upsertCheckLedgerBeforeAnalysis,
} from "@/lib/pagecrawl/checkLedger";
import {
  computeContentHash,
  computeSchoolContentState,
  detectErrorPageInContent,
} from "@/lib/pagecrawl/contentState";
import { parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";
import { assertCliGeminiBudget, getValidatedGeminiRpd, getValidatedGeminiRpm } from "@/lib/pipeline/geminiLimiter";
import { processWebhookEvent } from "@/lib/pipeline/processWebhook";

const CURSOR_FILE = path.join(os.tmpdir(), "rfp-monitor-analyze-all-cursor.json");

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const args = process.argv.slice(2);
  const allowGemini = args.includes("--allow-gemini");
  const maxCallsRaw = args.find((a) => a.startsWith("--max-calls="))?.split("=")[1];
  const maxCalls = maxCallsRaw ? Number(maxCallsRaw) : null;
  const reset = args.includes("--reset");
  const limitRaw = args.find((a) => a.startsWith("--limit="))?.split("=")[1];
  const pageLimit = limitRaw ? Number(limitRaw) : Infinity;
  const sinceRaw = args.find((a) => a.startsWith("--since="))?.split("=")[1];
  const sinceDate = sinceRaw ? new Date(sinceRaw) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  if (allowGemini) {
    getValidatedGeminiRpm();
    getValidatedGeminiRpd();
    await assertCliGeminiBudget({ allowGemini: true, maxCalls, scriptName: "analyze:all" });
  }

  const db = getDb();
  const connections = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.isActive, true));

  let startSchoolId = 0;
  if (!reset && fs.existsSync(CURSOR_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(CURSOR_FILE, "utf8")) as { lastSchoolId?: number };
      if (typeof saved.lastSchoolId === "number") startSchoolId = saved.lastSchoolId;
    } catch {
      // ignore corrupt cursor
    }
  }
  if (reset && fs.existsSync(CURSOR_FILE)) {
    fs.unlinkSync(CURSOR_FILE);
  }

  let pagesAnalysed = 0;
  let checksAnalysed = 0;
  let neverAnalysedBefore = 0;
  let newRfpsFound = 0;
  let fromPageCrawlNonOk = 0;
  let geminiCallsUsed = 0;

  const outcomeCounts: Record<string, number> = {
    new_rfp: 0,
    other_types: 0,
    filtered_noise: 0,
    not_relevant: 0,
    needs_review: 0,
    no_content_change: 0,
    baseline: 0,
  };
  const statusBreakdown: Record<string, number> = {};
  const unreadablePages: Array<{
    schoolId: number;
    schoolName: string;
    pagecrawlRawStatus: string;
    reason: string;
    snippet: string;
  }> = [];
  const stateCounts: Record<string, number> = {};

  for (const conn of connections) {
    const apiKey = decryptSecret(conn.apiKeyEnc) || process.env.PAGECRAWL_API_KEY || "";
    const workspaceId = conn.workspaceId || process.env.PAGECRAWL_WORKSPACE_ID || "";
    const client = new PageCrawlClient({ apiKey, workspaceId });
    if (!client.isConfigured) continue;

    const schools = await db
      .select()
      .from(schema.schools)
      .where(and(eq(schema.schools.connectionId, conn.id), eq(schema.schools.isTest, false)))
      .orderBy(schema.schools.id);

    for (const school of schools) {
      if (school.id <= startSchoolId) continue;
      if (pagesAnalysed >= pageLimit) break;
      if (!school.pagecrawlPageId) continue;

      pagesAnalysed++;
      const rawStatus = (school.status || "ok").toLowerCase();

      let historyRes: { latestContents: string; latestChangedAt: string; checks: Awaited<ReturnType<PageCrawlClient["getPageHistory"]>> };
      try {
        historyRes = await client.getPageHistoryWithLatest(school.pagecrawlPageId, 30);
      } catch (err) {
        console.warn(`[analyze:all] Failed to fetch history for school #${school.id} (${school.name}):`, err instanceof Error ? err.message : err);
        await sleep(150);
        continue;
      }

      const now = new Date();
      const contentHash = computeContentHash(historyRes.latestContents);
      const snapshot = historyRes.latestContents.slice(0, 1000);
      const hashChanged = Boolean(contentHash && school.lastContentHash && contentHash !== school.lastContentHash);
      const parsedLatestChangedAt = historyRes.latestChangedAt
        ? new Date(historyRes.latestChangedAt.includes("T") ? historyRes.latestChangedAt : `${historyRes.latestChangedAt.replace(" ", "T")}Z`)
        : null;
      const validLatestChangedAt =
        parsedLatestChangedAt && !Number.isNaN(parsedLatestChangedAt.getTime()) ? parsedLatestChangedAt : null;
      const nextContentChangeAt =
        hashChanged
          ? now
          : validLatestChangedAt && (!school.lastContentChangeAt || validLatestChangedAt > school.lastContentChangeAt)
            ? validLatestChangedAt
            : school.lastContentChangeAt;

      const errCheck = historyRes.latestContents.trim()
        ? detectErrorPageInContent(historyRes.latestContents)
        : { isErrorPage: false, reason: "" };

      if (errCheck.isErrorPage) {
        unreadablePages.push({
          schoolId: school.id,
          schoolName: school.name,
          pagecrawlRawStatus: rawStatus,
          reason: errCheck.reason,
          snippet: historyRes.latestContents.replace(/\s+/g, " ").trim().slice(0, 220),
        });
      }

      const computedState = computeSchoolContentState({
        lastContentSeenAt: historyRes.latestContents.trim() ? now : school.lastContentSeenAt,
        lastContentChangeAt: nextContentChangeAt,
        latestContentText: historyRes.latestContents,
        now,
      });
      stateCounts[computedState.state] = (stateCounts[computedState.state] || 0) + 1;

      await db
        .update(schema.schools)
        .set({
          lastContentSeenAt: historyRes.latestContents.trim() ? now : school.lastContentSeenAt,
          lastContentChangeAt: nextContentChangeAt,
          lastContentHash: contentHash || school.lastContentHash,
          lastContentSnapshot: snapshot || school.lastContentSnapshot,
          contentState: computedState.state,
          contentStateReason: computedState.reason,
          updatedAt: now,
        })
        .where(eq(schema.schools.id, school.id));

      // Check history checks in the last 30 days
      for (const check of historyRes.checks) {
        if (!check.id) continue;
        const changedAt = check.changed_at
          ? new Date(check.changed_at.includes("T") ? check.changed_at : `${check.changed_at.replace(" ", "T")}Z`)
          : null;
        if (!changedAt || Number.isNaN(changedAt.getTime()) || changedAt < sinceDate) continue;

        checksAnalysed++;
        const dedupeKey = `conn:${conn.id}:pc:${school.pagecrawlPageId}:${check.id}`;

        const [existingEv] = await db
          .select({ id: schema.webhookEvents.id, processStatus: schema.webhookEvents.processStatus })
          .from(schema.webhookEvents)
          .where(like(schema.webhookEvents.dedupeKey, `%:${school.pagecrawlPageId}:${check.id}`))
          .limit(1);

        let latestLogOutcome: string | null = null;
        if (existingEv) {
          const [logRow] = await db
            .select({ outcome: schema.processingLog.outcome })
            .from(schema.processingLog)
            .where(eq(schema.processingLog.webhookEventId, existingEv.id))
            .orderBy(desc(schema.processingLog.id))
            .limit(1);
          latestLogOutcome = logRow?.outcome ?? null;
        }

        const needsAnalysis = !existingEv || latestLogOutcome === "error" || existingEv.processStatus === "pending";
        if (!needsAnalysis) continue;

        neverAnalysedBefore++;
        statusBreakdown[rawStatus] = (statusBreakdown[rawStatus] || 0) + 1;

        let md = check.markdown_difference ?? "";
        if (!md) {
          try {
            md = await client.getCheckDiffMarkdown(school.pagecrawlPageId, check.id);
          } catch {
            md = "";
          }
        }

        const parsedLines = parseMarkdownDiffLines(md);
        const hasDiff =
          parsedLines.added_lines.length > 0 ||
          parsedLines.removed_lines.length > 0 ||
          parsedLines.edited_lines.length > 0;

        if (!hasDiff && !hashChanged) {
          await upsertCheckLedgerBeforeAnalysis({
            connectionId: conn.id,
            pageId: school.pagecrawlPageId,
            checkId: check.id,
            schoolId: school.id,
            sourcePath: "analyze_all",
            contentHash,
            previousContentHash: school.lastContentHash ?? "",
            hasDiff: false,
            diffSize: md.length,
            contentsSize: historyRes.latestContents.length,
            rawPagecrawlStatus: String(check.status || rawStatus),
          });
          await finalizeCheckLedgerOutcome({
            connectionId: conn.id,
            pageId: school.pagecrawlPageId,
            checkId: check.id,
            schoolId: school.id,
            outcome: "no_content_change",
            outcomeDetail: "no_diff_and_identical_hash",
            contentHash,
            previousContentHash: school.lastContentHash ?? "",
          });
          outcomeCounts.no_content_change++;
          continue;
        }

        const syntheticPayload: Record<string, unknown> = {
          id: check.id,
          event_type: "change_detected",
          status: check.status || rawStatus,
          changed_at: changedAt.toISOString(),
          markdown_difference: md,
          human_difference: check.human_difference ?? "",
          short_summary: check.short_summary ?? "",
          contents: historyRes.latestContents,
          page: {
            id: school.pagecrawlPageId,
            name: school.name,
            url: school.pageUrl,
            link: school.pagecrawlLink,
            labels: school.labels,
          },
        };

        let evId = existingEv?.id;
        if (!evId) {
          const [inserted] = await db
            .insert(schema.webhookEvents)
            .values({
              connectionId: conn.id,
              headers: { "x-source": "analyze:all" },
              rawBody: JSON.stringify(syntheticPayload),
              parsedBody: syntheticPayload,
              dedupeKey,
              processStatus: "pending",
            })
            .onConflictDoNothing({ target: schema.webhookEvents.dedupeKey })
            .returning({ id: schema.webhookEvents.id });
          evId = inserted?.id;
        }
        if (!evId) continue;

        await recordPayloadInCheckLedger({
          connectionId: conn.id,
          parsedBody: syntheticPayload,
          sourcePath: "analyze_all",
          webhookEventId: evId,
          schoolId: school.id,
          previousContentHash: school.lastContentHash ?? "",
        });

        const useGeminiForThis = allowGemini && maxCalls !== null && geminiCallsUsed < maxCalls;
        const res = await processWebhookEvent(evId, {
          skipTimestampCheck: true,
          deterministicOnly: !useGeminiForThis,
        });
        if (useGeminiForThis && res.status === "saved") {
          geminiCallsUsed++;
        }

        if (res.status === "filtered_noise") {
          outcomeCounts.filtered_noise++;
        } else if (res.status === "baseline") {
          outcomeCounts.baseline++;
        } else if (res.createdChangeIds.length > 0) {
          const rows = await db
            .select({ changeType: schema.rfpChanges.changeType, needsReview: schema.rfpChanges.needsReview })
            .from(schema.rfpChanges)
            .where(inArray(schema.rfpChanges.id, res.createdChangeIds));
          for (const row of rows) {
            if (row.changeType === "new_rfp") {
              outcomeCounts.new_rfp++;
              newRfpsFound++;
            } else if (row.changeType === "not_relevant") {
              outcomeCounts.not_relevant++;
            } else if (row.needsReview) {
              outcomeCounts.needs_review++;
            } else {
              outcomeCounts.other_types++;
            }
          }
        } else if (res.status === "needs_review") {
          outcomeCounts.needs_review++;
        } else {
          outcomeCounts.no_content_change++;
        }
      }

      fs.writeFileSync(CURSOR_FILE, JSON.stringify({ lastSchoolId: school.id, updatedAt: new Date().toISOString() }));
      if (pagesAnalysed % 50 === 0) {
        console.log(
          `[analyze:all] Progress: ${pagesAnalysed} pages, ${checksAnalysed} checks, ${neverAnalysedBefore} never-analysed, ${newRfpsFound} new RFPs`
        );
      }
      await sleep(80);
    }
  }

  if (fs.existsSync(CURSOR_FILE) && pageLimit === Infinity) {
    fs.unlinkSync(CURSOR_FILE);
  }

  fromPageCrawlNonOk = Object.entries(statusBreakdown)
    .filter(([k]) => k !== "ok")
    .reduce((sum, [, v]) => sum + v, 0);

  console.log("=== ANALYZE:ALL COMPLETE ===");
  console.log(
    JSON.stringify(
      {
        pagesAnalysed,
        checksAnalysed,
        neverAnalysedBefore,
        newRfpsFound,
        fromPageCrawlNonOk,
        statusBreakdown,
        outcomeCounts,
        stateCounts,
        unreadableCount: unreadablePages.length,
        unreadablePages: unreadablePages.slice(0, 20),
      },
      null,
      2
    )
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("[analyze:all] Fatal:", err);
  process.exit(1);
});
