import crypto from "crypto";
import fs from "fs";
import path from "path";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { CHANGE_TYPES, ChangeType, CLASSIFIER_CONFIG } from "@/config/classifier";
import { getDb, schema } from "@/db";
import { eq } from "drizzle-orm";
import { warnOnce } from "@/lib/env";
import {
  groupDiffLinesIntoBlocks,
  isBidInstructionOrDetailParagraph,
} from "@/lib/pagecrawl/parsePayload";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { normalizeRfpNumber, normalizeTitle } from "@/lib/dedupe/normalize";
import { getTodayIstDateString, parseDueDateToIso } from "@/lib/dateUtils";
import {
  acquireGeminiSlot,
  GeminiCallerType,
  GeminiDailyBudgetError,
  GeminiRateWindowError,
  parseGemini429,
  recordGemini429,
} from "./geminiLimiter";

export const rfpDetailsSchema = z
  .object({
    scope: z.string().default(""),
    agency: z.string().default(""),
    contact: z.string().default(""),
    submission_method: z.string().default(""),
    estimated_value: z.string().default(""),
    documents: z.array(z.string()).default([]),
  })
  .default({});

export const classifiedItemSchema = z.object({
  is_rfp_change: z.boolean(),
  change_type: z.enum(CHANGE_TYPES),
  rfp_title: z.string().default(""),
  rfp_id: z.string().default(""),
  due_date: z.string().default(""),
  old_value: z.string().default(""),
  new_value: z.string().default(""),
  summary: z.string().default(""),
  confidence: z.number().min(0).max(1),
  rfp_details: rfpDetailsSchema,
});

export const classifierResponseSchema = z.array(classifiedItemSchema);

export type ClassifiedItem = z.infer<typeof classifiedItemSchema>;

export interface ClassifyResult {
  items: ClassifiedItem[];
  model?: string;
  fallbackReason?: string;
  cached?: boolean;
  deterministicSkip?: boolean;
  safetyNetTriggered?: boolean;
}

export const DEFAULT_GEMINI_FALLBACK_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-3.5-flash",
  "gemini-flash-lite-latest",
] as const;

export function getActiveClassifierModel(): string {
  const provider =
    process.env.CLASSIFIER_PROVIDER === "anthropic" ? "anthropic" : CLASSIFIER_CONFIG.defaultProvider;
  if (process.env.CLASSIFIER_MODEL) return process.env.CLASSIFIER_MODEL;
  return provider === "anthropic"
    ? CLASSIFIER_CONFIG.defaultAnthropicModel
    : CLASSIFIER_CONFIG.defaultModel;
}

export function getGeminiModelChain(primaryModel?: string): string[] {
  const primary = (primaryModel || getActiveClassifierModel()).trim();
  const envFallbacks = (process.env.GEMINI_FALLBACK_MODELS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const candidates = [
    primary,
    ...(envFallbacks.length > 0 ? envFallbacks : DEFAULT_GEMINI_FALLBACK_MODELS),
  ];
  return Array.from(new Set(candidates.filter(Boolean)));
}

export function getGeminiKeyFingerprint(): string {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!key) return "none";
  return crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 12);
}

export function getQuotaBucketKey(model?: string): string {
  return `${model || getActiveClassifierModel()}:${getGeminiKeyFingerprint()}`;
}

export interface ModelQuotaEntry {
  pausedUntil: string | null;
  pauseReason: string;
  callsToday: number;
  callsDate: string;
}

/**
 * Checks every model in the fallback chain against persisted `workerControl.modelQuotas`,
 * clearing expired pauses and computing whether at least one unpaused model remains.
 */
export function reconcileModelChainQuotas(
  rawQuotas: Record<string, ModelQuotaEntry> | null | undefined,
  primaryModel: string,
  isAdminPaused: boolean,
  now = new Date()
): {
  quotas: Record<string, ModelQuotaEntry>;
  dirty: boolean;
  anyUnpaused: boolean;
  earliestResumeAt: Date | null;
} {
  const modelChain = getGeminiModelChain(primaryModel);
  const quotas: Record<string, ModelQuotaEntry> = { ...(rawQuotas ?? {}) };
  let dirty = false;
  let anyUnpaused = false;
  let earliestResumeAt: Date | null = null;

  for (const m of modelChain) {
    const bKey = getQuotaBucketKey(m);
    const mq = quotas[bKey];
    const mPausedUntil = mq?.pausedUntil ? new Date(mq.pausedUntil) : null;
    if (mPausedUntil && mPausedUntil <= now && !isAdminPaused) {
      quotas[bKey] = { ...mq, pausedUntil: null, pauseReason: "" };
      dirty = true;
      anyUnpaused = true;
    } else if (!mPausedUntil || mPausedUntil <= now) {
      anyUnpaused = true;
    } else if (!earliestResumeAt || mPausedUntil < earliestResumeAt) {
      earliestResumeAt = mPausedUntil;
    }
  }

  return { quotas, dirty, anyUnpaused, earliestResumeAt };
}

export const GEMINI_CIRCUIT_BREAKER = {
  consecutive503s: 0,
  openUntilMs: 0,
  threshold: 5,
  cooldownMs: 3 * 60_000,
};

export function resetCircuitBreaker(): void {
  GEMINI_CIRCUIT_BREAKER.consecutive503s = 0;
  GEMINI_CIRCUIT_BREAKER.openUntilMs = 0;
}

export function recordGemini503(nowMs = Date.now()): { tripped: boolean; openUntilMs: number } {
  GEMINI_CIRCUIT_BREAKER.consecutive503s += 1;
  if (GEMINI_CIRCUIT_BREAKER.consecutive503s >= GEMINI_CIRCUIT_BREAKER.threshold) {
    GEMINI_CIRCUIT_BREAKER.openUntilMs = nowMs + GEMINI_CIRCUIT_BREAKER.cooldownMs;
    return { tripped: true, openUntilMs: GEMINI_CIRCUIT_BREAKER.openUntilMs };
  }
  return { tripped: false, openUntilMs: GEMINI_CIRCUIT_BREAKER.openUntilMs };
}

export function recordGeminiSuccess(): void {
  GEMINI_CIRCUIT_BREAKER.consecutive503s = 0;
  GEMINI_CIRCUIT_BREAKER.openUntilMs = 0;
}

export class ClassifierDailyQuotaError extends Error {
  constructor(
    message: string,
    public readonly retryAt: Date
  ) {
    super(message);
    this.name = "ClassifierDailyQuotaError";
  }
}

export function isDailyQuotaResponse(bodyText: string, delaySec: number): boolean {
  return parseGemini429(bodyText, String(delaySec)).kind === "per_day";
}

export function extractStructuredListingIfCertain(
  diff: NormalizedDiff
): ClassifiedItem[] | null {
  const cleanedDiff = stripUnchangedReorderedBlocks(diff);
  if (cleanedDiff.edited_lines.length > 0) return null;
  const blocks = groupDiffLinesIntoBlocks(cleanedDiff.added_lines);
  if (blocks.length === 0 || blocks.length > 5) return null;

  const removedBlocks = groupDiffLinesIntoBlocks(cleanedDiff.removed_lines);
  const SOLICITATION_TITLE_RE =
    /\b(?:CMAR|Construction\s+Manager\s+at[-\s]?Risk|Request\s+for\s+(?:Proposals?|Qualifications?|Bids?|Information)|Invitation\s+(?:to|for)\s+Bids?|RFP|RFQ|ITB|IFB|ITN|CSP)\b/i;

  const items: ClassifiedItem[] = [];
  for (const block of blocks) {
    const numMatch = block.match(RFP_NUMBER_SIGNAL_REGEX);
    const dateMatch = block.match(DATE_SIGNAL_REGEX);
    const solMatch = block.match(SOLICITATION_TITLE_RE);
    if (!dateMatch || (!numMatch && !solMatch)) continue;
    if (NON_RFP_CONTENT_RE.test(block) || isBidInstructionOrDetailParagraph(block)) continue;

    // Do not promote to new_rfp if the same listing (by ID or title) also appears in removed_lines
    const blockNormId = normalizeRfpNumber(numMatch ? numMatch[0] : "");
    const blockNormTitle = normalizeTitle(block);
    const matchedRemoved = removedBlocks.some((rb) => {
      if (blockNormId && normalizeRfpNumber(rb).includes(blockNormId)) return true;
      const rNormTitle = normalizeTitle(rb);
      return blockNormTitle.length >= 12 && rNormTitle.length >= 12 && (rNormTitle.includes(blockNormTitle.slice(0, 20)) || blockNormTitle.includes(rNormTitle.slice(0, 20)));
    });
    if (matchedRemoved) continue;

    const rfpId = numMatch ? numMatch[0].trim() : "";
    const dueDate = dateMatch[0].trim();
    if (rfpId && (rfpId.includes(dueDate) || dueDate.includes(rfpId))) return null;
    const title = extractTitleFromDiffBlock(block, rfpId);

    if (title.length < 6 || isJunkTitle(title)) return null;

    items.push({
      is_rfp_change: true,
      change_type: "new_rfp",
      rfp_title: title,
      rfp_id: rfpId,
      due_date: dueDate,
      old_value: "",
      new_value: block.slice(0, 500),
      summary: rfpId
        ? `New RFP "${title}" (${rfpId}) due ${dueDate}.`
        : `New RFP "${title}" due ${dueDate}.`,
      confidence: 0.92,
      rfp_details: {
        scope: "",
        agency: diff.school_name,
        contact: "",
        submission_method: "",
        estimated_value: "",
        documents: [],
      },
    });
  }
  return items.length > 0 ? items : null;
}

const RFP_SIGNAL_REGEX =
  /\b(rfp|rfq|rfqu|rfb|rfi|rfs|itb|ifb|itn|csp|noi|eus|rfpq|cmar|construction\s+manager\s+at[-\s]?risk|bid|bids|proposal|proposals|solicitation|addendum|addenda|procurement|tender|quotation|qualifications?|bid\s+opportunity|request\s+for|invitation\s+to|invitation\s+for\s+bid|notice\s+of\s+intent|e-rate|form\s*470|sigma\s*vss|due\s*date|closing\s*date|opening\s*date|pre-bid|awarded)\b/i;
export const RFP_NUMBER_SIGNAL_REGEX =
  /\b((?:RFP|RFQ|RFQU|RFB|RFI|RFS|ITB|IFB|ITN|CSP|NOI|BID|CC|EUS)(?:\/[A-Z]+)?(?:\s*#?:?\s*|[-–])[A-Z0-9.]{1,8}(?:[-–.][A-Z0-9.]{2,10})+)\b|\b(20\d{2}-(?:ITN|ITB|IFB|RFB|RFQ|RFQU|RFI|RFS|RFP|CSP|NOI)[A-Z0-9-]*|vss\s*id[:\s]*\d+|\d{9,12})\b|#\d{4}-\d{2,4}(?:-\d{2,4})?\b/i;

const SINGLE_SEGMENT_UPPERCASE_RFP_CODE_RE =
  /\b((?:RFP|RFQ|RFQU|RFB|RFI|RFS|ITB|IFB|ITN|CSP|NOI|BID|EUS)[-#](?:[A-Z]{2,}[A-Z0-9-]*|\d{2,}[A-Z0-9-]*))\b/;

export function extractListingIdFromBlock(text: string): string {
  const m1 = text.match(RFP_NUMBER_SIGNAL_REGEX);
  if (m1?.[0]) return m1[0].trim();
  const m2 = text.match(SINGLE_SEGMENT_UPPERCASE_RFP_CODE_RE);
  if (m2?.[1]) return m2[1].trim();
  return "";
}
const DESCRIPTIVE_RFP_TITLE_RE =
  /^\s*(?:request\s+for\s+(?:bids?|proposals?|qualifications?|information)|invitation\s+(?:to|for)\s+bids?|construction\s+manager\s+at[-\s]?risk|cmar|rfp|rfq|rfi|itb|ifb|itn|csp|bid|proposal|solicitation)\b[:\s–-]+[A-Za-z0-9&/().,'’-]+(?:\s+[A-Za-z0-9&/().,'’-]+){2,}/i;
export const NON_RFP_CONTENT_RE =
  /\b(annual\s+report|annual\s+financial\s+report|statement\s+of\s+affairs|budget\s+report|expenditure\s+report|elementary\s+report\s+cards?|developer\s+fee|pre-k\s+enrollment|accepting\s+enrollment|strategic\s+plan|school\s+board\s+meeting|superintendents?\s+appreciation|condolences|food\s+drive|audioeye|basketball|soccer|softball|baseball|volleyball|wrestling|track\s+and\s+field|caps\/gowns|class\s+rings|letter\s+jackets|mckinney[-\s]?vento|homelessness\s+information|child\s+hunger\s+hero|recognized\s+with|academics\s*&\s*instruction|student\s+support\s+services|govdeals|seller\s+\d+\s*-)\b/i;
export const DATE_SIGNAL_REGEX =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b|\b(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])[/-](?:\d{2}|\d{4})\b|\b\d{4}-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])\b/i;

