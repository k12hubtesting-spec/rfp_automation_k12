import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireMemberOrAdminApi } from "@/lib/api-auth";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { hasRfpSignals } from "@/lib/pipeline/classifier";
import { recordLabelledExample } from "@/lib/dataset/labelledDataset";

function extractChangedLines(rawDiff: unknown, fallbackOld = "", fallbackNew = ""): string {
  const d = (rawDiff ?? {}) as Partial<NormalizedDiff>;
  const lines = [
    ...(d.added_lines ?? []),
    ...(d.removed_lines ?? []),
    ...(d.edited_lines ?? []).map((e) => `${e.old} -> ${e.new}`),
  ];
  return (lines.join(" | ") || `${fallbackOld} ${fallbackNew}`).trim().slice(0, 300);
}

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const sp = req.nextUrl.searchParams;
  const reasonFilter = sp.get("reason")?.trim() || "";
  const schoolFilter = sp.get("school")?.trim() || "";
  const isSample = sp.get("sample") === "20";

  const db = getDb();

  // Hidden rows from rfp_changes (including non-new_rfp items hidden from default view)
  const rcConds = [
    eq(schema.schools.isTest, false),
    sql`(${schema.rfpChanges.changeType} IN ('not_relevant', 'filtered_noise') OR (${schema.rfpChanges.changeType} != 'new_rfp' AND ${schema.rfpChanges.needsReview} = false))`,
  ];
  if (schoolFilter) rcConds.push(ilike(schema.schools.name, `%${schoolFilter}%`));

  const plConds = [
    eq(schema.schools.isTest, false),
    inArray(schema.processingLog.outcome, ["filtered_noise", "baseline"]),
  ];
  if (schoolFilter) plConds.push(ilike(schema.schools.name, `%${schoolFilter}%`));

  const [rcRows, plRows, verdicts] = await Promise.all([
    db
      .select({
        id: schema.rfpChanges.id,
        schoolName: schema.schools.name,
        detectedAt: schema.rfpChanges.detectedAt,
        changeType: schema.rfpChanges.changeType,
        rfpId: schema.rfpChanges.rfpId,
        rfpTitle: schema.rfpChanges.rfpTitle,
        summary: schema.rfpChanges.summary,
        oldValue: schema.rfpChanges.oldValue,
        newValue: schema.rfpChanges.newValue,
        rawDiff: schema.rfpChanges.rawDiff,
      })
      .from(schema.rfpChanges)
      .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(and(...rcConds))
      .orderBy(isSample ? sql`RANDOM()` : desc(schema.rfpChanges.detectedAt))
      .limit(isSample ? 12 : 60),
    db
      .select({
        id: schema.processingLog.id,
        schoolName: schema.schools.name,
        processedAt: schema.processingLog.processedAt,
        outcome: schema.processingLog.outcome,
        details: schema.processingLog.details,
        markdownDiff: sql<string>`LEFT(COALESCE(${schema.webhookEvents.parsedBody}->>'markdown_difference', ''), 2000)`,
      })
      .from(schema.processingLog)
      .innerJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
      .leftJoin(schema.webhookEvents, eq(schema.processingLog.webhookEventId, schema.webhookEvents.id))
      .where(and(...plConds))
      .orderBy(isSample ? sql`RANDOM()` : desc(schema.processingLog.processedAt))
      .limit(isSample ? 10 : 60),
    db.select().from(schema.hiddenSampleReviews),
  ]);
  const verdictMap = new Map(verdicts.map((v) => [`${v.refKind}:${v.refId}`, v.verdict]));

  const items = [
    ...rcRows.map((r) => {
      const changedLines = extractChangedLines(r.rawDiff, r.oldValue, r.newValue);
      const isNonNewRfp = !["not_relevant", "filtered_noise", "new_rfp"].includes(r.changeType);
      const reason = isNonNewRfp
        ? `Hidden from default view (not a new_rfp: ${r.changeType})`
        : r.summary || r.changeType;
      return {
        refKind: "rfp_change" as const,
        id: r.id,
        rfpId: r.rfpId,
        rfpTitle: r.rfpTitle,
        school: r.schoolName,
        time: r.detectedAt,
        reason,
        reasonCategory: isNonNewRfp ? "non_new_rfp" : r.changeType,
        changedLines,
        hasProcurementSignal: hasRfpSignals(changedLines),
        verdict: verdictMap.get(`rfp_change:${r.id}`) ?? null,
      };
    }),
    ...plRows.map((p) => {
      let md = p.markdownDiff ?? "";
      if (!md && (p as { rawBody?: string }).rawBody) {
        try {
          const parsed = JSON.parse((p as { rawBody?: string }).rawBody ?? "{}") as { markdown_difference?: string };
          md = parsed.markdown_difference ?? "";
        } catch {}
      }
      const mdSnippet = md
        .split(/\r?\n/)
        .filter((l) => /[~*]/.test(l))
        .slice(0, 6)
        .join(" | ")
        .slice(0, 300);
      const reason = p.details || p.outcome;
      return {
        refKind: "processing_log" as const,
        id: p.id,
        school: p.schoolName,
        time: p.processedAt,
        reason,
        reasonCategory: p.outcome,
        changedLines: mdSnippet || "(no changed lines stored)",
        hasProcurementSignal: hasRfpSignals(mdSnippet),
        verdict: verdictMap.get(`processing_log:${p.id}`) ?? null,
      };
    }),
  ]
    .filter((it) => !reasonFilter || it.reasonCategory === reasonFilter || it.reason.toLowerCase().includes(reasonFilter.toLowerCase()))
    .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
    .slice(0, isSample ? 20 : 80);

  return NextResponse.json({ items });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("restore"),
    refKind: z.enum(["rfp_change", "processing_log"]),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("verdict"),
    refKind: z.enum(["rfp_change", "processing_log"]),
    id: z.number().int().positive(),
    verdict: z.enum(["correct_hide", "wrongly_hidden"]),
  }),
]);

