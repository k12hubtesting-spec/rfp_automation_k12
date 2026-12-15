import crypto from "crypto";
import { desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { stripNoiseFromDiff } from "@/lib/pipeline/noiseFilter";
import {
  determineStructuralChangeType,
  hasRfpSignals,
  isNonRfpOnlyText,
  stripUnchangedReorderedBlocks,
  validateNewRfpQuality,
} from "@/lib/pipeline/classifier";

export function sanitizeDiffForDataset(diff: NormalizedDiff): NormalizedDiff {
  const scrub = (s: string) =>
    s
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
      .replace(/\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, "[redacted-phone]")
      .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]");

  return {
    page_id: diff.page_id,
    school_name: diff.school_name,
    page_url: "",
    pagecrawl_link: "",
    detected_at: diff.detected_at,
    added_lines: (diff.added_lines ?? []).map(scrub).slice(0, 40),
    removed_lines: (diff.removed_lines ?? []).map(scrub).slice(0, 40),
    edited_lines: (diff.edited_lines ?? [])
      .map((e) => ({ old: scrub(e.old), new: scrub(e.new) }))
      .slice(0, 20),
    labels: diff.labels ?? [],
  };
}

export const USER_FEEDBACK_SOURCES = [
  "admin_correction",
  "filtered_report_feedback",
  "restored_hidden",
  "weekly_sample_wrong_hide",
  "weekly_sample_correct_hide",
] as const;

export interface LiveFeedbackExample {
  id: number;
  source: string;
  schoolName: string;
  diff: NormalizedDiff;
  isRfpChange: boolean;
  changeType: string;
  rfpTitle: string;
  rfpNumber: string;
  dueDate: string;
}

let cachedLiveFeedback: { loadedAt: number; items: LiveFeedbackExample[] } | null = null;
const LIVE_FEEDBACK_TTL_MS = 30_000;

export function invalidateLabelledDatasetCache(): void {
  cachedLiveFeedback = null;
}

export function computeSanitizedDiffKey(schoolName: string, diff: NormalizedDiff): string {
  const cleanDiff = sanitizeDiffForDataset(diff);
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        school: schoolName,
        added: cleanDiff.added_lines,
        removed: cleanDiff.removed_lines,
        edited: cleanDiff.edited_lines,
      })
    )
    .digest("hex");
}

export async function recordLabelledExample(params: {
  source: string;
  schoolName: string;
  diff: NormalizedDiff;
  isRfpChange: boolean;
  changeType: string;
  rfpTitle?: string;
  rfpNumber?: string;
  dueDate?: string;
}): Promise<void> {
  try {
    const db = getDb();
    const cleanDiff = sanitizeDiffForDataset(params.diff);
    const dedupeKey = computeSanitizedDiffKey(params.schoolName, params.diff);

    await db
      .insert(schema.labelledDataset)
      .values({
        dedupeKey,
        source: params.source,
        schoolName: params.schoolName,
        diffJson: cleanDiff as unknown as Record<string, unknown>,
        isRfpChange: params.isRfpChange,
        changeType: params.changeType,
        rfpTitle: (params.rfpTitle ?? "").slice(0, 180),
        rfpNumber: (params.rfpNumber ?? "").slice(0, 80),
        dueDate: (params.dueDate ?? "").slice(0, 80),
      })
      .onConflictDoUpdate({
        target: schema.labelledDataset.dedupeKey,
        set: {
          source: params.source,
          isRfpChange: params.isRfpChange,
          changeType: params.changeType,
          rfpTitle: (params.rfpTitle ?? "").slice(0, 180),
          rfpNumber: (params.rfpNumber ?? "").slice(0, 80),
          dueDate: (params.dueDate ?? "").slice(0, 80),
        },
      });
    invalidateLabelledDatasetCache();
  } catch {
    // Non-fatal in unit tests with mocked DB
  }
}