const BOILERPLATE_RFP_PHRASES: RegExp[] = [
  /\bno\s+(?:active|current|open)\s+(?:rfps?|bids?|solicitations?)\b/i,
  /\bview\s+all\s+(?:rfps?|bids?|solicitations?)\b/i,
  /\b(?:upload|email|submit|respond\s+to)\s+(?:your\s+|district\s+)?(?:rfp'?s?|proposal)\b/i,
  /\battention\s+all\s+bidders\b/i,
  /\ball\s+bid\s+addenda\s+will\s+be\s+posted\b/i,
  /\babout\s+.{0,40}\bbids\s+and\s+rfp/i,
  /\bno\s+results\b/i,
  /\bwelcome\s+to\s+.{0,40}\bbid/i,
];

const CONSTRUCTION_TRADE_OR_BID_PKG_RE =
  /\b(?:0?\d{1,2}(?!\s*[-–—]\s*(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?|grades?|steps?|foots?|feet|inch(?:es)?|acres?|pounds?|miles?|percent)\b)[A-Z]?\s*[-–—:]\s*[A-Z][A-Za-z0-9 &/,().]{3,}|\d{2}\s+\d{2}\s+\d{2}\s+[A-Za-z]{3,}|core\s*(?:&|and)\s*shell|bid\s*package(?:\s*#?\s*\d+)?|pre[-\s]?qualification|scope\s+of\s+work|general\s+(?:contracting|trades)|construction\s+management|trade\s+(?:package|bid|division)|csi\s+division)\b/i;
const PROCUREMENT_PAGE_LISTING_RE =
  /\b(?:renovation|replacement|construction|roofing|hvac|masonry|flatwork|plumbing|electrical|flooring|paving|demolition|abatement|surfacing|turf|security|intercom|access\s+control|transportation|services|equipment|supplies|audit|consulting|furnishings|landscaping)\b/i;

const BID_FILE_LINK_RE = /\b[\w/-]+\.(?:pdf|docx?|xlsx?|zip)\b/i;

export function hasRfpSignals(text: string, options?: { isProcurementPage?: boolean }): boolean {
  let cleaned = text;
  for (const bp of BOILERPLATE_RFP_PHRASES) {
    cleaned = cleaned.replace(bp, " ");
  }

  // Strong signal: an explicit bid/RFP/solicitation number or code (e.g. "RFP-HDES", "RFP-HDMS-Exterior")
  if (RFP_NUMBER_SIGNAL_REGEX.test(cleaned) || SINGLE_SEGMENT_UPPERCASE_RFP_CODE_RE.test(cleaned)) {
    return true;
  }

  // Reject clear non-RFP news, student programme, department nav, or auction listings when no RFP number exists
  if (NON_RFP_CONTENT_RE.test(cleaned)) {
    // Only allow if an explicit solicitation/construction-trade block also exists
    const hasExplicitSolicitation =
      CONSTRUCTION_TRADE_OR_BID_PKG_RE.test(cleaned) ||
      DESCRIPTIVE_RFP_TITLE_RE.test(cleaned) ||
      (RFP_SIGNAL_REGEX.test(cleaned) && DATE_SIGNAL_REGEX.test(cleaned));
    if (!hasExplicitSolicitation) return false;
  }

  // Construction bid-package / CSI trade division lines (e.g. "03B - FLATWORK", "Core & Shell")
  if (CONSTRUCTION_TRADE_OR_BID_PKG_RE.test(cleaned) && !NON_RFP_CONTENT_RE.test(cleaned)) {
    return true;
  }

  // Listing-block signal: a solicitation keyword AND an absolute date, OR a title-like solicitation line (>= 3 descriptive words)
  const lines = cleaned.split(/\r?\n|\s*\|\s*/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    if (DESCRIPTIVE_RFP_TITLE_RE.test(lines[i]) && !NON_RFP_CONTENT_RE.test(lines[i])) {
      return true;
    }
    const windowText = lines.slice(i, i + 5).join(" ");
    if (RFP_SIGNAL_REGEX.test(windowText) && DATE_SIGNAL_REGEX.test(windowText)) {
      return true;
    }
    // On a confirmed procurement/bids page, require procurement structure in the line or its block:
    // bid/RFP word, due date + project noun, trade code, or bid file link
    if (
      options?.isProcurementPage &&
      !isJunkTitle(lines[i]) &&
      !NON_RFP_CONTENT_RE.test(windowText) &&
      (BID_FILE_LINK_RE.test(lines[i]) ||
        (PROCUREMENT_PAGE_LISTING_RE.test(lines[i]) &&
          (DATE_SIGNAL_REGEX.test(windowText) || RFP_SIGNAL_REGEX.test(windowText))))
    ) {
      return true;
    }
  }

  return false;
}

export function isNonRfpOnlyText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (RFP_NUMBER_SIGNAL_REGEX.test(trimmed)) return false;
  return NON_RFP_CONTENT_RE.test(trimmed) && !hasRfpSignals(trimmed);
}

/** Remove identical blocks that appear in both added_lines and removed_lines (reorders/unchanged headers). */
export function stripUnchangedReorderedBlocks(diff: NormalizedDiff): NormalizedDiff {
  if (diff.added_lines.length === 0 || diff.removed_lines.length === 0) {
    return diff;
  }
  const addedBlocks = groupDiffLinesIntoBlocks(diff.added_lines);
  const removedBlocks = groupDiffLinesIntoBlocks(diff.removed_lines);
  const normBlock = (b: string) => b.replace(/\s+/g, " ").trim().toLowerCase();

  const removedCounts = new Map<string, number>();
  for (const rb of removedBlocks) {
    const k = normBlock(rb);
    removedCounts.set(k, (removedCounts.get(k) ?? 0) + 1);
  }

  const matchedKeys = new Map<string, number>();
  const keptAdded: string[] = [];
  for (const ab of addedBlocks) {
    const k = normBlock(ab);
    const hasExplicitId = RFP_NUMBER_SIGNAL_REGEX.test(ab) || /\bID:\s*[A-Z0-9-]{4,}/i.test(ab);
    const avail = !hasExplicitId ? (removedCounts.get(k) ?? 0) - (matchedKeys.get(k) ?? 0) : 0;
    if (avail > 0) {
      matchedKeys.set(k, (matchedKeys.get(k) ?? 0) + 1);
    } else {
      keptAdded.push(...ab.split(/\n+/).map((l) => l.trim()).filter(Boolean));
    }
  }

  const consumedRemoved = new Map<string, number>();
  const keptRemoved: string[] = [];
  for (const rb of removedBlocks) {
    const k = normBlock(rb);
    const toDrop = (matchedKeys.get(k) ?? 0) - (consumedRemoved.get(k) ?? 0);
    if (toDrop > 0) {
      consumedRemoved.set(k, (consumedRemoved.get(k) ?? 0) + 1);
    } else {
      keptRemoved.push(...rb.split(/\n+/).map((l) => l.trim()).filter(Boolean));
    }
  }

  return {
    ...diff,
    added_lines: keptAdded,
    removed_lines: keptRemoved,
  };
}

const YEAR_RANGE_RE = /^(?:FY\s*)?20\d{2}\s*[-–/]\s*(?:20)?\d{2}$/i;

const JUNK_TITLE_RE =
  /^(?:opening\s+(?:at\s+)?(?:est|edt|cst|cdt|pst|pdt|mst|mdt)\.?|opening|closing|due|posted|awarded|active|closed|under\s+evaluation|rejected|no\s+post\s+to\s+display\.?|home|about|contact|search|menu|bids?|rfps?|current\s+bids|open\s+bids|closed\s+bids|solicitations|purchasing|procurement|archive|links?|documents?|skip\s+to\s+main\s+content|skip\s+navigation|select\s+a\s+school|language|opens\s+in\s+new\s+window|\(opens\s+in\s+new\s+window\)|elementary\s+report\s+cards?|town\s+bid\/rfp\s+postings|curriculum\s+and\s+instruction|amendment\s+(?:one|two|three|four|five|\d+))$/i;

const FIELD_LABEL_ONLY_TITLE_RE =
  /^(?:proposal\s+due\s+date|bid\s+due\s+date|bid\s+opening\s+date|opening\s+date|closing\s+date|release\s+date|pre[-\s]?bid\s+(?:meeting|conference)(?:\s*\([^)]*\))?|awarded\s+vendor(?:\(?s\)?)?|link\s+to\s+rfp(?:\s+and\s+additional\s+information)?|bid\/?rfp\s*#|bid\s+title\/?description)\b/i;

export function isJunkTitle(title: string): boolean {
  const t = title.replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (JUNK_TITLE_RE.test(t)) return true;
  if (FIELD_LABEL_ONLY_TITLE_RE.test(t)) return true;
  if (/[:@]\s*$/.test(t) && t.split(/\s+/).length <= 8) return true;
  if (YEAR_RANGE_RE.test(t)) return true;
  if (/^(?:updated|last\s+updated|posted|modified)\b/i.test(t)) return true;
  if (/^\+?\d{7,}[,#*0-9\s()-]*(?:\s+US\b.*)?$/i.test(t)) return true;
  if (/^\d+\.\s*proposals\s+will\s+only\s+be\s+accepted\b/i.test(t)) return true;
  if (/audioeye/i.test(t)) return true;
  if (DATE_SIGNAL_REGEX.test(t) && t.replace(DATE_SIGNAL_REGEX, "").replace(/[\s:,\-–—atESTCDTPDM]+/gi, "").length < 4) {
    return true;
  }
  const words = t.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w));
  return words.length < 2;
}

function isGroundedInText(needle: string, haystack: string): boolean {
  const n = needle.replace(/\s+/g, " ").trim().toLowerCase();
  const h = haystack.replace(/\s+/g, " ").trim().toLowerCase();
  if (!n || !h) return false;
  if (h.includes(n)) return true;
  const nTokens = n.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  if (nTokens.length === 0) return false;
  const hTokens = new Set(h.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3));
  const hits = nTokens.filter((w) => hTokens.has(w)).length;
  return hits / nTokens.length >= 0.5;
}

function extractTitleFromDiffBlock(block: string, rfpId: string): string {
  if (isBidInstructionOrDetailParagraph(block)) return "";
  // Prefer an explicit "Bid Title/Description: ..." field if present inside a multi-line table block
  const titleSegmentMatch = block.match(
    /(?:Bid\s+Title(?:\/Description)?|Project\s+Title|Solicitation\s+Title)\s*:\s*([^|\n]+)/i
  );
  if (titleSegmentMatch?.[1]) {
    const segTitle = titleSegmentMatch[1].replace(/\s+/g, " ").trim().slice(0, 180);
    if (segTitle && !isJunkTitle(segTitle)) return segTitle;
  }
  let text = block
    .replace(/\t+/g, " ")
    .replace(DATE_SIGNAL_REGEX, " ")
    .replace(/\b(?:@|at)?\s*\d{1,2}:\d{2}\s*(?:am|pm)?\s*(?:est|edt|cst|cdt|pst|pdt|mst|mdt)?\.?/gi, " ")
    .replace(/(?:^|\s)@\s*(?=$|\|)/g, " ")
    .replace(/\b(?:Active|Awarded|Closed|Under\s+Evaluation|OPEN|CLOSED)\b/gi, " ")
    .replace(/^\s*Opening\b[\s:–-]*/i, " ");
  if (rfpId) {
    const escaped = rfpId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(escaped, "ig"), " ");
  }
  text = text.replace(/\s+/g, " ").replace(/\|$/, "").trim().slice(0, 180);
  if (!isJunkTitle(text) && !/^(?:Addend(?:um|a)\s*\d+)$/i.test(text)) return text;
  // If stripping the ID left a short fragment like "Addenda 1" on a grounded diff line (e.g. "CN-5016 Addenda 1"),
  // prefer the actual diff text when it has >= 2 tokens and is not bare status/date junk.
  const whole = block.split("|")[0]?.replace(/\s+/g, " ").trim().slice(0, 180) ?? "";
  if (whole && !isJunkTitle(whole) && !/^(?:Opening|Due|Release\s+Date)\b/i.test(whole)) {
    return whole;
  }
  return "";
}

