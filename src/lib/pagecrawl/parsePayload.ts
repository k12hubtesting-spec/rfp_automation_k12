import crypto from "crypto";
import { EditedLine, NormalizedDiff, ParsedWebhookEvent } from "./types";

/**
 * PageCrawl.io webhook payload parser.
 * Verified against real PageCrawl `change_detected` payloads
 * (`tests/fixtures/pagecrawl-change-detected.json`).
 */

const ERROR_PAGE_PATTERNS: RegExp[] = [
  /this page isn['’]t working/i,
  /http error\s*\d{3}/i,
  /access denied/i,
  /403 forbidden/i,
  /404 not found/i,
  /502 bad gateway/i,
  /503 service unavailable/i,
  /err_connection_|err_timed_out/i,
];

export function looksLikeErrorOrEmptyPage(contents: unknown): {
  isBaseline: boolean;
  reason?: string;
} {
  if (contents === null || contents === undefined) {
    return { isBaseline: false };
  }
  if (typeof contents !== "string" || contents.trim().length === 0) {
    return { isBaseline: true, reason: "previous_check.contents was empty" };
  }
  for (const pattern of ERROR_PAGE_PATTERNS) {
    if (pattern.test(contents)) {
      return {
        isBaseline: true,
        reason: `previous_check.contents matched error page pattern (${pattern.source})`,
      };
    }
  }
  return { isBaseline: false };
}

const BID_INSTRUCTION_PARAGRAPH_PATTERNS: RegExp[] = [
  /^\s*(?:sealed\s+bids?|bids?|proposals?)\s+(?:will\s+be\s+opened|must\s+be\s+received|may\s+be\s+(?:submitted|obtained|delivered|hand-?delivered)|received\s+after|shall\s+be)\b/i,
  /^\s*(?:bid|proposal|rfp|rfq)\s+(?:packets?|documents?|forms?|packages?)\s+(?:may|can|will|are\s+also)\b/i,
  /^\s*(?:submit\s+all\s+bids|a\s+cashier'?s\s+check|performance\s+and\s+payment\s+bonds|questions\s+regarding\s+(?:this\s+)?(?:bid|bids|rfp)|to\s+ensure\s+fairness\s+to\s+all\s+bidders|you\s+are\s+invited\s+to\s+view\b|all\s+bids?\s+must\s+be\s+received)\b/i,
  /^\s*(?:no\s+(?:faxed|emailed|late|telephone)\s+(?:bids|proposals)|the\s+(?:board|district|school\s+district)\s+reserves\s+the\s+right\s+to\s+reject)\b/i,
  /\b(?:will\s+be\s+opened\s+on|received\s+no\s+later\s+than)\s*(?:[a-z]+day,)?\s*,/i,
];

/** Returns true for submission/opening/bond/packet narrative sentences that belong to a parent bid rather than a separate RFP title. */
export function isBidInstructionOrDetailParagraph(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return false;
  return BID_INSTRUCTION_PARAGRAPH_PATTERNS.some((p) => p.test(t));
}

const CONTINUATION_LINE_PATTERNS: RegExp[] = [
  /^\(opens in new window\)$/i,
  /^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}/i,
  /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/,
  /^\d{1,2}:\d{2}\s*(?:a\.?m\.?|p\.?m\.?|est|cst|mst|pst|ist|utc)/i,
  /^(?:pdf|docx?|xlsx?|zip)$/i,
  /^\d+(?:\.\d+)?\s*(?:KB|MB|GB)$/i,
  /^(?:Release\s+Date|Due\s+Date|Due|Bid\s+Due(?:\s+Date)?|Proposal\s+Due\s+Date|Closing\s+Date|Opening\s+Date|Bid\s+Opening\s+Date|Submi(?:ttal|ssion)\s+Date|Broadcast|(?:Mandatory|Optional)\s+Pre-Bid(?:\s+Site\s+Visit)?|Pre-Bid\s+(?:Meeting|RFI|Conference)(?:\s*\([^)]*\))?(?:\s+Submission)?|Job\s+Walk|Status|ID|#?Planholders|Formal\s+Bid\s*#|Informal\s+Bid\s*#|Bid\s+Title(?:\/Description)?|Project\s+Title|Awarded\s+Vendor(?:\(?s\)?)?|Awarded\s+To|Link\s+to\s+RFP(?:\s+and\s+Additional\s+Information)?)\b/i,
  /^(?:Formal|Informal)\s+Bid\s*#\s*[A-Z0-9-]+$/i,
  /^(?:Active|OPEN|CLOSED|Awarded|Under\s+Evaluation|Bid\s+Documents|Notice\s+to\s+Bidders|Project\s+Manual|Plans\s+and\s+[Dd]rawings|Site\s+Visit\s+Attendance|Bid\s+Tabulation(?:\s*\.\.\.\s*Bid\s+Tabulation)?|DISTRICT\s+WIDE\s+BOILER\s+REPLACEMENT\s+AD\s+FOR\s+BID)$/i,
  /^(?:Friendship\s+(?:Public\s+Charter\s+School|is\s+soliciting)|The\s+District\s+is\s+seeking)/i,
  /^[A-Za-z0-9\s.'-]+,\s*[A-Z]{2}(?:\s+\d{5})?$/,
  /^.+,\s*[A-Za-z\s.'-]+,\s*[A-Z]{2}(?:\s+\d{5})?$/,
  /^\d+\s+[A-Za-z0-9\s.'-]+,\s*[A-Za-z\s]+,\s*[A-Z]{2}\s+\d{5}$/,
];

/**
 * Groups scattered added lines belonging to one listing row
 * (e.g. title/number line + "(opens in new window)" + date + time) into single listing blocks.
 */
export function groupDiffLinesIntoBlocks(lines: string[]): string[] {
  const blocks: string[] = [];
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const isContinuation =
      CONTINUATION_LINE_PATTERNS.some((p) => p.test(line)) ||
      isBidInstructionOrDetailParagraph(line);
    if (isContinuation && blocks.length > 0) {
      if (!/^\(opens in new window\)$/i.test(line)) {
        blocks[blocks.length - 1] = `${blocks[blocks.length - 1]} | ${line}`;
      }
    } else {
      blocks.push(line);
    }
  }
  return blocks;
}

function stripDiffMarkers(line: string): string {
  return line.replace(/\*([^*]+)\*/g, "$1").replace(/~([^~]+)~/g, "$1").replace(/\s+/g, " ").trim();
}

export function computeLineDiff(
  prevContents: string,
  currContents: string
): { added_lines: string[]; removed_lines: string[]; edited_lines: EditedLine[] } {
  const prevSet = new Set(
    prevContents
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  );
  const currSet = new Set(
    currContents
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  );
  return {
    added_lines: [...currSet].filter((l) => !prevSet.has(l)),
    removed_lines: [...prevSet].filter((l) => !currSet.has(l)),
    edited_lines: [],
  };
}

export function parseMarkdownDiffLines(markdown: string): {
  added_lines: string[];
  removed_lines: string[];
  edited_lines: EditedLine[];
} {
  const added_lines: string[] = [];
  const removed_lines: string[] = [];
  const edited_lines: EditedLine[] = [];

  if (!markdown || !markdown.trim()) {
    return { added_lines, removed_lines, edited_lines };
  }

  const lines = markdown.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Ignore unified diff headers and PageCrawl element section headings like "# Element"
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("@@") ||
      /^#{1,6}\s+/.test(line)
    ) {
      continue;
    }

    // Inline strikethrough + bold/arrow edit pattern: ~~old~~ -> new or ~~old~~ **new**
    const inlineEditMatch = line.match(/^~~(.+?)~~\s*(?:->|→|\*\*)\s*(.+?)(?:\*\*)?$/);
    if (inlineEditMatch) {
      edited_lines.push({
        old: inlineEditMatch[1].trim(),
        new: inlineEditMatch[2].trim(),
      });
      continue;
    }

    // Full-line PageCrawl markdown_difference format: ~removed~ and *added*
    if (line.startsWith("~") && line.endsWith("~") && !line.startsWith("~~") && line.length > 2) {
      const inner = line.slice(1, -1).trim();
      if (inner) removed_lines.push(inner);
      continue;
    }
    if (line.startsWith("*") && line.endsWith("*") && !line.startsWith("**") && line.length > 2) {
      const inner = line.slice(1, -1).trim();
      if (inner) added_lines.push(inner);
      continue;
    }

    // Inline PageCrawl word-level diff markers inside a line: e.g. "#Planholders: 1 ~3~ *4*"
    const hasInlineAdded = /\*[^*]+\*/.test(line);
    const hasInlineRemoved = /~[^~]+~/.test(line);
    if (hasInlineAdded && hasInlineRemoved) {
      const oldLine = line.replace(/\*[^*]+\*/g, "").replace(/~([^~]+)~/g, "$1").replace(/\s+/g, " ").trim();
      const newLine = line.replace(/~[^~]+~/g, "").replace(/\*([^*]+)\*/g, "$1").replace(/\s+/g, " ").trim();
      if (oldLine !== newLine) {
        edited_lines.push({ old: oldLine, new: newLine });
      }
      continue;
    }
    if (hasInlineAdded) {
      const clean = stripDiffMarkers(line);
      if (clean) added_lines.push(clean);
      continue;
    }
    if (hasInlineRemoved) {
      const clean = stripDiffMarkers(line);
      if (clean) removed_lines.push(clean);
      continue;
    }

    // Unified / explicit +/- diff prefixes
    if (line.startsWith("+ ") || (line.startsWith("+") && !line.startsWith("++"))) {
      added_lines.push(line.slice(1).trim());
    } else if (line.startsWith("- ") || (line.startsWith("-") && !line.startsWith("--"))) {
      removed_lines.push(line.slice(1).trim());
    } else if (line.startsWith("++") && line.endsWith("++") && line.length > 4) {
      added_lines.push(line.slice(2, -2).trim());
    } else if (line.startsWith("--") && line.endsWith("--") && line.length > 4) {
      removed_lines.push(line.slice(2, -2).trim());
    } else if (line.startsWith("~~") && line.endsWith("~~") && line.length > 4) {
      removed_lines.push(line.slice(2, -2).trim());
    }
    // IMPORTANT: Unmarked context lines in PageCrawl diff.markdown are unchanged — NEVER add them to added_lines!
  }

  return { added_lines, removed_lines, edited_lines };
}

function asString(val: unknown, fallback = ""): string {
  return typeof val === "string" ? val : val != null ? String(val) : fallback;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object" && "name" in item) {
        return String((item as { name: unknown }).name);
      }
      return "";
    })
    .filter(Boolean);
}