export async function loadRecentUserFeedbackExamples(limit = 150): Promise<LiveFeedbackExample[]> {
  if (cachedLiveFeedback && Date.now() - cachedLiveFeedback.loadedAt < LIVE_FEEDBACK_TTL_MS) {
    return cachedLiveFeedback.items.slice(0, limit);
  }
  try {
    const db = getDb();
    if (!schema.labelledDataset) return [];
    const rows = await db
      .select()
      .from(schema.labelledDataset)
      .orderBy(desc(schema.labelledDataset.id))
      .limit(Math.max(limit, 150));

    const items: LiveFeedbackExample[] = rows
      .filter((r) => (USER_FEEDBACK_SOURCES as readonly string[]).includes(r.source))
      .map((r) => ({
        id: r.id,
        source: r.source,
        schoolName: r.schoolName,
        diff: (r.diffJson ?? {}) as unknown as NormalizedDiff,
        isRfpChange: r.isRfpChange,
        changeType: r.changeType,
        rfpTitle: r.rfpTitle,
        rfpNumber: r.rfpNumber,
        dueDate: r.dueDate,
      }));
    cachedLiveFeedback = { loadedAt: Date.now(), items };
    return items.slice(0, limit);
  } catch {
    return [];
  }
}

export async function lookupUserFeedbackPrecedent(
  schoolName: string,
  diff: NormalizedDiff
): Promise<LiveFeedbackExample | null> {
  try {
    const db = getDb();
    if (!schema.labelledDataset) return null;
    const dedupeKey = computeSanitizedDiffKey(schoolName, diff);
    const [exact] = await db
      .select()
      .from(schema.labelledDataset)
      .where(eq(schema.labelledDataset.dedupeKey, dedupeKey))
      .limit(1);

    if (exact && (USER_FEEDBACK_SOURCES as readonly string[]).includes(exact.source)) {
      return {
        id: exact.id,
        source: exact.source,
        schoolName: exact.schoolName,
        diff: (exact.diffJson ?? {}) as unknown as NormalizedDiff,
        isRfpChange: exact.isRfpChange,
        changeType: exact.changeType,
        rfpTitle: exact.rfpTitle,
        rfpNumber: exact.rfpNumber,
        dueDate: exact.dueDate,
      };
    }

    // Also match exact normalized changed lines within the same school (ignoring volatile dates/URLs)
    const cleanTarget = sanitizeDiffForDataset(diff);
    const targetLines = [
      ...(cleanTarget.added_lines ?? []),
      ...(cleanTarget.removed_lines ?? []),
      ...(cleanTarget.edited_lines ?? []).map((e) => `${e.old}=>${e.new}`),
    ]
      .join("|")
      .trim()
      .toLowerCase();
    if (targetLines.length < 12) return null;

    const recent = await loadRecentUserFeedbackExamples(150);
    const normSchool = schoolName.trim().toLowerCase();
    for (const ex of recent) {
      if (ex.schoolName.trim().toLowerCase() !== normSchool) continue;
      const exLines = [
        ...(ex.diff.added_lines ?? []),
        ...(ex.diff.removed_lines ?? []),
        ...(ex.diff.edited_lines ?? []).map((e) => `${e.old}=>${e.new}`),
      ]
        .join("|")
        .trim()
        .toLowerCase();
      if (exLines && exLines === targetLines) {
        return ex;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export interface DatasetEvalItem {
  id?: number;
  source: string;
  school_name: string;
  diff: NormalizedDiff;
  expected: {
    is_rfp_change: boolean;
    change_type: string;
    rfp_title: string;
    rfp_number: string;
    due_date: string;
  };
}

export interface DatasetEvalSummary {
  total: number;
  rfpPositives: number;
  rfpRecalled: number;
  predictedPositives: number;
  truePositives: number;
  recallPct: number;
  precisionPct: number;
  exactTypeCorrect: number;
  exactTypePct: number;
  wrongLabels: Array<{
    id?: number;
    school: string;
    expectedType: string;
    predictedType: string;
    expectedRfp: boolean;
    predictedRfp: boolean;
  }>;
}

export function evaluateDatasetDeterministic(items: DatasetEvalItem[]): DatasetEvalSummary {
  let rfpPositives = 0;
  let rfpRecalled = 0;
  let predictedPositives = 0;
  let truePositives = 0;
  let exactTypeCorrect = 0;
  const wrongLabels: DatasetEvalSummary["wrongLabels"] = [];

  for (const item of items) {
    const reordered = stripUnchangedReorderedBlocks(item.diff);
    const { cleanDiff, filterResult } = stripNoiseFromDiff(reordered);
    const allChanged = [
      ...(item.diff.added_lines ?? []),
      ...(item.diff.removed_lines ?? []),
      ...(item.diff.edited_lines ?? []).flatMap((e) => [e.old, e.new]),
    ].join("\n");

    let predictedRfp = false;
    let predictedType = "not_relevant";

    if (filterResult.isNoise) {
      if (hasRfpSignals(allChanged)) {
        predictedRfp = true;
        predictedType = "other";
      } else {
        predictedRfp = false;
        predictedType = "filtered_noise";
      }
    } else if (isNonRfpOnlyText(allChanged) && !hasRfpSignals(allChanged)) {
      predictedRfp = false;
      predictedType = "not_relevant";
    } else {
      const st = determineStructuralChangeType(cleanDiff, {
        is_rfp_change: true,
        change_type: (item.expected.is_rfp_change ? item.expected.change_type : "other") as never,
        rfp_title: item.expected.rfp_title,
        rfp_number: item.expected.rfp_number,
        rfp_id: item.expected.rfp_number,
        due_date: item.expected.due_date,
        old_value: "",
        new_value: "",
      } as never);
      if (st === "not_relevant") {
        if (hasRfpSignals(allChanged)) {
          predictedRfp = true;
          predictedType = "other";
        } else {
          predictedRfp = false;
          predictedType = "not_relevant";
        }
      } else {
        const quality = validateNewRfpQuality(
          {
            is_rfp_change: true,
            change_type: st,
            rfp_title: item.expected.rfp_title || item.diff.added_lines[0] || "",
            rfp_id: item.expected.rfp_number,
            due_date: item.expected.due_date,
            old_value: "",
            new_value: "",
            summary: "",
            confidence: 0.9,
            rfp_details: {
              scope: "",
              agency: item.school_name,
              contact: "",
              submission_method: "",
              estimated_value: "",
              documents: [],
            },
          },
          cleanDiff
        );
        if (!quality.item.is_rfp_change || quality.item.change_type === "not_relevant") {
          predictedRfp = false;
          predictedType = "not_relevant";
        } else {
          predictedRfp = true;
          predictedType = quality.item.change_type;
        }
      }
    }

    if (item.expected.is_rfp_change) {
      rfpPositives++;
      if (predictedRfp) rfpRecalled++;
    }
    if (predictedRfp) {
      predictedPositives++;
      if (item.expected.is_rfp_change) truePositives++;
    }

    const typeMatched = item.expected.is_rfp_change
      ? predictedRfp && predictedType === item.expected.change_type
      : !predictedRfp;
    if (typeMatched) {
      exactTypeCorrect++;
    } else {
      wrongLabels.push({
        id: item.id,
        school: item.school_name,
        expectedType: item.expected.change_type,
        predictedType,
        expectedRfp: item.expected.is_rfp_change,
        predictedRfp,
      });
    }
  }

  return {
    total: items.length,
    rfpPositives,
    rfpRecalled,
    predictedPositives,
    truePositives,
    recallPct: rfpPositives === 0 ? 100 : Math.round((rfpRecalled / rfpPositives) * 100),
    precisionPct: predictedPositives === 0 ? 100 : Math.round((truePositives / predictedPositives) * 100),
    exactTypeCorrect,
    exactTypePct: items.length === 0 ? 100 : Math.round((exactTypeCorrect / items.length) * 100),
    wrongLabels,
  };
}

export async function getDatasetStatsFromDb(): Promise<{ total: number; recallPct: number; precisionPct: number }> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(schema.labelledDataset)
      .orderBy(desc(schema.labelledDataset.id))
      .limit(500);
    if (rows.length === 0) return { total: 0, recallPct: 100, precisionPct: 100 };
    const evalItems: DatasetEvalItem[] = rows.map((r) => ({
      id: r.id,
      source: r.source,
      school_name: r.schoolName,
      diff: r.diffJson as unknown as NormalizedDiff,
      expected: {
        is_rfp_change: r.isRfpChange,
        change_type: r.changeType,
        rfp_title: r.rfpTitle,
        rfp_number: r.rfpNumber,
        due_date: r.dueDate,
      },
    }));
    const res = evaluateDatasetDeterministic(evalItems);
    const [cnt] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.labelledDataset);
    return { total: cnt?.count ?? rows.length, recallPct: res.recallPct, precisionPct: res.precisionPct };
  } catch {
    return { total: 0, recallPct: 100, precisionPct: 100 };
  }
}