/**
 * Ensures model-returned rfp_title and rfp_id are grounded in the check's changed lines.
 * Discards ungrounded/junk titles, rebuilds from the matching diff block, and flags needs_review
 * (confidence <= 0.45) if no valid descriptive title can be grounded.
 */
export function groundClassifierItem(item: ClassifiedItem, diff: NormalizedDiff): ClassifiedItem {
  if (!item.is_rfp_change || item.change_type === "not_relevant") {
    return item;
  }

  const allChangedLines = [
    ...diff.added_lines,
    ...diff.removed_lines,
    ...diff.edited_lines.flatMap((e) => [e.old, e.new]),
  ];
  const allChangedText = allChangedLines.join("\n");

  let groundedId = item.rfp_id.trim();
  if (groundedId) {
    const normId = normalizeRfpNumber(groundedId);
    const normAll = normalizeRfpNumber(allChangedText);
    if (YEAR_RANGE_RE.test(groundedId) || normId.length < 3 || !normAll.includes(normId)) {
      groundedId = "";
    }
  }

  let groundedTitle = item.rfp_title.trim();
  const titleValid = !isJunkTitle(groundedTitle) && isGroundedInText(groundedTitle, allChangedText);

  if (!titleValid) {
    // Rebuild from matching diff block
    const blocks = [
      ...groupDiffLinesIntoBlocks(diff.added_lines),
      ...groupDiffLinesIntoBlocks(diff.removed_lines),
      ...diff.edited_lines.map((e) => `${e.new}`),
    ];
    const matchingBlock =
      (groundedId
        ? blocks.find((b) => normalizeRfpNumber(b).includes(normalizeRfpNumber(groundedId)))
        : undefined) ??
      blocks.find((b) => hasRfpSignals(b)) ??
      blocks[0] ??
      "";
    const rebuilt = matchingBlock ? extractTitleFromDiffBlock(matchingBlock, groundedId) : "";
    if (rebuilt) {
      groundedTitle = rebuilt;
    } else {
      return {
        ...item,
        rfp_title: "",
        rfp_id: groundedId,
        confidence: Math.min(item.confidence, 0.45),
      };
    }
  }

  return {
    ...item,
    rfp_title: groundedTitle,
    rfp_id: groundedId,
  };
}

/**
 * Part 4 quality gate:
 * A `new_rfp` requires either a descriptive grounded title OR a real bid number + due date,
 * and must not be clearly non-RFP page text or have a due date older than 2 years.
 */
export function validateNewRfpQuality(
  item: ClassifiedItem,
  diff: NormalizedDiff,
  todayIst?: string
): { item: ClassifiedItem; forceNeedsReview: boolean; reason?: string } {
  if (!item.is_rfp_change || item.change_type === "not_relevant") {
    return { item, forceNeedsReview: false };
  }

  const allChangedText = [
    ...diff.added_lines,
    ...diff.removed_lines,
    ...diff.edited_lines.flatMap((e) => [e.old, e.new]),
  ].join("\n");

  const combinedText = `${item.rfp_title}\n${allChangedText}`.trim();
  const hasRealId =
    Boolean(item.rfp_id.trim()) &&
    !YEAR_RANGE_RE.test(item.rfp_id.trim()) &&
    RFP_NUMBER_SIGNAL_REGEX.test(item.rfp_id.trim());

  // Clearly non-RFP page text (budget/financial reports, strategic plans, AudioEye, nav, dial-in)
  const isPhoneOnly =
    /^\+?\d{7,}[,#*0-9\s()-]*(?:\s+US\b.*)?$/i.test(
      allChangedText.replace(/\s+/g, " ").trim().split(/\n/)[0]?.slice(0, 80) ?? ""
    ) && !hasRfpSignals(allChangedText.replace(/\d{7,}/g, ""));
  if (isPhoneOnly) {
    return {
      item: {
        ...item,
        is_rfp_change: false,
        change_type: "not_relevant",
        rfp_id: "",
        rfp_title: "",
        confidence: Math.min(item.confidence, 0.4),
      },
      forceNeedsReview: false,
      reason: "non_rfp_page_text",
    };
  }
  if (!hasRealId && isNonRfpOnlyText(combinedText)) {
    return {
      item: {
        ...item,
        is_rfp_change: false,
        change_type: "not_relevant",
        confidence: Math.min(item.confidence, 0.4),
      },
      forceNeedsReview: false,
      reason: "non_rfp_page_text",
    };
  }

  // Due dates older than 2 years cannot be clean new_rfp rows
  const todayStr = todayIst ?? getTodayIstDateString();
  const [ty, tm, td] = todayStr.split("-").map(Number);
  const cutoffIso = `${ty - 2}-${String(tm).padStart(2, "0")}-${String(td).padStart(2, "0")}`;
  const dueIso = parseDueDateToIso(item.due_date || "");
  if (dueIso && dueIso < cutoffIso && item.change_type === "new_rfp") {
    return {
      item: {
        ...item,
        change_type: "other",
        confidence: Math.min(item.confidence, 0.45),
        summary: `${item.summary} (Due date ${item.due_date} is older than 2 years; flagged for review)`.trim(),
      },
      forceNeedsReview: true,
      reason: "due_older_than_2_years",
    };
  }

  if (item.change_type === "new_rfp") {
    const hasDiffLines = allChangedText.trim().length > 0;
    const isInstructionProse = isBidInstructionOrDetailParagraph(item.rfp_title);
    const hasDescriptiveTitle =
      !isJunkTitle(item.rfp_title) &&
      !isInstructionProse &&
      (!hasDiffLines || isGroundedInText(item.rfp_title, allChangedText));
    const hasIdAndDate = hasRealId && Boolean(item.due_date.trim());

    if ((!hasDescriptiveTitle && !hasIdAndDate) || (isInstructionProse && !hasRealId)) {
      return {
        item: {
          ...item,
          confidence: Math.min(item.confidence, 0.45),
          summary: `${item.summary} (Missing descriptive grounded title or bid number + date)`.trim(),
        },
        forceNeedsReview: true,
        reason: "missing_grounded_title_or_id_date",
      };
    }
  }

  return { item, forceNeedsReview: false };
}

/**
 * Item 2 rule: A non-new_rfp row may enter the default view (needs_review = true)
 * ONLY if the data suggests it could really be a NEW RFP (listing only in added lines,
 * or low-confidence added listing with bid number/due date not in previous contents/removed lines).
 * Removed-only listings or listings present in both previous/removed and added lines
 * must NOT enter the default view (needs_review = false; visible under "Show other changes").
 */
export function shouldNonNewRowNeedReview(params: {
  changeType: string;
  addedLines: string[];
  removedLines: string[];
  editedLines: Array<{ old: string; new: string }>;
  previousContents?: string;
  rfpId?: string;
  rfpTitle?: string;
  dueDate?: string;
  confidence: number;
  threshold: number;
  hasFallbackReason?: boolean;
}): { needsReview: boolean; reason: string; inAdded: boolean; inRemoved: boolean; inPrevContents: boolean } {
  const addedText = params.addedLines.join(" ").toLowerCase();
  const removedText = params.removedLines.join(" ").toLowerCase();
  const prevText = (params.previousContents ?? "").toLowerCase();
  const idCheck = (params.rfpId ?? "").trim().toLowerCase();
  const titleCheck = (params.rfpTitle ?? "").trim().toLowerCase();

  const matchesText = (haystack: string) => {
    if (!haystack) return false;
    if (idCheck.length >= 4 && haystack.includes(idCheck)) return true;
    if (titleCheck.length >= 12 && haystack.includes(titleCheck.slice(0, 24))) return true;
    return false;
  };

  const inAdded =
    params.addedLines.length > 0 &&
    (matchesText(addedText) || (!idCheck && titleCheck.length < 12));
  const inRemoved =
    params.removedLines.length > 0 &&
    (matchesText(removedText) || (params.addedLines.length === 0 && params.editedLines.length === 0));
  const inPrevContents = matchesText(prevText);

  if (params.changeType === "new_rfp") {
    const nr = Boolean(params.hasFallbackReason) || params.confidence < params.threshold;
    return {
      needsReview: nr,
      reason: nr ? "New RFP flagged for review" : "",
      inAdded,
      inRemoved,
      inPrevContents,
    };
  }

  // Removed-only or present in removed/previous contents -> NOT a possible new RFP
  if (params.addedLines.length === 0 && params.removedLines.length > 0) {
    return {
      needsReview: false,
      reason: "Listing only in removed lines",
      inAdded: false,
      inRemoved: true,
      inPrevContents,
    };
  }
  if (inRemoved || inPrevContents) {
    return {
      needsReview: false,
      reason: "Listing present in previous/removed content",
      inAdded,
      inRemoved,
      inPrevContents,
    };
  }

  const isAddedOnly =
    params.addedLines.length > 0 && params.removedLines.length === 0 && params.editedLines.length === 0;
  if (
    isAddedOnly &&
    params.changeType !== "addendum" &&
    params.changeType !== "closed_or_awarded"
  ) {
    return {
      needsReview: true,
      reason: "Possible new RFP: listing found only in new lines, type uncertain",
      inAdded: true,
      inRemoved: false,
      inPrevContents: false,
    };
  }

  if (inAdded && (Boolean(params.hasFallbackReason) || params.confidence < params.threshold)) {
    const addedHasIdOrDate =
      RFP_NUMBER_SIGNAL_REGEX.test(params.addedLines.join(" ")) ||
      DATE_SIGNAL_REGEX.test(params.addedLines.join(" ")) ||
      Boolean((params.rfpId ?? "").trim() || (params.dueDate ?? "").trim());
    if (addedHasIdOrDate) {
      return {
        needsReview: true,
        reason: "Possible new RFP: added listing with bid number/due date needs verification",
        inAdded: true,
        inRemoved: false,
        inPrevContents: false,
      };
    }
  }

  return {
    needsReview: false,
    reason: "Non-new change (visible under Show other changes)",
    inAdded,
    inRemoved,
    inPrevContents,
  };
}

/**
 * Item 2 (Needs Review Display Title):
 * Derives a readable title for a needs_review row with an empty title in order:
 * 1) first descriptive added line (non-date-only, non-boilerplate, >= 2 words),
 * 2) first listing block heading,
 * 3) first 80 characters of changed lines.
 */
