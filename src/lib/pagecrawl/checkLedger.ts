import { and, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { computeContentHash } from "./contentState";

export const VALID_LEDGER_OUTCOMES = [
  "analysed",
  "no_content_change",
  "unreadable_content",
  "pending",
] as const;

export type LedgerOutcome = (typeof VALID_LEDGER_OUTCOMES)[number];
export type LedgerSourcePath = "live_webhook" | "history" | "reconcile" | "analyze_all" | "import";

export const STATUS_ONLY_REASON_RE =
  /^(?:ok|notified|error|404|403|blocked|unreachable|404_page_not_found|403_forbidden|ssl_error|access_denied|page error recorded:.*)$/i;

export interface UpsertLedgerBeforeParams {
  connectionId: number | null;
  pageId: string;
  checkId: string;
  schoolId?: number | null;
  webhookEventId?: number | null;
  sourcePath: LedgerSourcePath;
  receivedAt?: Date;
  contentHash?: string;
  previousContentHash?: string;
  hasDiff: boolean;
  diffSize: number;
  contentsSize: number;
  rawPagecrawlStatus?: string;
  initialOutcome?: LedgerOutcome;
  initialDetail?: string;
}

export async function upsertCheckLedgerBeforeAnalysis(params: UpsertLedgerBeforeParams): Promise<number | null> {
  if (!params.pageId || !params.checkId) return null;
  const db = getDb();
  const connId = params.connectionId ?? 1;
  const outcome = params.initialOutcome ?? "pending";
  const detail = STATUS_ONLY_REASON_RE.test((params.initialDetail ?? "").trim())
    ? "queued_for_content_analysis"
    : (params.initialDetail ?? "queued_for_content_analysis");

  const [existing] = await db
    .select({
      id: schema.checkLedger.id,
      adminPreserved: schema.checkLedger.adminPreserved,
      outcome: schema.checkLedger.outcome,
    })
    .from(schema.checkLedger)
    .where(
      and(
        eq(schema.checkLedger.connectionId, connId),
        eq(schema.checkLedger.pageId, params.pageId),
        eq(schema.checkLedger.checkId, params.checkId)
      )
    )
    .limit(1);

  if (existing) {
    // Preserve admin decisions and already-analysed outcomes when a duplicate/replay arrives
    if (existing.adminPreserved) {
      return existing.id;
    }
    await db
      .update(schema.checkLedger)
      .set({
        schoolId: params.schoolId ?? undefined,
        webhookEventId: params.webhookEventId ?? undefined,
        contentHash: params.contentHash || undefined,
        previousContentHash: params.previousContentHash || undefined,
        hasDiff: params.hasDiff,
        diffSize: params.diffSize,
        contentsSize: params.contentsSize,
        rawPagecrawlStatus: params.rawPagecrawlStatus ?? undefined,
        updatedAt: new Date(),
      })
      .where(eq(schema.checkLedger.id, existing.id));
    return existing.id;
  }

  const [inserted] = await db
    .insert(schema.checkLedger)
    .values({
      connectionId: connId,
      pageId: params.pageId,
      checkId: params.checkId,
      schoolId: params.schoolId ?? null,
      webhookEventId: params.webhookEventId ?? null,
      sourcePath: params.sourcePath,
      receivedAt: params.receivedAt ?? new Date(),
      contentHash: params.contentHash ?? "",
      previousContentHash: params.previousContentHash ?? "",
      hasDiff: params.hasDiff,
      diffSize: params.diffSize,
      contentsSize: params.contentsSize,
      rawPagecrawlStatus: params.rawPagecrawlStatus ?? "",
      outcome,
      outcomeDetail: detail,
      linkedChangeIds: [],
      adminPreserved: false,
      updatedAt: new Date(),
    })
    .onConflictDoNothing({
      target: [schema.checkLedger.connectionId, schema.checkLedger.pageId, schema.checkLedger.checkId],
    })
    .returning({ id: schema.checkLedger.id });

  return inserted?.id ?? null;
}

export async function finalizeCheckLedgerOutcome(params: {
  connectionId: number | null;
  pageId: string;
  checkId: string;
  schoolId?: number | null;
  webhookEventId?: number | null;
  outcome: LedgerOutcome;
  outcomeDetail: string;
  linkedChangeIds?: number[];
  contentHash?: string;
  previousContentHash?: string;
}): Promise<void> {
  if (!params.pageId || !params.checkId) return;
  const db = getDb();
  const connId = params.connectionId ?? 1;
  const safeDetail = STATUS_ONLY_REASON_RE.test(params.outcomeDetail.trim())
    ? "content_analysed"
    : params.outcomeDetail.trim() || params.outcome;

  const [existing] = await db
    .select({ id: schema.checkLedger.id, adminPreserved: schema.checkLedger.adminPreserved })
    .from(schema.checkLedger)
    .where(
      and(
        eq(schema.checkLedger.connectionId, connId),
        eq(schema.checkLedger.pageId, params.pageId),
        eq(schema.checkLedger.checkId, params.checkId)
      )
    )
    .limit(1);

  if (existing) {
    if (existing.adminPreserved) return;
    await db
      .update(schema.checkLedger)
      .set({
        schoolId: params.schoolId ?? undefined,
        webhookEventId: params.webhookEventId ?? undefined,
        outcome: params.outcome,
        outcomeDetail: safeDetail,
        linkedChangeIds: params.linkedChangeIds ?? [],
        contentHash: params.contentHash || undefined,
        previousContentHash: params.previousContentHash || undefined,
        updatedAt: new Date(),
      })
      .where(eq(schema.checkLedger.id, existing.id));
  } else {
    await db
      .insert(schema.checkLedger)
      .values({
        connectionId: connId,
        pageId: params.pageId,
        checkId: params.checkId,
        schoolId: params.schoolId ?? null,
        webhookEventId: params.webhookEventId ?? null,
        sourcePath: "analyze_all",
        contentHash: params.contentHash ?? "",
        previousContentHash: params.previousContentHash ?? "",
        hasDiff: (params.linkedChangeIds?.length ?? 0) > 0,
        diffSize: 0,
        contentsSize: 0,
        rawPagecrawlStatus: "",
        outcome: params.outcome,
        outcomeDetail: safeDetail,
        linkedChangeIds: params.linkedChangeIds ?? [],
        adminPreserved: false,
      })
      .onConflictDoNothing({
        target: [schema.checkLedger.connectionId, schema.checkLedger.pageId, schema.checkLedger.checkId],
      });
  }
}

export interface LedgerInvariantResult {
  ok: boolean;
  invalidOutcomeCount: number;
  analysedMissingReasonCount: number;
  statusReasonCount: number;
  missing48hChecks: Array<{ pageId: string; checkId: string }>;
  violations: string[];
}

export async function checkLedgerInvariants(
  recentChecks48h: Array<{ connectionId: number; pageId: string; checkId: string }> = []
): Promise<LedgerInvariantResult> {
  const db = getDb();

  const [invalidOutcomeRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(schema.checkLedger)
    .where(notInArray(schema.checkLedger.outcome, [...VALID_LEDGER_OUTCOMES]));

  const [analysedMissingRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(schema.checkLedger)
    .where(
      and(
        eq(schema.checkLedger.outcome, "analysed"),
        sql`jsonb_array_length(${schema.checkLedger.linkedChangeIds}) = 0`,
        sql`trim(${schema.checkLedger.outcomeDetail}) = ''`
      )
    );

  const [statusReasonRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(schema.checkLedger)
    .where(
      or(
        sql`lower(trim(${schema.checkLedger.outcomeDetail})) IN ('ok','notified','error','404','403','blocked','unreachable','404_page_not_found','403_forbidden','ssl_error','access_denied')`,
        sql`${schema.checkLedger.outcomeDetail} ILIKE 'Page error recorded:%'`
      )
    );

  const missing48hChecks: Array<{ pageId: string; checkId: string }> = [];
  if (recentChecks48h.length > 0) {
    const pageIds = Array.from(new Set(recentChecks48h.map((c) => c.pageId)));
    const existingRows = await db
      .select({
        connectionId: schema.checkLedger.connectionId,
        pageId: schema.checkLedger.pageId,
        checkId: schema.checkLedger.checkId,
      })
      .from(schema.checkLedger)
      .where(inArray(schema.checkLedger.pageId, pageIds));
    const have = new Set(existingRows.map((r) => `${r.connectionId ?? 1}:${r.pageId}:${r.checkId}`));
    for (const chk of recentChecks48h) {
      if (!have.has(`${chk.connectionId}:${chk.pageId}:${chk.checkId}`)) {
        missing48hChecks.push({ pageId: chk.pageId, checkId: chk.checkId });
      }
    }
  }

  const invalidOutcomeCount = Number(invalidOutcomeRow?.c ?? 0);
  const analysedMissingReasonCount = Number(analysedMissingRow?.c ?? 0);
  const statusReasonCount = Number(statusReasonRow?.c ?? 0);

  const violations: string[] = [];
  if (invalidOutcomeCount > 0) {
    violations.push(`${invalidOutcomeCount} ledger row(s) have missing/invalid outcome`);
  }
  if (analysedMissingReasonCount > 0) {
    violations.push(`${analysedMissingReasonCount} analysed ledger row(s) have no linked change or reason`);
  }
  if (statusReasonCount > 0) {
    violations.push(`${statusReasonCount} ledger row(s) use a PageCrawl status string as outcome reason`);
  }
  if (missing48hChecks.length > 0) {
    violations.push(`${missing48hChecks.length} 48h PageCrawl check(s) have no ledger row`);
  }

  return {
    ok: violations.length === 0,
    invalidOutcomeCount,
    analysedMissingReasonCount,
    statusReasonCount,
    missing48hChecks,
    violations,
  };
}

export async function recordPayloadInCheckLedger(params: {
  connectionId: number | null;
  parsedBody: Record<string, unknown>;
  sourcePath: LedgerSourcePath;
  webhookEventId?: number | null;
  schoolId?: number | null;
  previousContentHash?: string;
  isDuplicate?: boolean;
}): Promise<number | null> {
  try {
    const pageObj =
      params.parsedBody.page && typeof params.parsedBody.page === "object"
        ? (params.parsedBody.page as Record<string, unknown>)
        : null;
    const pageId = String(pageObj?.id ?? params.parsedBody.page_id ?? "");
    const checkId = String(params.parsedBody.id ?? "");
    if (!pageId || !checkId) return null;

    const diffObj =
      params.parsedBody.diff && typeof params.parsedBody.diff === "object"
        ? (params.parsedBody.diff as Record<string, unknown>)
        : null;
    const md = String(params.parsedBody.markdown_difference ?? diffObj?.markdown ?? "");
    const htmlDiff = String(params.parsedBody.html_difference ?? "");
    const contents = String(params.parsedBody.contents ?? "");
    const contentHash = computeContentHash(contents);
    const diffSize = Math.max(md.length, htmlDiff.length);
    const rawStatus = String(params.parsedBody.status ?? "").toLowerCase();

    return await upsertCheckLedgerBeforeAnalysis({
      connectionId: params.connectionId,
      pageId,
      checkId,
      schoolId: params.schoolId ?? null,
      webhookEventId: params.webhookEventId ?? null,
      sourcePath: params.sourcePath,
      contentHash,
      previousContentHash: params.previousContentHash ?? "",
      hasDiff: diffSize > 0,
      diffSize,
      contentsSize: contents.length,
      rawPagecrawlStatus: rawStatus,
      initialOutcome: "pending",
      initialDetail: params.isDuplicate ? `duplicate:${checkId}` : "queued_for_content_analysis",
    });
  } catch {
    // Non-fatal in unit tests with partial DB mocks
    return null;
  }
}
