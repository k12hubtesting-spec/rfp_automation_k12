import { NOISE_RULES, NoiseRule } from "@/config/noise-rules";
import { NormalizedDiff } from "@/lib/pagecrawl/types";

const LINE_PROCUREMENT_ID_RE =
  /\b(?:RFP|RFQ|RFQU|RFB|RFI|RFS|ITB|IFB|ITN|CSP|NOI|BID|CC|EUS)(?:\/[A-Z]+)?(?:\s*#?\s*|[-–])[A-Z0-9.]{1,8}(?:[-–.][A-Z0-9.]{2,10})+\b|#\d{4}-\d{2,4}(?:-\d{2,4})?\b/i;
const LINE_PROCUREMENT_TITLE_RE =
  /\b(?:request\s+for\s+(?:bids?|proposals?|qualifications?|information)|invitation\s+(?:to|for)\s+bids?|(?:rfp|rfq|rfi|itb|ifb|itn|csp)\s*[:#–-]\s*[a-z]{3,})/i;

export function lineHasProcurementSignal(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  return LINE_PROCUREMENT_ID_RE.test(t) || LINE_PROCUREMENT_TITLE_RE.test(t);
}

export interface NoiseFilterResult {
  isNoise: boolean;
  survivingLines: string[];
  droppedLines: Array<{ line: string; ruleId: string }>;
}

function isWhitespaceOrPunctuationOnly(line: string): boolean {
  const stripped = line.replace(/[\s\p{P}\p{S}]/gu, "");
  return stripped.length === 0;
}

export function matchNoiseRule(line: string, rules: NoiseRule[] = NOISE_RULES): string | null {
  const trimmed = line.trim();
  if (!trimmed || isWhitespaceOrPunctuationOnly(trimmed)) {
    return "whitespace_or_punctuation";
  }

  // Recall-first guard: never treat a line with an explicit RFP/bid number or RFP-type title as noise
  if (lineHasProcurementSignal(trimmed)) {
    return null;
  }

  for (const rule of rules) {
    const regex = new RegExp(rule.pattern, rule.flags ?? "i");
    if (regex.test(trimmed)) {
      return rule.id;
    }
  }
  return null;
}

/**
 * Evaluates all changed lines in a NormalizedDiff.
 * Drops the diff as noise ONLY if EVERY changed line matches a noise rule.
 * If at least one line survives, returns `isNoise: false` and the surviving lines.
 */
export function filterNoise(
  diff: NormalizedDiff,
  rules: NoiseRule[] = NOISE_RULES
): NoiseFilterResult {
  const candidateLines: string[] = [
    ...diff.added_lines,
    ...diff.removed_lines,
    ...diff.edited_lines.flatMap((e) => [e.old, e.new]),
  ];

  const survivingLines: string[] = [];
  const droppedLines: Array<{ line: string; ruleId: string }> = [];

  for (const line of candidateLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const matchedRule = matchNoiseRule(trimmed, rules);
    if (matchedRule) {
      droppedLines.push({ line: trimmed, ruleId: matchedRule });
    } else {
      survivingLines.push(trimmed);
    }
  }

  return {
    isNoise: survivingLines.length === 0,
    survivingLines,
    droppedLines,
  };
}

/**
 * Strips line-level noise (countdown ticks, relative timestamps, view counters,
 * planholder counts, etc.) from added_lines, removed_lines, and edited_lines BEFORE
 * classification. Preserves standalone absolute dates (`date_time_only`) in mixed
 * diffs because they are often the due date of an adjacent listing line; if the
 * entire diff is noise (including date-only), `filterResult.isNoise` is true.
 */
export function stripNoiseFromDiff(
  diff: NormalizedDiff,
  rules: NoiseRule[] = NOISE_RULES
): { cleanDiff: NormalizedDiff; filterResult: NoiseFilterResult } {
  const fullCheck = filterNoise(diff, rules);
  if (fullCheck.isNoise) {
    return {
      cleanDiff: { ...diff, added_lines: [], removed_lines: [], edited_lines: [] },
      filterResult: fullCheck,
    };
  }

  const stripRules = rules.filter((r) => r.id !== "date_time_only");
  const droppedLines: Array<{ line: string; ruleId: string }> = [];
  const added_lines: string[] = [];
  const removed_lines: string[] = [];
  const edited_lines: Array<{ old: string; new: string }> = [];

  for (const line of diff.added_lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const rule = matchNoiseRule(trimmed, stripRules);
    if (rule) {
      droppedLines.push({ line: trimmed, ruleId: rule });
    } else {
      added_lines.push(trimmed);
    }
  }

  for (const line of diff.removed_lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const rule = matchNoiseRule(trimmed, stripRules);
    if (rule) {
      droppedLines.push({ line: trimmed, ruleId: rule });
    } else {
      removed_lines.push(trimmed);
    }
  }

  for (const edit of diff.edited_lines) {
    const oldTrim = edit.old.trim();
    const newTrim = edit.new.trim();
    if (!oldTrim && !newTrim) continue;

    const oldRule = oldTrim ? matchNoiseRule(oldTrim, stripRules) : "whitespace_or_punctuation";
    const newRule = newTrim ? matchNoiseRule(newTrim, stripRules) : "whitespace_or_punctuation";

    if (oldRule && newRule) {
      if (oldTrim) droppedLines.push({ line: oldTrim, ruleId: oldRule });
      if (newTrim) droppedLines.push({ line: newTrim, ruleId: newRule });
    } else if (oldRule && !newRule) {
      if (oldTrim) droppedLines.push({ line: oldTrim, ruleId: oldRule });
      added_lines.push(newTrim);
    } else if (!oldRule && newRule) {
      if (newTrim) droppedLines.push({ line: newTrim, ruleId: newRule });
      removed_lines.push(oldTrim);
    } else if (oldTrim !== newTrim) {
      edited_lines.push({ old: oldTrim, new: newTrim });
    }
  }

  const survivingLines = [
    ...added_lines,
    ...removed_lines,
    ...edited_lines.flatMap((e) => [e.old, e.new]),
  ];

  return {
    cleanDiff: {
      ...diff,
      added_lines,
      removed_lines,
      edited_lines,
    },
    filterResult: {
      isNoise: survivingLines.length === 0,
      survivingLines,
      droppedLines,
    },
  };
}