export function deriveReviewDisplayTitle(
  rawDiff: {
    added_lines?: unknown;
    removed_lines?: unknown;
    edited_lines?: unknown;
  } | null | undefined,
  summaryFallback = ""
): string {
  const rd = rawDiff ?? {};
  const added = Array.isArray(rd.added_lines) ? rd.added_lines.map((l) => String(l ?? "").trim()).filter(Boolean) : [];
  const removed = Array.isArray(rd.removed_lines) ? rd.removed_lines.map((l) => String(l ?? "").trim()).filter(Boolean) : [];
  const edited = Array.isArray(rd.edited_lines)
    ? (rd.edited_lines as Array<{ old?: string; new?: string }>)
        .map((e) => String(e?.new ?? e?.old ?? "").trim())
        .filter(Boolean)
    : [];

  for (const line of added) {
    if (!isJunkTitle(line) && !/^(?:due|closing|opening|posted|status|release\s+date)\b/i.test(line)) {
      return line.replace(/\s+/g, " ").slice(0, 140);
    }
  }

  if (added.length > 0) {
    const blocks = groupDiffLinesIntoBlocks(added);
    for (const b of blocks) {
      const firstLine = b.split(/\n+/)[0]?.trim() ?? "";
      if (firstLine && firstLine.length >= 4 && !isJunkTitle(firstLine)) {
        return firstLine.replace(/\s+/g, " ").slice(0, 140);
      }
    }
  }

  const allChanged = [...added, ...edited, ...removed].join(" | ").replace(/\s+/g, " ").trim();
  if (allChanged) return allChanged.slice(0, 80);

  return summaryFallback.replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * Enriches a status-only or addendum-only item whose rfp_title/rfp_id are empty
 * using the surrounding lines from PageCrawl's diff context or page_elements contents.
 */
export function enrichStatusOnlyItemFromContext(
  item: ClassifiedItem,
  diff: NormalizedDiff,
  contextText: string
): ClassifiedItem {
  if ((item.rfp_title.trim() && item.rfp_id.trim()) || !contextText.trim()) {
    return item;
  }
  const lines = contextText
    .replace(/[~*]/g, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const anchor = (
    diff.added_lines[0] ||
    diff.edited_lines[0]?.new ||
    diff.removed_lines[0] ||
    item.new_value ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  const anchorIdx = anchor
    ? lines.findIndex((l) => l.includes(anchor) || (anchor.length >= 10 && l.includes(anchor.slice(0, 20))))
    : -1;
  if (anchorIdx === -1) {
    return item.rfp_title.trim()
      ? item
      : {
          ...item,
          confidence: Math.min(item.confidence, 0.45),
          summary: item.summary || `Status change: ${anchor}`.slice(0, 220),
        };
  }

  const windowStart = Math.max(0, anchorIdx - 28);
  const windowEnd = Math.min(lines.length, anchorIdx + 6);
  const nearby = lines.slice(windowStart, windowEnd);

  let foundId = item.rfp_id.trim();
  if (!foundId) {
    // Search backward from anchorIdx first (the listing's own header/ID), then forward
    const searchOrder = [
      ...Array.from({ length: anchorIdx - windowStart }, (_, k) => anchorIdx - 1 - k),
      ...Array.from({ length: windowEnd - anchorIdx - 1 }, (_, k) => anchorIdx + 1 + k),
    ];
    for (const idx of searchOrder) {
      const l = lines[idx];
      if (!l) continue;
      const m = l.match(/\b(20\d{2}-\d{2}-\d+|\d{4}-\d{2,}-\d+)\b/) || l.match(RFP_NUMBER_SIGNAL_REGEX);
      if (m) {
        foundId = (m[1] ?? m[2] ?? m[0]).replace(/^ID:\s*/i, "").trim();
        break;
      }
    }
  }

  let foundTitle = item.rfp_title.trim();
  const schoolNorm = diff.school_name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!foundTitle && foundId) {
    // Prefer a table/header line in nearby that contains foundId plus a descriptive title
    for (let j = anchorIdx - 1; j >= windowStart; j--) {
      const cand = lines[j];
      if (!cand || !cand.includes(foundId)) continue;
      const cleaned = cand
        .replace(foundId, "")
        .replace(/\t+/g, " ")
        .replace(DATE_SIGNAL_REGEX, "")
        .replace(/\b(?:at\s+)?\d{1,2}:\d{2}\s*(?:AM|PM)\b/gi, "")
        .trim();
      if (!isJunkTitle(cleaned)) {
        foundTitle = cleaned.slice(0, 180);
        break;
      }
    }
  }
  if (!foundTitle) {
    // Search backward from anchorIdx for the nearest descriptive title line
    for (let j = anchorIdx - 1; j >= windowStart; j--) {
      const cand = lines[j];
      if (!cand || cand === anchor) continue;
      if (/^(?:RFP Document|Addenda?|Bid Results|Due:|Broadcast:|#?Planholders:|ID:|Active|OPEN|CLOSED|Awarded|Under Evaluation|Project\s+Stage\b)/i.test(cand)) {
        continue;
      }
      if (/^(?:PROPOSALS DUE|RFIs Due|District to Respond|Attention:|Closing Date|FORMAL BID Number|Description|Anticipated Review)/i.test(cand)) {
        continue;
      }
      if (/\b(?:board\s+meeting|governing\s+board|director\s+of\s+purchasing|purchasing\s+specialist)\b/i.test(cand)) continue;
      if (DATE_SIGNAL_REGEX.test(cand) && (!foundId || !cand.includes(foundId))) continue;
      const candNorm = cand.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (schoolNorm && (candNorm === schoolNorm || (candNorm.includes(schoolNorm) && candNorm.length <= schoolNorm.length + 16))) {
        continue;
      }
      if (/\b(?:Street|Ave|Blvd|Rd|CA\s+\d{5}|@)\b/i.test(cand) && !hasRfpSignals(cand)) continue;
      if (foundId && cand.includes(foundId)) {
        const cleaned = cand
          .replace(foundId, "")
          .replace(/\t+/g, " ")
          .replace(DATE_SIGNAL_REGEX, "")
          .replace(/\b\d{1,2}:\d{2}\s*(?:AM|PM)\b/gi, "")
          .trim();
        if (!isJunkTitle(cleaned)) {
          foundTitle = cleaned.slice(0, 180);
        }
        if (foundTitle) break;
        continue;
      }
      if (cand.split(/\s+/).length >= 2 && cand.length <= 160 && !isJunkTitle(cand)) {
        foundTitle = cand.slice(0, 180);
        break;
      }
    }
  }

  return {
    ...item,
    rfp_title: foundTitle,
    rfp_id: foundId,
    confidence: foundTitle || foundId ? item.confidence : Math.min(item.confidence, 0.45),
  };
}

/**
 * Ensures multi-listing diffs produce one item per real procurement listing block
 * in added_lines / removed_lines, even when the LLM returned only a single item.
 */
export function expandMultiListingBlocks(
  diff: NormalizedDiff,
  items: ClassifiedItem[],
  options?: { isProcurementPage?: boolean }
): ClassifiedItem[] {
  const cleaned = stripUnchangedReorderedBlocks(diff);
  const addedBlocks = groupDiffLinesIntoBlocks(cleaned.added_lines);
  const removedBlocks = groupDiffLinesIntoBlocks(cleaned.removed_lines);
  const result = [...items];

  const isCovered = (block: string): boolean => {
    const blkExtractedId = extractListingIdFromBlock(block);
    const normBlkId = normalizeRfpNumber(blkExtractedId || block);
    return result.some((it) => {
      const itId = it.rfp_id.trim();
      const nid = normalizeRfpNumber(itId);
      if (nid.length >= 3 && blkExtractedId) {
        const normExactBlkId = normalizeRfpNumber(blkExtractedId);
        if (normExactBlkId === nid || (normExactBlkId.length >= 4 && nid.length >= 4 && (normExactBlkId.includes(nid) || nid.includes(normExactBlkId)))) {
          return true;
        }
        return false;
      }
      if (nid.length >= 3 && normBlkId.includes(nid)) {
        return true;
      }
      if (
        it.rfp_title.trim().length >= 5 &&
        isGroundedInText(it.rfp_title, block) &&
        isGroundedInText(block.split("|")[0] ?? block, it.rfp_title)
      ) {
        return true;
      }
      return false;
    });
  };

  const addUncovered = (blocks: string[], side: "added" | "removed") => {
    for (const blk of blocks) {
      if (!hasRfpSignals(blk, { isProcurementPage: options?.isProcurementPage }) || isNonRfpOnlyText(blk)) continue;
      if (isCovered(blk)) continue;
      const head = blk.split("|")[0]?.replace(/\s+/g, " ").trim() ?? "";
      if (!head || isJunkTitle(head) || isBidInstructionOrDetailParagraph(head) || isBidInstructionOrDetailParagraph(blk)) continue;
      if (
        /^(?:Site\s+Visit\s+Attendance|Pre-Bid\s+RFI|Bid\s+Tabulation|Notice\s+to\s+Bidders|Project\s+Manual|Plans\s+and\s+[Dd]rawings|Bond\s*&\s*Construction\s+Office)/i.test(
          head
        ) ||
        /\b(?:Ave|Blvd|St|Rd|Suite|Ste)\b.*,?\s*[A-Z]{2}\s+\d{5}/i.test(head)
      ) {
        continue;
      }
      const rfpId = extractListingIdFromBlock(blk);
      const dueMatch = blk.match(DATE_SIGNAL_REGEX);
      const dueDate = dueMatch ? dueMatch[0].trim() : "";
      const dueIso = parseDueDateToIso(dueDate) ?? "";
      if (!rfpId && dueIso) {
        const sameDueExists = result.some(
          (it) =>
            it.is_rfp_change &&
            ((side === "removed" && it.change_type === "removed") ||
              (side === "added" && it.change_type !== "removed" && it.change_type !== "not_relevant")) &&
            !it.rfp_id.trim() &&
            (parseDueDateToIso(it.due_date) ?? "") === dueIso
        );
        if (sameDueExists && head.split(/\s+/).length > 14) continue;
      }
      const title = extractTitleFromDiffBlock(head, rfpId) || head.slice(0, 180);
      if (!title || isJunkTitle(title)) continue;
      const changeType: ChangeType =
        side === "removed"
          ? "removed"
          : hasGenuineAddendumSignal(blk)
            ? hasClosureOrAwardMarker(blk)
              ? "closed_or_awarded"
              : "addendum"
            : "new_rfp";
      result.push({
        is_rfp_change: true,
        change_type: changeType,
        rfp_title: title,
        rfp_id: rfpId,
        due_date: dueDate,
        old_value: side === "removed" ? head.slice(0, 300) : "",
        new_value: side === "added" ? head.slice(0, 300) : "",
        summary: `${changeType === "removed" ? "Removed" : "Added"} listing: ${title}`,
        confidence: 0.85,
        rfp_details: {
          scope: "",
          agency: diff.school_name,
          contact: "",
          submission_method: "",
          estimated_value: "",
          documents: [],
        },
      });
    }
  };

  addUncovered(addedBlocks, "added");
  addUncovered(removedBlocks, "removed");
  return coalesceClassifiedItems(result);
}

function mergeClassifiedPair(primary: ClassifiedItem, secondary: ClassifiedItem): ClassifiedItem {
  const docs = Array.from(
    new Set([...(primary.rfp_details?.documents ?? []), ...(secondary.rfp_details?.documents ?? [])])
  );
  return {
    ...primary,
    rfp_title: primary.rfp_title.trim() || secondary.rfp_title.trim(),
    rfp_id: primary.rfp_id.trim() || secondary.rfp_id.trim(),
    due_date: primary.due_date.trim() || secondary.due_date.trim(),
    old_value: primary.old_value || secondary.old_value,
    new_value: primary.new_value || secondary.new_value,
    summary: primary.summary || secondary.summary,
    confidence: Math.max(primary.confidence, secondary.confidence),
    rfp_details: {
      scope: primary.rfp_details?.scope || secondary.rfp_details?.scope || "",
      agency: primary.rfp_details?.agency || secondary.rfp_details?.agency || "",
      contact: primary.rfp_details?.contact || secondary.rfp_details?.contact || "",
      submission_method:
        primary.rfp_details?.submission_method || secondary.rfp_details?.submission_method || "",
      estimated_value:
        primary.rfp_details?.estimated_value || secondary.rfp_details?.estimated_value || "",
      documents: docs,
    },
  };
}

/**
 * Coalesces duplicate / narrative-split RFP items emitted for the same diff
 * (e.g. separate "Bids will be opened...", "Sealed bids may be submitted...", and "Bid packets..." paragraphs).
 */
export function coalesceClassifiedItems(items: ClassifiedItem[]): ClassifiedItem[] {
  if (items.length <= 1) return items;

  const active = items.filter((it) => it.is_rfp_change && it.change_type !== "not_relevant");
  if (active.length <= 1) return items;

  const inactive = items.filter((it) => !it.is_rfp_change || it.change_type === "not_relevant");
  const realTitles = active.filter((it) => !isBidInstructionOrDetailParagraph(it.rfp_title));
  const instructionItems = active.filter((it) => isBidInstructionOrDetailParagraph(it.rfp_title));

  // If every active item came from narrative instruction paragraphs of a single bid, collapse to 1 item.
  if (realTitles.length === 0) {
    let collapsed = active[0]!;
    for (let i = 1; i < active.length; i++) {
      collapsed = mergeClassifiedPair(collapsed, active[i]!);
    }
    return [collapsed, ...inactive];
  }

  const deduped: ClassifiedItem[] = [];
  for (const item of realTitles) {
    const normId = normalizeRfpNumber(item.rfp_id);
    const normTitle = normalizeTitle(item.rfp_title);
    const dupIdx = deduped.findIndex((d) => {
      if (d.change_type !== item.change_type) return false;
      const dId = normalizeRfpNumber(d.rfp_id);
      if (normId.length >= 3 && dId.length >= 3) {
        return normId === dId || normId.includes(dId) || dId.includes(normId);
      }
      if (!normId && !dId && normTitle.length >= 12) {
        const dTitle = normalizeTitle(d.rfp_title);
        if (
          dTitle === normTitle ||
          dTitle.includes(normTitle.slice(0, 24)) ||
          normTitle.includes(dTitle.slice(0, 24))
        ) {
          return true;
        }
      }
      return false;
    });

    if (dupIdx >= 0) {
      deduped[dupIdx] = mergeClassifiedPair(deduped[dupIdx]!, item);
    } else {
      deduped.push(item);
    }
  }

  for (const instr of instructionItems) {
    deduped[0] = mergeClassifiedPair(deduped[0]!, instr);
  }

  return [...deduped, ...inactive];
}

const BOILERPLATE_LINE_PATTERNS: RegExp[] = [
  /this website is audioeye enabled/i,
  /audioeye toolbar/i,
  /explore your accessibility options/i,
  /^skip\s+to\s+(main\s+)?content$/i,
  /^(accept|manage)\s+cookies?/i,
  /^(©|copyright|\(c\))\s*\d{4}/i,
  /^(privacy policy|terms of use|accessibility statement)$/i,
];

export function stripBoilerplate(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !BOILERPLATE_LINE_PATTERNS.some((p) => p.test(l)))
    .join("\n");
}

export function extractSurroundingContext(
  fullContents: string | undefined,
  survivingLines: string[]
): string {
  if (!fullContents || survivingLines.length === 0) return "";
  const allLines = fullContents.split(/\r?\n/).map((l) => l.trim());
  const snippets: string[] = [];

  for (const target of survivingLines.slice(0, 5)) {
    const idx = allLines.findIndex((l) => l && (l === target || l.includes(target)));
    if (idx === -1) continue;

    // Look backward up to 12 lines for the nearest section heading (short title-like line)
    let heading = "";
    for (let j = idx - 1; j >= Math.max(0, idx - 12); j--) {
      const candidate = allLines[j];
      if (!candidate) continue;
      if (
        /^(current|open|active|closed|awarded|recent|upcoming|past)?\s*(rfps?|bids?|solicitations?|proposals?|itbs?|rfqs?|procurement|legal notices)/i.test(
          candidate
        )
      ) {
        heading = candidate;
        break;
      }
    }

    const start = Math.max(0, idx - 3);
    const end = Math.min(allLines.length, idx + 4);
    const windowLines = allLines.slice(start, end).filter(Boolean);
    snippets.push(
      [heading ? `Nearest Section Heading: ${heading}` : "", ...windowLines]
        .filter(Boolean)
        .join("\n")
    );
  }

  return snippets.join("\n---\n");
}

export class ClassifierRateLimitError extends Error {
  retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds = 60) {
    super(message);
    this.name = "ClassifierRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface ClassifierClient {
  createMessage(params: {
    model: string;
    max_tokens: number;
    temperature: number;
    system: string;
    messages: Array<{ role: "user"; content: string }>;
  }): Promise<string>;
}

const STATUS_WORD_RE =
  /\b(open|closed|awarded|under\s+evaluation|evaluation|pending|active|expired|cancelled|canceled)\b/i;

function extractBlockIdentity(block: string): { normId: string; normTitle: string } {
  const numMatch = block.match(RFP_NUMBER_SIGNAL_REGEX)?.[0] ?? "";
  return {
    normId: normalizeRfpNumber(numMatch),
    normTitle: normalizeTitle(block),
  };
}

function blockMatchesItem(
  block: string,
  blockId: { normId: string; normTitle: string },
  itemNormId: string,
  itemNormTitle: string
): boolean {
  if (itemNormId.length >= 3 && blockId.normId.length >= 3) {
    return blockId.normId.includes(itemNormId) || itemNormId.includes(blockId.normId);
  }
  if (itemNormId.length >= 3) {
    return normalizeRfpNumber(block).includes(itemNormId);
  }
  if (itemNormTitle.length >= 6 && blockId.normTitle.length >= 6) {
    return (
      blockId.normTitle.includes(itemNormTitle.slice(0, 20)) ||
      itemNormTitle.includes(blockId.normTitle.slice(0, 20))
    );
  }
  return false;
}

/**
 * Determines the authoritative RFP change_type from the diff structure itself.
 * The LLM extracts title, number, date, summary, and judges procurement relevance,
 * but never overrides direction (added vs removed) or edit-vs-new derived from the diff.
 */
export function determineStructuralChangeType(
  diff: NormalizedDiff,
  item: Pick<
    ClassifiedItem,
    "is_rfp_change" | "change_type" | "rfp_title" | "rfp_id" | "due_date" | "old_value" | "new_value"
  >
): ChangeType {
  if (item.change_type === "not_relevant" || !item.is_rfp_change) {
    return "not_relevant";
  }

  const effectiveDiff = stripUnchangedReorderedBlocks(diff);
  const itemText = `${item.rfp_title} ${item.rfp_id} ${item.old_value} ${item.new_value}`.trim();
  const diffAllText = [
    ...effectiveDiff.added_lines,
    ...effectiveDiff.removed_lines,
    ...effectiveDiff.edited_lines.flatMap((e) => [e.old, e.new]),
  ].join(" ");
  if (isNonRfpOnlyText(itemText || diffAllText) || (diffAllText && isNonRfpOnlyText(diffAllText) && !item.rfp_id)) {
    return "not_relevant";
  }

  const addedBlocks = groupDiffLinesIntoBlocks(effectiveDiff.added_lines);
  const removedBlocks = groupDiffLinesIntoBlocks(effectiveDiff.removed_lines);
  const itemNormId = normalizeRfpNumber(item.rfp_id || "");
  const itemNormTitle = normalizeTitle(item.rfp_title || "");

  // Check if item specifically matches an edited_lines entry (when mixed with added/removed blocks)
  const matchingEdits = diff.edited_lines.filter(
    (e) =>
      blockMatchesItem(e.new, extractBlockIdentity(e.new), itemNormId, itemNormTitle) ||
      blockMatchesItem(e.old, extractBlockIdentity(e.old), itemNormId, itemNormTitle)
  );
  const addedMatches = addedBlocks.filter((b) =>
    blockMatchesItem(b, extractBlockIdentity(b), itemNormId, itemNormTitle)
  );
  const removedMatches = removedBlocks.filter((b) =>
    blockMatchesItem(b, extractBlockIdentity(b), itemNormId, itemNormTitle)
  );

  // Case 1: Pure edited_lines diff OR item specifically matched edited_lines (and not added/removed)
  if (
    (addedBlocks.length === 0 && removedBlocks.length === 0 && diff.edited_lines.length > 0) ||
    (matchingEdits.length > 0 && addedMatches.length === 0 && removedMatches.length === 0)
  ) {
    const editsToInspect = matchingEdits.length > 0 ? matchingEdits : diff.edited_lines;
    const addedEditText = editsToInspect.map((e) => e.new).join(" ");
    const hasStatusEdit = editsToInspect.some((e) => {
      const oldS = e.old.match(STATUS_WORD_RE)?.[0]?.toLowerCase() ?? "";
      const newS = e.new.match(STATUS_WORD_RE)?.[0]?.toLowerCase() ?? "";
      return Boolean((oldS || newS) && oldS !== newS);
    });
    if (hasStatusEdit) {
      const newStatuses = editsToInspect
        .map((e) => e.new.match(STATUS_WORD_RE)?.[0]?.toLowerCase() ?? "")
        .join(" ");
      if (/\b(closed|awarded|cancelled|canceled)\b/.test(newStatuses) && item.change_type === "closed_or_awarded") {
        return "closed_or_awarded";
      }
      return "status_changed";
    }

    if (hasClosureOrAwardMarker(addedEditText)) {
      return "closed_or_awarded";
    }

    const hasAbsDateEdit = editsToInspect.some((e) => {
      const oldD = e.old.match(DATE_SIGNAL_REGEX)?.[0]?.toLowerCase();
      const newD = e.new.match(DATE_SIGNAL_REGEX)?.[0]?.toLowerCase();
      return Boolean(oldD && newD && oldD !== newD);
    });
    if (hasAbsDateEdit) {
      return "due_date_changed";
    }

    if (hasGenuineAddendumSignal(addedEditText) && !editsToInspect.every((e) => hasGenuineAddendumSignal(e.old))) {
      return "addendum";
    }
    return "title_or_id_changed";
  }

  // Case 2: Match item identity against added vs removed listing blocks
  // Fallback to whole-diff side presence when item has no specific title/id match and only one side exists
  const inAdded =
    addedMatches.length > 0 ||
    (removedMatches.length === 0 && addedBlocks.length > 0 && removedBlocks.length === 0);
  const inRemoved =
    removedMatches.length > 0 ||
    (addedMatches.length === 0 && removedBlocks.length > 0 && addedBlocks.length === 0);

  if (inAdded && inRemoved) {
    const addedText = (addedMatches.length ? addedMatches : addedBlocks).join(" ");
    const removedText = (removedMatches.length ? removedMatches : removedBlocks).join(" ");

    if (hasClosureOrAwardMarker(addedText)) {
      return "closed_or_awarded";
    }

    const oldD = removedText.match(DATE_SIGNAL_REGEX)?.[0]?.toLowerCase();
    const newD = addedText.match(DATE_SIGNAL_REGEX)?.[0]?.toLowerCase();
    const oldS = removedText.match(STATUS_WORD_RE)?.[0]?.toLowerCase() ?? "";
    const newS = addedText.match(STATUS_WORD_RE)?.[0]?.toLowerCase() ?? "";

    if (oldS !== newS && (oldS || newS)) {
      if (/\b(closed|awarded|cancelled|canceled)\b/.test(newS)) {
        return "closed_or_awarded";
      }
      return "status_changed";
    }
    if (oldD && newD && oldD !== newD) {
      return "due_date_changed";
    }
    if (hasGenuineAddendumSignal(addedText) && !hasGenuineAddendumSignal(removedText)) {
      return "addendum";
    }
    return "title_or_id_changed";
  }

  if (inAdded && !inRemoved) {
    const distinctAddedIds = new Set(
      addedBlocks.map((b) => extractBlockIdentity(b).normId).filter((id) => id.length >= 3)
    );
    const addedText =
      distinctAddedIds.size <= 1
        ? addedBlocks.join(" ")
        : (addedMatches.length ? addedMatches : addedBlocks).join(" ");
    const effectiveAddedText = stripEmptyAwardOrClosureLabels(addedText);
    if (hasGenuineAddendumSignal(effectiveAddedText)) {
      return hasClosureOrAwardMarker(effectiveAddedText) ? "closed_or_awarded" : "addendum";
    }
    if (/\b(awarded|contract\s+award|rejected\s+all\s+bids|bid\s+results|closed\s+bid|no\s+bids(?:\s+received)?|notice\s+of\s+intent\s+to\s+award|intent\s+to\s+award|cancelled|canceled)\b/i.test(effectiveAddedText)) {
      return "closed_or_awarded";
    }
    if (item.change_type === "closed_or_awarded" && hasClosureOrAwardMarker(effectiveAddedText)) {
      return "closed_or_awarded";
    }
    return "new_rfp";
  }

  if (inRemoved && !inAdded) {
    if (
      item.change_type === "closed_or_awarded" &&
      /\b(closed\s+bid|awarded)\b/i.test(addedBlocks.join(" "))
    ) {
      return "closed_or_awarded";
    }
    return "removed";
  }

  return item.change_type;
}
let lastGeminiRequestAt = 0;
const diffCache = new Map<string, ClassifiedItem[]>();

export function clearClassifierCache(): void {
  diffCache.clear();
  lastGeminiRequestAt = 0;
}

const FALSE_CLOSURE_PHRASES_RE =
  /\bclosed\s+(?:to\s+(?:the\s+)?public|session|for\s+(?:the\s+)?(?:holiday|holidays|winter|summer|break|maintenance)|campus|buildings?)\b/gi;

const CLOSURE_STATUS_OR_PHRASE_RE =
  /(?:(?:^|[|\t,;–—-]\s*|status[:\s]+|project\s+stage[:\s]+)(?:closed|cancelled|canceled|awarded)(?:\s*$|\s*[|\t,;–—(-])|\b(?:bid|rfp|rfq|itb|ifb|solicitation|contract)\s+(?:is\s+|has\s+been\s+|was\s+)?(?:closed|cancelled|canceled|awarded)\b|\b(?:closed\s+bids?|closed\s+rfps?|closed\s+solicitations?|award\s+notice|notice\s+of\s+intent\s+to\s+award|intent\s+to\s+award|contract\s+award(?:ed)?|bid\s+results|bid\s+tabulation|rejected\s+all\s+bids|no\s+bids(?:\s+received)?|awarded\s+to)\b)/i;

const EMPTY_AWARD_OR_CLOSURE_LABEL_RE =
  /\b(?:awarded\s+vendor(?:\(?s\)?)?|awarded\s+to|award\s+to|award\s+date|date\s+awarded|closed\s+date)\s*:\s*(?:none|n\/a|tbd|pending|—|-)?(?:\s*(?=$|[|\r\n])|\s+(?=(?:Bid\/?RFP|Bid\s+Title|Pre-Bid|Proposal\s+Due|Bid\s+Opening|Link\s+to\s+RFP|Status|Due\s+Date|Release\s+Date)\b))/gim;

export function stripEmptyAwardOrClosureLabels(text: string): string {
  if (!text) return "";
  return text.replace(EMPTY_AWARD_OR_CLOSURE_LABEL_RE, " ");
}

export function hasClosureOrAwardMarker(text: string): boolean {
  if (!text) return false;
  const lines = stripEmptyAwardOrClosureLabels(text).split(/\r?\n/);
  for (const line of lines) {
    const cleaned = line.replace(FALSE_CLOSURE_PHRASES_RE, " ").trim();
    if (cleaned && CLOSURE_STATUS_OR_PHRASE_RE.test(cleaned)) {
      return true;
    }
  }
  return false;
}

function hasGenuineAddendumSignal(text: string): boolean {
  const cleaned = text.replace(/[-–—:]\s*(?:addendums|amendments)\b/gi, " ");
  return /\baddendum\b|\baddenda\b|\bamendment\b/i.test(cleaned);
}

/** Compute the next Gemini daily quota reset time: midnight America/Los_Angeles + 5 min buffer. */
export function getNextPacificMidnightReset(now = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);

  // Midnight PST is 08:00 UTC; midnight PDT is 07:00 UTC.
  const candidate = new Date(Date.UTC(year, month - 1, day + 1, 8, 5, 0, 0));
  const laHour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      hour: "2-digit",
      hour12: false,
    }).format(candidate)
  );
  if (laHour === 1) {
    candidate.setUTCHours(candidate.getUTCHours() - 1);
  }
  return candidate;
}

