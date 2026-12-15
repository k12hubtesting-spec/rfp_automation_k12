import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Part 1 Guard: Enforce "decide by content, not by PageCrawl status".
 * Fails if any file outside the explicit raw-storage / debug-display allow-list
 * reads PageCrawl status, event_type, changed flags, last_status, or page_errors
 * to decide processing, filtering, visibility, or counts.
 */

const ALLOW_LIST = new Set<string>([
  "src/db/schema.ts", // Raw DB table/column definitions (schools.status, page_errors, direct_sources.last_status)
  "src/db/seed.ts", // Seed fixture rows
  "src/lib/pagecrawl/types.ts", // Raw PageCrawl API/webhook DTO type definitions
  "src/lib/pagecrawl/parsePayload.ts", // Normalizes raw payload; forces eventType="change_detected"
  "src/lib/pagecrawl/client.ts", // Raw PageCrawl API DTO mapping
  "src/lib/pagecrawl/checkLedger.ts", // Rejects PageCrawl status strings as outcome reasons
  "src/lib/pipeline/processWebhook.ts", // Stores raw schools.status metadata only
  "src/lib/reconciliation/reconcile.ts", // Stores raw status/event_type metadata on synthetic webhook_events
  "src/scripts/import-pages.ts", // Stores raw schools.status metadata only
  "src/scripts/import-history.ts", // Stores raw event_type metadata on synthetic webhook_events
  "src/scripts/import-changes.ts", // Stores rawPagecrawlStatus metadata only
  "src/scripts/analyze-all.ts", // Content-based analyzer; stores raw status/event_type metadata only
  "src/scripts/webhook-simulate.ts", // Local test webhook simulator
  "src/scripts/clean-test-data.ts", // Test cleanup log string mentioning page_errors cascade
  "src/scripts/seed-default-connection.ts", // Legacy page_errors connection backfill
  "src/lib/sources/ingest.ts", // Direct-source job status (direct_sources.last_status), not PageCrawl
  "src/app/admin/page.tsx", // Direct-source job status badge in Admin UI, not PageCrawl
  "src/components/admin/SourcesTab.tsx", // Direct-source job status badge extracted from Admin UI
  "src/components/admin/types.ts", // Direct-source job status DTO type extracted from Admin UI
  "src/scripts/db-manage.ts", // spawnSync child process exit status (check.status)
]);

const PIPELINE_AND_UI_NO_BRANCH_FILES = new Set<string>([
  "src/lib/pipeline/processWebhook.ts",
  "src/lib/reconciliation/reconcile.ts",
  "src/scripts/import-pages.ts",
  "src/scripts/import-history.ts",
  "src/scripts/import-changes.ts",
  "src/scripts/audit-missing.ts",
  "src/scripts/analyze-all.ts",
  "src/app/api/webhooks/pagecrawl/route.ts",
  "src/app/api/webhooks/pagecrawl/[webhook_token]/route.ts",
]);

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const FORBIDDEN_OUTSIDE_ALLOWLIST: Array<{ name: string; regex: RegExp }> = [
  { name: "pageErrors / page_errors reference", regex: /\b(pageErrors|page_errors)\b/ },
  { name: "lastStatus / last_status reference", regex: /\b(lastStatus|last_status)\b/ },
  { name: "eventType / event_type / isError read", regex: /\b(eventType|event_type|isError)\b/ },
  {
    name: "PageCrawl status string literal",
    regex: /["'](404_page_not_found|403_forbidden|ssl_error|access_denied|unreachable)["']/,
  },
  {
    name: "PageCrawl status/changed property read",
    regex: /\b(check|page|p|payload|parsed|rawPayload|latest)\s*\.\s*(status|changed)\b/,
  },
];

const FORBIDDEN_BRANCH_IN_ALLOWLIST: Array<{ name: string; regex: RegExp }> = [
  {
    name: "Branching on PageCrawl status / eventType / isError",
    regex: /\b(status|eventType|event_type|isError|rawStatus|rawPagecrawlStatus)\s*(!==|===|!=|==)\s*["']?(ok|notified|error|blocked|404|403|true|false)/,
  },
  {
    name: "Filtering on PageCrawl status list (ok/notified/error)",
    regex: /\[\s*["'](ok|notified|error|404|403|blocked)["'][^\]]*\]\s*\.\s*includes\s*\(/,
  },
  {
    name: "Branching on PageCrawl changed flag",
    regex: /\b(check|page|p|latest)\s*\.\s*changed\b/,
  },
];

describe("No-Status-Decision Guard (Part 1)", () => {
  const root = process.cwd();
  const srcDir = path.join(root, "src");
  const files = walkTsFiles(srcDir);

  it("blocks PageCrawl status/event_type/changed/page_errors reads outside the allow-list", () => {
    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(root, file).replace(/\\/g, "/");
      if (ALLOW_LIST.has(rel)) continue;

      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
        for (const rule of FORBIDDEN_OUTSIDE_ALLOWLIST) {
          if (rule.regex.test(line)) {
            violations.push(`${rel}:${idx + 1} [${rule.name}] -> ${trimmed}`);
          }
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it("blocks branching on PageCrawl status/changed even inside pipeline/reconciliation allow-listed files", () => {
    const violations: string[] = [];

    for (const rel of PIPELINE_AND_UI_NO_BRANCH_FILES) {
      const full = path.join(root, rel);
      if (!fs.existsSync(full)) continue;
      const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
        for (const rule of FORBIDDEN_BRANCH_IN_ALLOWLIST) {
          if (rule.regex.test(line)) {
            violations.push(`${rel}:${idx + 1} [${rule.name}] -> ${trimmed}`);
          }
        }
      });
    }

    expect(violations).toEqual([]);
  });
});