export async function POST(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req, { action: "restore" });
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const db = getDb();
  const { refKind, id } = parsed.data;

  if (parsed.data.action === "restore") {
    if (refKind === "rfp_change") {
      const [row] = await db
        .select({
          rc: schema.rfpChanges,
          schoolName: schema.schools.name,
        })
        .from(schema.rfpChanges)
        .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
        .where(eq(schema.rfpChanges.id, id))
        .limit(1);
      if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });

      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "other",
          needsReview: true,
          adminCorrected: true,
          summary: "Restored from Hidden Items for human review.",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, id));

      await recordLabelledExample({
        source: "restored_hidden",
        schoolName: row.schoolName ?? row.rc.agencyName,
        diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
        isRfpChange: true,
        changeType: "other",
        rfpTitle: row.rc.rfpTitle,
        rfpNumber: row.rc.rfpId,
        dueDate: row.rc.dueDate,
      });

      return NextResponse.json({ ok: true, restoredId: id });
    }

    return NextResponse.json({ ok: true, restoredLogId: id });
  }

  // Verdict action (weekly hidden sample)
  const { verdict } = parsed.data;
  if (refKind === "rfp_change") {
    const [row] = await db
      .select({
        rc: schema.rfpChanges,
        schoolName: schema.schools.name,
      })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(eq(schema.rfpChanges.id, id))
      .limit(1);
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const changedLines = extractChangedLines(row.rc.rawDiff, row.rc.oldValue, row.rc.newValue);
    await db
      .insert(schema.hiddenSampleReviews)
      .values({
        refKind,
        refId: id,
        schoolName: row.schoolName ?? row.rc.agencyName,
        reason: row.rc.summary || row.rc.changeType,
        changedLines,
        verdict,
        reviewedBy: authCheck.user.userId,
      })
      .onConflictDoUpdate({
        target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
        set: { verdict, reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
      });

    if (verdict === "wrongly_hidden") {
      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "other",
          needsReview: true,
          adminCorrected: true,
          summary: "Restored from Weekly Hidden Sample (wrongly hidden).",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, id));
    }

    await recordLabelledExample({
      source: verdict === "wrongly_hidden" ? "weekly_sample_wrong_hide" : "weekly_sample_correct_hide",
      schoolName: row.schoolName ?? row.rc.agencyName,
      diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
      isRfpChange: verdict === "wrongly_hidden",
      changeType: verdict === "wrongly_hidden" ? "other" : "not_relevant",
      rfpTitle: row.rc.rfpTitle,
      rfpNumber: row.rc.rfpId,
      dueDate: row.rc.dueDate,
    });
  } else {
    const [log] = await db
      .select({
        pl: schema.processingLog,
        schoolName: schema.schools.name,
      })
      .from(schema.processingLog)
      .leftJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
      .where(eq(schema.processingLog.id, id))
      .limit(1);
    if (!log) return NextResponse.json({ error: "Not found" }, { status: 404 });

    await db
      .insert(schema.hiddenSampleReviews)
      .values({
        refKind,
        refId: id,
        schoolName: log.schoolName ?? "",
        reason: log.pl.details || log.pl.outcome,
        changedLines: "",
        verdict,
        reviewedBy: authCheck.user.userId,
      })
      .onConflictDoUpdate({
        target: [schema.hiddenSampleReviews.refKind, schema.hiddenSampleReviews.refId],
        set: { verdict, reviewedBy: authCheck.user.userId, reviewedAt: new Date() },
      });
  }

  return NextResponse.json({ ok: true, verdict });
}