function computeDiffCacheKey(diff: NormalizedDiff, survivingLines: string[], model: string): string {
  return crypto
    .createHash("sha256")
    .update(`${model}\n${diff.school_name}\n${survivingLines.join("\n")}`, "utf8")
    .digest("hex");
}

async function recordModelCallToday(model: string): Promise<void> {
  try {
    const db = getDb();
    const bucketKey = getQuotaBucketKey(model);
    const today = new Date().toISOString().slice(0, 10);
    const [ctrl] = await db
      .select({ modelQuotas: schema.workerControl.modelQuotas })
      .from(schema.workerControl)
      .where(eq(schema.workerControl.id, 1))
      .limit(1);
    const quotas = { ...(ctrl?.modelQuotas ?? {}) };
    const existing = quotas[bucketKey] ?? {
      pausedUntil: null,
      pauseReason: "",
      callsToday: 0,
      callsDate: today,
    };
    const callsToday = existing.callsDate === today ? existing.callsToday + 1 : 1;
    quotas[bucketKey] = { ...existing, callsToday, callsDate: today };
    await db
      .update(schema.workerControl)
      .set({ modelQuotas: quotas, updatedAt: new Date() })
      .where(eq(schema.workerControl.id, 1));
  } catch {
    // ignore in unit tests
  }
}