export function parsePageCrawlWebhookPayload(payload: Record<string, unknown>): ParsedWebhookEvent {
  const pageObj = (payload.page && typeof payload.page === "object" ? payload.page : {}) as Record<
    string,
    unknown
  >;

  const status = asString(payload.status, "ok").toLowerCase();
  // Part 3 Rule: NEVER decide by PageCrawl's status or event_type labels; decide by content only.
  const isError = false;

  const pageId = asString(pageObj.id || payload.page_id, "unknown_page");
  const schoolName = asString(pageObj.name || payload.title, "Unknown School");
  const pageUrl = asString(pageObj.url || payload.url, "");
  const pagecrawlLink = asString(
    pageObj.link || payload.link,
    pageId !== "unknown_page" ? `https://pagecrawl.io/monitor/${pageId}` : ""
  );
  const detectedAt = asString(payload.changed_at || payload.detected_at, new Date().toISOString());
  const checkId = asString(payload.id || payload.check_id, "");

  const labels = [
    ...asStringArray(pageObj.tags),
    ...asStringArray(pageObj.labels),
    ...asStringArray(payload.labels),
  ];

  const markdownDiff = asString(payload.markdown_difference, "");
  const humanDiff = asString(payload.human_difference, "");
  const shortSummary = asString(payload.short_summary, "");

  const elementSummaries = Array.isArray(payload.page_elements)
    ? payload.page_elements
        .map((el) =>
          el && typeof el === "object" && typeof (el as Record<string, unknown>).short_summary === "string"
            ? ((el as Record<string, unknown>).short_summary as string)
            : ""
        )
        .filter(Boolean)
    : [];

  let added_lines = asStringArray(payload.added_lines);
  let removed_lines = asStringArray(payload.removed_lines);
  let edited_lines: EditedLine[] = Array.isArray(payload.edited_lines)
    ? (payload.edited_lines as EditedLine[]).filter(
        (e) => e && typeof e.old === "string" && typeof e.new === "string"
      )
    : [];

  const previousCheck =
    payload.previous_check && typeof payload.previous_check === "object"
      ? (payload.previous_check as Record<string, unknown>)
      : null;

  if (added_lines.length === 0 && removed_lines.length === 0 && edited_lines.length === 0) {
    if (markdownDiff) {
      const parsed = parseMarkdownDiffLines(markdownDiff);
      added_lines = parsed.added_lines;
      removed_lines = parsed.removed_lines;
      edited_lines = parsed.edited_lines;
    } else if (humanDiff) {
      const parsed = parseMarkdownDiffLines(humanDiff);
      added_lines = parsed.added_lines;
      removed_lines = parsed.removed_lines;
      edited_lines = parsed.edited_lines;
    } else if (typeof payload.contents === "string" && previousCheck && typeof previousCheck.contents === "string") {
      const computed = computeLineDiff(previousCheck.contents as string, payload.contents as string);
      added_lines = computed.added_lines;
      removed_lines = computed.removed_lines;
      edited_lines = computed.edited_lines;
    }
  }

  const baselineCheck = previousCheck
    ? looksLikeErrorOrEmptyPage(previousCheck.contents)
    : { isBaseline: false };

  const needsApiDiffFetch =
    !isError &&
    !baselineCheck.isBaseline &&
    added_lines.length === 0 &&
    removed_lines.length === 0 &&
    edited_lines.length === 0;

  const aiSummary = asString(payload.ai_summary, "");
  const aiPriorityScore =
    typeof payload.ai_priority_score === "number" ? payload.ai_priority_score : null;

  const diff: NormalizedDiff = {
    page_id: pageId,
    school_name: schoolName,
    page_url: pageUrl,
    pagecrawl_link: pagecrawlLink,
    detected_at: detectedAt,
    added_lines,
    removed_lines,
    edited_lines,
    labels: [...new Set(labels)],
    context: [shortSummary, ...elementSummaries, humanDiff].filter(Boolean).join("\n") || undefined,
    full_contents: typeof payload.contents === "string" ? payload.contents : undefined,
    previous_contents:
      previousCheck && typeof previousCheck.contents === "string"
        ? (previousCheck.contents as string)
        : undefined,
  };

  return {
    eventType: "change_detected",
    checkId,
    status,
    errorMessage: "",
    aiSummary,
    aiPriorityScore,
    needsApiDiffFetch,
    isBaselineFromErrorOrEmpty: baselineCheck.isBaseline,
    baselineReason: baselineCheck.reason,
    diff,
  };
}

export function computeWebhookDedupeKey(rawBody: string, parsed: Record<string, unknown> | null): string {
  if (parsed) {
    const pageObj = (parsed.page && typeof parsed.page === "object" ? parsed.page : {}) as Record<
      string,
      unknown
    >;
    const pageId = asString(pageObj.id || parsed.page_id, "");
    const checkId = asString(parsed.id || parsed.check_id, "");
    if (pageId && checkId) {
      return `pc:${pageId}:${checkId}`;
    }
  }
  const hash = crypto.createHash("sha256").update(rawBody, "utf8").digest("hex");
  return `hash:${hash}`;
}
