import "dotenv/config";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { PageCrawlClient } from "@/lib/pagecrawl/client";
import { parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";

async function main() {
  const daysArg = process.argv.find((a) => a.startsWith("--days="));
  const sinceArg = process.argv.find((a) => a.startsWith("--since="));
  const days = daysArg ? Math.max(1, Number(daysArg.slice("--days=".length)) || 7) : 7;
  const sinceDate = sinceArg
    ? new Date(sinceArg.slice("--since=".length))
    : new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const db = getDb();
  const conns = await db
    .select()
    .from(schema.pagecrawlConnections)
    .where(eq(schema.pagecrawlConnections.isActive, true));

  const reasonCounts: Record<string, number> = {};
  const missingList: Array<{
    school: string;
    checkId: string;
    timeIST: string;
    reason: string;
    addedLines: number;
    removedLines: number;
  }> = [];

  for (const conn of conns) {
    if (!conn.apiKeyEnc) continue;
    const client = new PageCrawlClient({
      apiKey: decryptSecret(conn.apiKeyEnc),
      workspaceId: conn.workspaceId,
    });

    const pages = await client.listPages();
    const recentPages = pages.filter(
      (p) => !p.last_changed_at || new Date(p.last_changed_at) >= sinceDate
    );
    console.log(
      `[audit:missing] Connection #${conn.id} (${conn.name}): ${pages.length} total pages, ${recentPages.length} changed since ${sinceDate.toISOString().slice(0, 10)}`
    );

    for (const page of recentPages) {
      const [school] = await db
        .select()
        .from(schema.schools)
        .where(
          and(
            eq(schema.schools.connectionId, conn.id),
            eq(schema.schools.pagecrawlPageId, String(page.id)),
            eq(schema.schools.isTest, false)
          )
        )
        .limit(1);
      if (!school) continue;

      const history = await client.getPageHistory(String(page.id), 10).catch(() => []);
      const recentChecks = history.filter(
        (h) => h.changed_at && new Date(h.changed_at) >= sinceDate
      );

      for (const chk of recentChecks) {
        const checkId = String(chk.id);
        const [ev] = await db
          .select({
            id: schema.webhookEvents.id,
            processStatus: schema.webhookEvents.processStatus,
          })
          .from(schema.webhookEvents)
          .where(sql`${schema.webhookEvents.dedupeKey} LIKE ${`%:${page.id}:${checkId}`}`)
          .limit(1);

        let reason = "present";
        if (!ev) {
          reason = "never_received";
        } else if (["pending", "processing", "paused_quota"].includes(ev.processStatus)) {
          reason = "queued_pending_classification";
        } else {
          const [logRow] = await db
            .select({ outcome: schema.processingLog.outcome })
            .from(schema.processingLog)
            .where(eq(schema.processingLog.webhookEventId, ev.id))
            .orderBy(desc(schema.processingLog.processedAt))
            .limit(1);

          const detectedAt = new Date(chk.changed_at);
          const minT = new Date(detectedAt.getTime() - 60_000);
          const maxT = new Date(detectedAt.getTime() + 60_000);
          const changeRows = await db
            .select({ changeType: schema.rfpChanges.changeType })
            .from(schema.rfpChanges)
            .where(
              and(
                eq(schema.rfpChanges.schoolId, school.id),
                sql`${schema.rfpChanges.detectedAt} >= ${minT} AND ${schema.rfpChanges.detectedAt} <= ${maxT}`
              )
            );

          if (changeRows.some((c) => !["not_relevant", "filtered_noise"].includes(c.changeType))) {
            reason = "present";
          } else if (changeRows.length > 0) {
            reason = `hidden (${changeRows[0].changeType})`;
          } else if (logRow && ["filtered_noise", "baseline", "no_content_change", "needs_review"].includes(logRow.outcome)) {
            reason = `hidden (${logRow.outcome})`;
          } else if (logRow) {
            reason = `unaccounted (${logRow.outcome})`;
          } else {
            reason = `unaccounted (${ev.processStatus})`;
          }
        }

        reasonCounts[reason] = (reasonCounts[reason] ?? 0) + 1;

        if (reason !== "present" && reason !== "queued_pending_classification") {
          const md =
            (await client.getCheckDiffMarkdown(String(page.id), checkId).catch(() => "")) ?? "";
          const parsed = md ? parseMarkdownDiffLines(md) : { added_lines: [], removed_lines: [] };
          missingList.push({
            school: school.name,
            checkId,
            timeIST: new Date(chk.changed_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
            reason,
            addedLines: parsed.added_lines.length,
            removedLines: parsed.removed_lines.length,
          });
          await new Promise((r) => setTimeout(r, 80));
        }
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  console.log("\n=== AUDIT SUMMARY (last " + days + " days) ===");
  console.log("Counts per reason:", reasonCounts);
  console.log(`\nMissing / Filtered checks (${missingList.length}):`);
  for (const m of missingList) {
    console.log(
      `- ${m.school} | check ${m.checkId} | ${m.timeIST} | ${m.reason} | +${m.addedLines}/-${m.removedLines} lines`
    );
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("[audit:missing] Failed:", err);
  process.exit(1);
});