function parseRetryDelaySeconds(bodyText: string, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const num = Number(retryAfterHeader);
    if (Number.isFinite(num) && num > 0) return Math.ceil(num);
  }
  const match = bodyText.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (match) {
    return Math.ceil(Number(match[1]));
  }
  return 30;
}

async function throttleGemini(): Promise<void> {
  const rpm = Math.max(1, Number(process.env.GEMINI_RPM || CLASSIFIER_CONFIG.defaultGeminiRpm));
  const minIntervalMs = Math.ceil(60_000 / rpm);
  const elapsed = Date.now() - lastGeminiRequestAt;
  if (lastGeminiRequestAt > 0 && elapsed < minIntervalMs) {
    await new Promise((r) => setTimeout(r, minIntervalMs - elapsed));
  }
  lastGeminiRequestAt = Date.now();
}

function createGeminiClient(
  apiKey: string,
  callerType: GeminiCallerType = "backfill"
): ClassifierClient {
  return {
    async createMessage(params) {
      const modelChain = getGeminiModelChain(params.model);
      let earliestDailyRetryAt: Date | null = null;
      let lastDailyErrorMsg = "";

      for (let mIdx = 0; mIdx < modelChain.length; mIdx++) {
        const activeModel = modelChain[mIdx];
        const hasFallbackLeft = mIdx < modelChain.length - 1;
        const maxRetries = 2;
        let moveToNextModel = false;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (Date.now() < GEMINI_CIRCUIT_BREAKER.openUntilMs) {
            const waitSec = Math.max(
              30,
              Math.ceil((GEMINI_CIRCUIT_BREAKER.openUntilMs - Date.now()) / 1000)
            );
            throw new ClassifierRateLimitError(
              `Gemini circuit breaker open after ${GEMINI_CIRCUIT_BREAKER.threshold} consecutive 503s; retrying in ${waitSec}s`,
              waitSec
            );
          }

          let slotInfo: { callsToday: number; rpdLimit: number };
          try {
            const isInlineServerless =
              Boolean(process.env.VERCEL) || process.env.WEBHOOK_INLINE_PROCESS === "true";
            slotInfo = await acquireGeminiSlot({
              model: activeModel,
              callerType,
              ...(isInlineServerless ? { maxWaitMs: 15_000 } : {}),
            });
          } catch (err) {
            if (err instanceof GeminiDailyBudgetError) {
              if (!earliestDailyRetryAt || err.retryAt < earliestDailyRetryAt) {
                earliestDailyRetryAt = err.retryAt;
              }
              lastDailyErrorMsg = err.message;
              if (hasFallbackLeft) {
                console.warn(
                  `[classifier:gemini] Model ${activeModel} daily quota paused; trying fallback ${modelChain[mIdx + 1]}`
                );
                moveToNextModel = true;
                break;
              }
              throw new ClassifierDailyQuotaError(err.message, err.retryAt);
            }
            if (err instanceof GeminiRateWindowError) {
              throw new ClassifierRateLimitError(err.message, err.retryAfterSeconds);
            }
            throw err;
          }

          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            activeModel
          )}:generateContent?key=${encodeURIComponent(apiKey)}`;

          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: params.system }] },
              contents: [{ role: "user", parts: [{ text: params.messages[0]?.content ?? "" }] }],
              generationConfig: {
                temperature: params.temperature,
                maxOutputTokens: params.max_tokens,
                responseMimeType: "application/json",
              },
            }),
          });

          if (res.status === 429) {
            const errText = await res.text().catch(() => "");
            const parsed429 = parseGemini429(
              errText,
              res.headers.get("Retry-After"),
              slotInfo.callsToday,
              slotInfo.rpdLimit
            );
            await recordGemini429({ model: activeModel, parsed: parsed429 }).catch(() => {});

            if (parsed429.kind === "per_day") {
              const nextMidnight = getNextPacificMidnightReset();
              const quotaMsg = `Gemini daily quota exceeded (${parsed429.metric}); pausing until ${nextMidnight.toISOString()}`;
              if (!earliestDailyRetryAt || nextMidnight < earliestDailyRetryAt) {
                earliestDailyRetryAt = nextMidnight;
              }
              lastDailyErrorMsg = quotaMsg;
              if (hasFallbackLeft) {
                console.warn(
                  `[classifier:gemini] Model ${activeModel} hit daily RPD cap; rolling over to ${modelChain[mIdx + 1]}`
                );
                moveToNextModel = true;
                break;
              }
              throw new ClassifierDailyQuotaError(quotaMsg, nextMidnight);
            }
            if (parsed429.kind === "per_minute" && attempt < maxRetries && parsed429.retryDelaySec <= 20) {
              const waitSec = Math.max(5, parsed429.retryDelaySec);
              console.warn(
                `[classifier:gemini] HTTP 429 per-minute (${parsed429.metric}). Waiting ${waitSec}s and continuing...`
              );
              await new Promise((r) => setTimeout(r, waitSec * 1000));
              continue;
            }
            if (parsed429.kind === "ambiguous" && attempt === 0 && parsed429.retryDelaySec <= 20) {
              const waitSec = Math.max(5, parsed429.retryDelaySec);
              console.warn(
                `[classifier:gemini] Ambiguous HTTP 429. Retrying once in ${waitSec}s...`
              );
              await new Promise((r) => setTimeout(r, waitSec * 1000));
              continue;
            }
            const briefPause = Math.max(60, Math.min(120, parsed429.retryDelaySec));
            throw new ClassifierRateLimitError(
              `Gemini HTTP 429 ${parsed429.kind} (${parsed429.metric}); pausing briefly (${briefPause}s)`,
              briefPause
            );
          }

          if (res.status === 404 && hasFallbackLeft) {
            console.warn(
              `[classifier:gemini] Model ${activeModel} returned HTTP 404; trying fallback ${modelChain[mIdx + 1]}`
            );
            moveToNextModel = true;
            break;
          }

          if (res.status === 503 || res.status === 502 || res.status === 504) {
            const errText = await res.text().catch(() => "");
            const cb = recordGemini503();
            if (cb.tripped) {
              const waitSec = Math.ceil(GEMINI_CIRCUIT_BREAKER.cooldownMs / 1000);
              throw new ClassifierRateLimitError(
                `Gemini circuit breaker tripped after ${GEMINI_CIRCUIT_BREAKER.threshold} consecutive ${res.status} errors; pausing for ${waitSec}s`,
                waitSec
              );
            }
            const backoffMs = Math.round((5 * Math.pow(2, attempt) + Math.random() * 3) * 1000);
            if (attempt < maxRetries) {
              console.warn(
                `[classifier:gemini] HTTP ${res.status} temporary error. Retrying in ${(backoffMs / 1000).toFixed(1)}s...`
              );
              await new Promise((r) => setTimeout(r, backoffMs));
              continue;
            }
            throw new ClassifierRateLimitError(
              `Gemini HTTP ${res.status} temporary unavailable: ${errText.slice(0, 180)}`,
              120
            );
          }

          if (!res.ok) {
            const errText = await res.text().catch(() => "");
            throw new Error(`Gemini API ${res.status}: ${errText.slice(0, 300)}`);
          }

          recordGeminiSuccess();
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
          return text;
        }

        if (!moveToNextModel) break;
      }

      if (earliestDailyRetryAt) {
        throw new ClassifierDailyQuotaError(
          lastDailyErrorMsg || `All Gemini fallback models exhausted until ${earliestDailyRetryAt.toISOString()}`,
          earliestDailyRetryAt
        );
      }

      throw new ClassifierRateLimitError("Gemini rate limit retries exhausted", 60);
    },
  };
}

function createAnthropicClient(apiKey: string): ClassifierClient {
  const anthropic = new Anthropic({ apiKey });
  return {
    async createMessage(params) {
      const response = await anthropic.messages.create(params);
      const textBlock = response.content.find((b) => b.type === "text");
      return textBlock && textBlock.type === "text" ? textBlock.text : "";
    },
  };
}

interface FewShotFixtureItem {
  school_name?: string;
  diff?: {
    school_name?: string;
    added_lines?: string[];
    removed_lines?: string[];
    edited_lines?: Array<{ old: string; new: string }>;
  };
  expected?: {
    change_type?: string;
    is_rfp_change?: boolean;
  };
}

let cachedFewShotItems: FewShotFixtureItem[] | null = null;

function loadFewShotDataset(): FewShotFixtureItem[] {
  if (cachedFewShotItems) return cachedFewShotItems;
  try {
    const filePath = path.join(process.cwd(), "tests", "fixtures", "labelled-dataset.json");
    if (!fs.existsSync(filePath)) {
      cachedFewShotItems = [];
      return cachedFewShotItems;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    cachedFewShotItems = Array.isArray(raw) ? raw : [];
  } catch {
    cachedFewShotItems = [];
  }
  return cachedFewShotItems;
}

function tokenizeForSimilarity(text: string): Set<string> {
  const STOP = new Set([
    "the", "and", "for", "with", "from", "that", "this", "page", "http", "https", "www", "com", "org", "pdf",
  ]);
  const tokens = (text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
  return new Set(tokens);
}

function buildFewShotSnippet(item: FewShotFixtureItem): string {
  const parts: string[] = [];
  if (item.diff?.added_lines?.length) {
    parts.push(...item.diff.added_lines.map((l) => `+${l}`));
  }
  if (item.diff?.removed_lines?.length) {
    parts.push(...item.diff.removed_lines.map((l) => `-${l}`));
  }
  if (item.diff?.edited_lines?.length) {
    parts.push(...item.diff.edited_lines.map((e) => `~${e.old} -> ${e.new}`));
  }
  return parts.join(" | ").replace(/\s+/g, " ").trim();
}

/**
 * Selects up to `maxExamples` most similar labelled dataset examples (capped at `maxChars`)
 * using token overlap with `survivingLines`.
 */
export function selectDynamicFewShotExamples(
  survivingLines: string[],
  maxExamples = 6,
  maxChars = 1200,
  excludeSchoolName?: string,
  liveFeedbackExamples: Array<{
    schoolName: string;
    diff: NormalizedDiff;
    isRfpChange: boolean;
    changeType: string;
    rfpTitle?: string;
    rfpNumber?: string;
    dueDate?: string;
  }> = []
): string {
  const dataset = loadFewShotDataset();
  if ((dataset.length === 0 && liveFeedbackExamples.length === 0) || survivingLines.length === 0) {
    return "";
  }

  const queryTokens = tokenizeForSimilarity(survivingLines.join(" "));
  if (queryTokens.size === 0) return "";

  const targetSchool = (excludeSchoolName || "").trim().toLowerCase();

  type CandidateExample = {
    item: FewShotFixtureItem;
    isLiveUserFeedback: boolean;
    sameSchool: boolean;
    schoolName: string;
  };

  const candidates: CandidateExample[] = [
    ...liveFeedbackExamples.map((ex) => ({
      item: {
        school_name: ex.schoolName,
        diff: ex.diff,
        expected: {
          change_type: ex.changeType,
          is_rfp_change: ex.isRfpChange,
        },
      },
      isLiveUserFeedback: true,
      sameSchool: Boolean(targetSchool && ex.schoolName.trim().toLowerCase() === targetSchool),
      schoolName: ex.schoolName,
    })),
    ...dataset
      .filter((item) => {
        if (!targetSchool) return true;
        const itemSchool = (item.school_name || item.diff?.school_name || "").trim().toLowerCase();
        return itemSchool !== targetSchool;
      })
      .map((item) => ({
        item,
        isLiveUserFeedback: false,
        sameSchool: false,
        schoolName: item.school_name || item.diff?.school_name || "",
      })),
  ];

  const scored = candidates
    .map((c) => {
      const text = buildFewShotSnippet(c.item);
      if (!text) return { ...c, text, overlap: 0, score: 0 };
      const itemTokens = tokenizeForSimilarity(text);
      let overlap = 0;
      for (const tok of queryTokens) {
        if (itemTokens.has(tok)) overlap += 1;
      }
      const union = queryTokens.size + itemTokens.size - overlap;
      const baseJaccard = union > 0 ? overlap / union : 0;
      const boost = c.isLiveUserFeedback ? (c.sameSchool ? 0.35 : 0.2) : 0;
      const score = overlap > 0 || c.sameSchool ? baseJaccard + boost : 0;
      return { ...c, text, overlap, score };
    })
    .filter((s) => s.overlap > 0 || (s.isLiveUserFeedback && s.sameSchool && s.text.length > 0))
    .sort((a, b) => b.score - a.score || b.overlap - a.overlap);

  if (scored.length === 0) return "";

  const lines: string[] = [];
  let totalChars = 0;
  for (const s of scored.slice(0, maxExamples)) {
    const expectedType = s.item.expected?.change_type ?? "other";
    const snippet = s.text.slice(0, 150);
    const tag = s.isLiveUserFeedback
      ? s.sameSchool
        ? "[USER DECISION - same school] "
        : "[USER DECISION] "
      : "";
    const line = `- ${tag}expected=${expectedType} | ${snippet}`;
    if (totalChars + line.length + 1 > maxChars) break;
    lines.push(line);
    totalChars += line.length + 1;
  }

  return lines.join("\n");
}

export function buildClassifierUserPrompt(
  diff: NormalizedDiff,
  survivingLines: string[],
  liveFeedbackExamples: Array<{
    schoolName: string;
    diff: NormalizedDiff;
    isRfpChange: boolean;
    changeType: string;
    rfpTitle?: string;
    rfpNumber?: string;
    dueDate?: string;
  }> = []
): string {
  const cleanedFull = diff.full_contents ? stripBoilerplate(diff.full_contents) : "";
  const surrounding = extractSurroundingContext(cleanedFull, survivingLines);
  const groupedAdded = groupDiffLinesIntoBlocks(diff.added_lines);
  const fewShot = selectDynamicFewShotExamples(
    survivingLines,
    6,
    1400,
    diff.school_name,
    liveFeedbackExamples
  );
  return [
    `School Name: ${diff.school_name}`,
    `Page URL: ${diff.page_url}`,
    `Detected At: ${diff.detected_at}`,
    diff.labels.length ? `Labels: ${diff.labels.join(", ")}` : "",
    "",
    "Surviving Changed Lines:",
    ...survivingLines.map((l) => `- ${l}`),
    "",
    groupedAdded.length ? `Grouped Added Listings:\n${groupedAdded.map((l) => `+ ${l}`).join("\n")}` : "",
    diff.removed_lines.length ? `Removed Lines:\n${diff.removed_lines.map((l) => `- ${l}`).join("\n")}` : "",
    diff.edited_lines.length
      ? `Edited Lines:\n${diff.edited_lines.map((e) => `~ "${e.old}" -> "${e.new}"`).join("\n")}`
      : "",
    surrounding ? `\nSurrounding Section Context:\n${surrounding.slice(0, 1500)}` : "",
    diff.context ? `\nPageCrawl Context:\n${stripBoilerplate(diff.context).slice(0, 600)}` : "",
    fewShot ? `\nRelevant Corrected Examples:\n${fewShot}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("```")) {
    return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  return trimmed;
}

export async function classifyDiff(
  diff: NormalizedDiff,
  survivingLines: string[],
  injectedClient?: ClassifierClient,
  options?: { callerType?: GeminiCallerType; deterministicOnly?: boolean; isProcurementPage?: boolean }
): Promise<ClassifyResult> {
  const provider =
    process.env.CLASSIFIER_PROVIDER === "anthropic" ? "anthropic" : CLASSIFIER_CONFIG.defaultProvider;
  let model = getActiveClassifierModel();
  const cacheKey = computeDiffCacheKey(diff, survivingLines, model);
  const normalizeCachedItems = (rawItems: ClassifiedItem[]): ClassifiedItem[] => {
    const cleanedDiff = stripUnchangedReorderedBlocks(diff);
    return coalesceClassifiedItems(
      rawItems.map((item) => {
        const grounded = groundClassifierItem(item, cleanedDiff);
        const structuralType = determineStructuralChangeType(cleanedDiff, grounded);
        return {
          ...grounded,
          is_rfp_change: structuralType !== "not_relevant",
          change_type: structuralType,
        };
      })
    );
  };
  const cacheAllNotRelevant = (items: ClassifiedItem[]) =>
    items.length === 0 || items.every((i) => !i.is_rfp_change || i.change_type === "not_relevant");

  // Check user-trained feedback memory FIRST so previous user decisions ("New RFP" / "Not New RFP")
  // always take precedence over cached or model guesses for identical/same-school diffs.
  let liveFeedbackExamples: Array<{
    schoolName: string;
    diff: NormalizedDiff;
    isRfpChange: boolean;
    changeType: string;
    rfpTitle?: string;
    rfpNumber?: string;
    dueDate?: string;
  }> = [];
  if (!injectedClient) {
    try {
      const { lookupUserFeedbackPrecedent, loadRecentUserFeedbackExamples } = await import(
        "@/lib/dataset/labelledDataset"
      );
      const precedent = await lookupUserFeedbackPrecedent(diff.school_name, diff);
      if (precedent) {
        if (!precedent.isRfpChange || precedent.changeType === "not_relevant") {
          return {
            model: "user_feedback_memory",
            deterministicSkip: true,
            items: [
              {
                is_rfp_change: false,
                change_type: "not_relevant",
                rfp_title: "",
                rfp_id: "",
                due_date: "",
                old_value: "",
                new_value: "",
                summary: "Matched prior user feedback (Not New RFP).",
                confidence: 0.98,
                rfp_details: {
                  scope: "",
                  agency: diff.school_name,
                  contact: "",
                  submission_method: "",
                  estimated_value: "",
                  documents: [],
                },
              },
            ],
          };
        }
        const cleanedDiff = stripUnchangedReorderedBlocks(diff);
        const rawTitle =
          precedent.rfpTitle ||
          cleanedDiff.added_lines[0] ||
          survivingLines[0] ||
          diff.school_name;
        const trainedItem: ClassifiedItem = {
          is_rfp_change: true,
          change_type: (CHANGE_TYPES as readonly string[]).includes(precedent.changeType)
            ? (precedent.changeType as ChangeType)
            : "new_rfp",
          rfp_title: rawTitle.slice(0, 180),
          rfp_id: precedent.rfpNumber || "",
          due_date: precedent.dueDate || "",
          old_value: "",
          new_value: survivingLines.join(" | ").slice(0, 500),
          summary: `Matched prior user feedback (${precedent.changeType}).`,
          confidence: 0.98,
          rfp_details: {
            scope: "",
            agency: diff.school_name,
            contact: "",
            submission_method: "",
            estimated_value: "",
            documents: [],
          },
        };
        return { model: "user_feedback_memory", deterministicSkip: true, items: [trainedItem] };
      }
      liveFeedbackExamples = await loadRecentUserFeedbackExamples(150);
    } catch {
      // ignore if DB unavailable in unit tests
    }
  }

  const cached = diffCache.get(cacheKey);
  if (cached) {
    const normalized = normalizeCachedItems(cached);
    if (!cacheAllNotRelevant(normalized) || !hasRfpSignals(survivingLines.join("\n"), { isProcurementPage: options?.isProcurementPage })) {
      return { items: normalized, model, cached: true };
    }
  }

  // Deterministic skip when structured listing fields (number, title, date) are all present
  if (!injectedClient) {
    const structured = extractStructuredListingIfCertain(diff);
    if (structured) {
      diffCache.set(cacheKey, structured);
      return { items: structured, model: "deterministic", deterministicSkip: true };
    }
    // Check persistent Postgres diff_cache
    try {
      const db = getDb();
      const [dbCached] = await db
        .select({ items: schema.diffCache.items })
        .from(schema.diffCache)
        .where(eq(schema.diffCache.diffHash, cacheKey))
        .limit(1);
      if (dbCached && Array.isArray(dbCached.items)) {
        const parsedCached = classifierResponseSchema.safeParse(dbCached.items);
        if (parsedCached.success) {
          const normalized = normalizeCachedItems(parsedCached.data);
          if (!cacheAllNotRelevant(normalized) || !hasRfpSignals(survivingLines.join("\n"), { isProcurementPage: options?.isProcurementPage })) {
            diffCache.set(cacheKey, normalized);
            return { items: normalized, model, cached: true };
          }
        }
      }
    } catch {
      // ignore if DB unavailable in unit test
    }
  }

  let client = injectedClient;

  if (!client && options?.deterministicOnly) {
    const joined = survivingLines.join("\n");
    if (!hasRfpSignals(joined, { isProcurementPage: options?.isProcurementPage }) || isNonRfpOnlyText(joined)) {
      return {
        model: "deterministic",
        items: [
          {
            is_rfp_change: false,
            change_type: "not_relevant",
            rfp_title: "",
            rfp_id: "",
            due_date: "",
            old_value: "",
            new_value: "",
            summary: "Deterministic non-RFP content (no procurement signal)",
            confidence: 0.9,
            rfp_details: {
              scope: "",
              agency: diff.school_name,
              contact: "",
              submission_method: "",
              estimated_value: "",
              documents: [],
            },
          },
        ],
      };
    }
    return fallbackNeedsReview(diff, survivingLines, "deterministic-only");
  }

  if (!client) {
    if (provider === "anthropic") {
      const apiKey = process.env.ANTHROPIC_API_KEY ?? "";
      if (!apiKey) {
        warnOnce(
          "ANTHROPIC_API_KEY",
          "ANTHROPIC_API_KEY is not set; skipping LLM classification and routing to needs_review."
        );
        return fallbackNeedsReview(diff, survivingLines, "ANTHROPIC_API_KEY missing");
      }
      model = model || CLASSIFIER_CONFIG.defaultAnthropicModel;
      client = createAnthropicClient(apiKey);
    } else {
      const apiKey = process.env.GEMINI_API_KEY ?? "";
      if (!apiKey) {
        warnOnce(
          "GEMINI_API_KEY",
          "GEMINI_API_KEY is not set; skipping LLM classification and routing to needs_review."
        );
        return fallbackNeedsReview(diff, survivingLines, "GEMINI_API_KEY missing");
      }
      model = model || CLASSIFIER_CONFIG.defaultModel;
      client = createGeminiClient(apiKey, options?.callerType ?? "backfill");
    }
  } else {
    model = model || CLASSIFIER_CONFIG.defaultModel;
  }

  const userPrompt = buildClassifierUserPrompt(diff, survivingLines, liveFeedbackExamples);

  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const rawText = await client.createMessage({
        model,
        max_tokens: CLASSIFIER_CONFIG.maxTokens,
        temperature: CLASSIFIER_CONFIG.temperature,
        system: CLASSIFIER_CONFIG.systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });
      if (!injectedClient) {
        await recordModelCallToday(model);
      }

      const cleaned = stripJsonFences(rawText);
      const parsedJson = JSON.parse(cleaned);
      const validated = classifierResponseSchema.parse(parsedJson);

      const cleanedDiff = stripUnchangedReorderedBlocks(diff);
      const baseNormalized = validated.map((item) => {
        const grounded = groundClassifierItem(item, cleanedDiff);
        const structuralType = determineStructuralChangeType(cleanedDiff, grounded);
        return {
          ...grounded,
          is_rfp_change: structuralType !== "not_relevant",
          change_type: structuralType,
        };
      });

      const allNotRelevant =
        baseNormalized.length === 0 ||
        baseNormalized.every((item) => !item.is_rfp_change || item.change_type === "not_relevant");

      if (allNotRelevant && hasRfpSignals(survivingLines.join("\n"))) {
        const splitRecallItems = buildSplitReviewItemsForMultiListings(
          cleanedDiff,
          "Flagged for human review: contains RFP-like signals despite model classifying as not_relevant.",
          0.45,
          "recall_guard",
          options?.isProcurementPage
        );
        if (splitRecallItems.length > 0) {
          const safetyResult: ClassifyResult = {
            model,
            safetyNetTriggered: true,
            items: splitRecallItems,
          };
          diffCache.set(cacheKey, safetyResult.items);
          return safetyResult;
        }
        const fallbackTitle = survivingLines[0]?.slice(0, 180) ?? "";
        const fallbackNum = survivingLines.join(" ").match(RFP_NUMBER_SIGNAL_REGEX)?.[0]?.trim() ?? "";
        const structuralType = determineStructuralChangeType(diff, {
          is_rfp_change: true,
          change_type: "other",
          rfp_title: fallbackTitle,
          rfp_id: fallbackNum,
          due_date: "",
          old_value: "",
          new_value: "",
        });
        const safetyResult: ClassifyResult = {
          model,
          safetyNetTriggered: true,
          items: [
            {
              is_rfp_change: true,
              change_type: structuralType === "not_relevant" ? "other" : structuralType,
              rfp_title: fallbackTitle,
              rfp_id: fallbackNum,
              due_date: survivingLines.join(" ").match(DATE_SIGNAL_REGEX)?.[0]?.trim() ?? "",
              old_value: diff.removed_lines.join(" | ").slice(0, 500),
              new_value: survivingLines.join(" | ").slice(0, 500),
              summary: `Flagged for human review: contains RFP-like signals despite model classifying as not_relevant.`,
              confidence: 0.45,
              rfp_details: {
                scope: "",
                agency: diff.school_name,
                contact: "",
                submission_method: "",
                estimated_value: "",
                documents: [],
              },
            },
          ],
        };
        diffCache.set(cacheKey, safetyResult.items);
        return safetyResult;
      }

      const normalizedItems = expandMultiListingBlocks(cleanedDiff, baseNormalized, {
        isProcurementPage: options?.isProcurementPage,
      });
      diffCache.set(cacheKey, normalizedItems);
      if (!injectedClient) {
        try {
          const db = getDb();
          await db
            .insert(schema.diffCache)
            .values({
              diffHash: cacheKey,
              items: normalizedItems as unknown as Array<Record<string, unknown>>,
            })
            .onConflictDoNothing();
        } catch {
          // ignore in unit tests
        }
      }
      return { items: normalizedItems, model };
    } catch (err) {
      // Propagate rate-limit & daily-quota errors so pg-boss retries/pauses instead of losing events
      if (err instanceof ClassifierRateLimitError || err instanceof ClassifierDailyQuotaError) {
        throw err;
      }
      lastError = err instanceof Error ? err.message : String(err);
      console.warn(`[classifier] Attempt ${attempt + 1} failed: ${lastError}`);
    }
  }

  return fallbackNeedsReview(diff, survivingLines, `Classifier failed after retry: ${lastError}`);
}

function buildSplitReviewItemsForMultiListings(
  diff: NormalizedDiff,
  summaryText: string,
  confidence: number,
  mode: "recall_guard" | "fallback",
  isProcurementPage?: boolean
): ClassifiedItem[] {
  const cleaned = stripUnchangedReorderedBlocks(diff);
  const addedBlocks = groupDiffLinesIntoBlocks(cleaned.added_lines);
  const removedBlocks = groupDiffLinesIntoBlocks(cleaned.removed_lines);

  const candidates: Array<{ block: string; side: "added" | "removed" }> = [];
  for (const blk of addedBlocks) {
    if (
      hasRfpSignals(blk, { isProcurementPage }) &&
      !isNonRfpOnlyText(blk) &&
      !isBidInstructionOrDetailParagraph(blk)
    ) {
      candidates.push({ block: blk, side: "added" });
    }
  }
  for (const blk of removedBlocks) {
    if (
      hasRfpSignals(blk, { isProcurementPage }) &&
      !isNonRfpOnlyText(blk) &&
      !isBidInstructionOrDetailParagraph(blk)
    ) {
      candidates.push({ block: blk, side: "removed" });
    }
  }

  if (candidates.length < 2) {
    return [];
  }

  const out: ClassifiedItem[] = [];
  for (const { block, side } of candidates.slice(0, 10)) {
    const head = block.split("|")[0]?.replace(/\s+/g, " ").trim() ?? "";
    const blkId = extractListingIdFromBlock(block);
    const blkTitle =
      extractTitleFromDiffBlock(head, blkId) ||
      head.slice(0, 180) ||
      block.slice(0, 180);
    if (!blkTitle || isJunkTitle(blkTitle)) continue;

    const blkDue = block.match(DATE_SIGNAL_REGEX)?.[0]?.trim() ?? "";
    let changeType: ChangeType = side === "removed" ? "removed" : "other";
    if (mode === "recall_guard" && side === "added") {
      const singleDiff: NormalizedDiff = {
        ...cleaned,
        added_lines: [block],
        removed_lines: [],
        edited_lines: [],
      };
      const st = determineStructuralChangeType(singleDiff, {
        is_rfp_change: true,
        change_type: "other",
        rfp_title: blkTitle,
        rfp_id: blkId,
        due_date: blkDue,
        old_value: "",
        new_value: block.slice(0, 500),
      });
      changeType = st === "not_relevant" ? "other" : st;
    }

    out.push({
      is_rfp_change: true,
      change_type: changeType,
      rfp_title: blkTitle,
      rfp_id: blkId,
      due_date: blkDue,
      old_value: side === "removed" ? block.slice(0, 500) : "",
      new_value: side === "added" ? block.slice(0, 500) : "",
      summary: summaryText,
      confidence,
      rfp_details: {
        scope: "",
        agency: diff.school_name,
        contact: "",
        submission_method: "",
        estimated_value: "",
        documents: [],
      },
    });
  }

  return out;
}

function fallbackNeedsReview(
  diff: NormalizedDiff,
  survivingLines: string[],
  reason: string
): ClassifyResult {
  const splitItems = buildSplitReviewItemsForMultiListings(
    diff,
    `Needs manual review (${reason}).`,
    0,
    "fallback"
  );
  if (splitItems.length >= 2) {
    return {
      fallbackReason: reason,
      items: splitItems,
    };
  }
  return {
    fallbackReason: reason,
    items: [
      {
        is_rfp_change: true,
        change_type: "other",
        rfp_title: "",
        rfp_id: "",
        due_date: "",
        old_value: diff.removed_lines.join(" | ").slice(0, 500),
        new_value: survivingLines.join(" | ").slice(0, 500),
        summary: `Needs manual review (${reason}).`,
        confidence: 0,
        rfp_details: {
          scope: "",
          agency: "",
          contact: "",
          submission_method: "",
          estimated_value: "",
          documents: [],
        },
      },
    ],
  };
}
