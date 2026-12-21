import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

export type DismissRefKind = "rfp_change" | "check_ledger" | "processing_log";
export type DismissSourceSection = "new_rfps" | "manual_review" | "filtered_records";

export const DISMISSED_RETENTION_DAYS = 7;

type DbLike = ReturnType<typeof getDb>;

let cachedHasDismissedTable: boolean | null = null;
let inFlightHasDismissedTable: Promise<boolean> | null = null;

export function resetDismissedRecordsCacheForTests(): void {
  cachedHasDismissedTable = null;
  inFlightHasDismissedTable = null;
}

export async function detectDismissedRecordsTable(dbArg?: DbLike): Promise<boolean> {
  if (!("dismissedRecords" in schema) || !schema.dismissedRecords) {
    return false;
  }
  if (process.env.NODE_ENV !== "test" && cachedHasDismissedTable !== null) {
    return cachedHasDismissedTable;
  }
  const db = dbArg ?? getDb();
  if (typeof (db as { execute?: unknown }).execute !== "function") {
    return false;
  }
  if (process.env.NODE_ENV !== "test" && inFlightHasDismissedTable) {
    return inFlightHasDismissedTable;
  }
  const check = (async () => {
    try {
      const res = await db.execute(sql`
        SELECT 1 AS ok
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'dismissed_records'
        LIMIT 1
      `);
      const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []);
      const exists = rows.length > 0;
      if (process.env.NODE_ENV !== "test") {
        cachedHasDismissedTable = exists;
      }
      return exists;
    } catch {
      return false;
    } finally {
      inFlightHasDismissedTable = null;
    }
  })();
  if (process.env.NODE_ENV !== "test") {
    inFlightHasDismissedTable = check;
  }
  return check;
}

export function buildDiffPreviewLines(rawDiff: unknown, oldValue = "", newValue = ""): string {
  const lines: string[] = [];
  if (rawDiff && typeof rawDiff === "object") {
    const d = rawDiff as Record<string, unknown>;
    const added = Array.isArray(d.added_lines) ? d.added_lines : Array.isArray(d.added) ? d.added : [];
    const edited = Array.isArray(d.edited_lines) ? d.edited_lines : [];
    const removed = Array.isArray(d.removed_lines)
      ? d.removed_lines
      : Array.isArray(d.removed)
        ? d.removed
        : [];
    for (const l of added.slice(0, 10)) {
      const s = String(l ?? "").trim();
      if (s) lines.push(`+ ${s}`);
    }
    for (const e of edited.slice(0, 6)) {
      if (e && typeof e === "object") {
        const o = String((e as { old?: unknown }).old ?? "").trim();
        const n = String((e as { new?: unknown }).new ?? "").trim();
        if (o || n) lines.push(`~ ${o} -> ${n}`);
      }
    }
    for (const l of removed.slice(0, 6)) {
      const s = String(l ?? "").trim();
      if (s) lines.push(`- ${s}`);
    }
  }
  if (lines.length === 0) {
    if (newValue.trim()) lines.push(`+ ${newValue.trim()}`);
    if (oldValue.trim()) lines.push(`- ${oldValue.trim()}`);
  }
  return lines.join("\n").slice(0, 1200);
}

export interface UpsertDismissedRecordInput {
  refKind: DismissRefKind;
  refId: number;
  dismissedByUserId: number;
  dismissedByEmail: string;
  sourceSection: DismissSourceSection;
  connectionId?: number | null;
  schoolId?: number | null;
  schoolName: string;
  schoolUrl?: string;
  pagecrawlLink?: string;
  sourceKey?: string;
  rfpTitle?: string;
  rfpId?: string;
  dueDate?: string;
  summary?: string;
  diffLines?: string;
  previousChangeType?: string;
  previousNeedsReview?: boolean;
  previousReviewStatus?: string;
  previousIsImportant?: boolean;
  now?: Date;
}

/**
 * Records or refreshes a user-dismissed item in `dismissed_records` with a 7-day retention window.
 * No-ops gracefully when `dismissed_records` is not present (e.g. pre-0031 DB or minimal mocks).
 */
export async function recordDismissedItem(
  input: UpsertDismissedRecordInput,
  dbArg?: DbLike
): Promise<boolean> {
  const db = dbArg ?? getDb();
  if (!("dismissedRecords" in schema) || !schema.dismissedRecords) return false;
  const hasTable = await detectDismissedRecordsTable(db);
  if (!hasTable) return false;

  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + DISMISSED_RETENTION_DAYS * 86_400_000);

  await db
    .insert(schema.dismissedRecords)
    .values({
      refKind: input.refKind,
      refId: input.refId,
      dismissedByUserId: input.dismissedByUserId,
      dismissedByEmail: input.dismissedByEmail,
      sourceSection: input.sourceSection,
      connectionId: input.connectionId ?? null,
      schoolId: input.schoolId ?? null,
      schoolName: input.schoolName.slice(0, 240),
      schoolUrl: (input.schoolUrl ?? "").slice(0, 1000),
      pagecrawlLink: (input.pagecrawlLink ?? "").slice(0, 1000),
      sourceKey: (input.sourceKey ?? "pagecrawl").slice(0, 64),
      rfpTitle: (input.rfpTitle ?? "").slice(0, 300),
      rfpId: (input.rfpId ?? "").slice(0, 120),
      dueDate: (input.dueDate ?? "").slice(0, 120),
      summary: (input.summary ?? "").slice(0, 600),
      diffLines: (input.diffLines ?? "").slice(0, 1200),
      previousChangeType: input.previousChangeType ?? "other",
      previousNeedsReview: Boolean(input.previousNeedsReview),
      previousReviewStatus: input.previousReviewStatus ?? "new",
      previousIsImportant: Boolean(input.previousIsImportant),
      status: "pending",
      dismissedAt: now,
      expiresAt,
      resolvedAt: null,
      resolvedByUserId: null,
      deletedAt: null,
    })
    .onConflictDoUpdate({
      target: [schema.dismissedRecords.refKind, schema.dismissedRecords.refId],
      set: {
        dismissedByUserId: input.dismissedByUserId,
        dismissedByEmail: input.dismissedByEmail,
        sourceSection: input.sourceSection,
        connectionId: input.connectionId ?? null,
        schoolId: input.schoolId ?? null,
        schoolName: input.schoolName.slice(0, 240),
        schoolUrl: (input.schoolUrl ?? "").slice(0, 1000),
        pagecrawlLink: (input.pagecrawlLink ?? "").slice(0, 1000),
        sourceKey: (input.sourceKey ?? "pagecrawl").slice(0, 64),
        rfpTitle: (input.rfpTitle ?? "").slice(0, 300),
        rfpId: (input.rfpId ?? "").slice(0, 120),
        dueDate: (input.dueDate ?? "").slice(0, 120),
        summary: (input.summary ?? "").slice(0, 600),
        diffLines: (input.diffLines ?? "").slice(0, 1200),
        previousChangeType: input.previousChangeType ?? "other",
        previousNeedsReview: Boolean(input.previousNeedsReview),
        previousReviewStatus: input.previousReviewStatus ?? "new",
        previousIsImportant: Boolean(input.previousIsImportant),
        status: "pending",
        dismissedAt: now,
        expiresAt,
        resolvedAt: null,
        resolvedByUserId: null,
        deletedAt: null,
      },
    });

  return true;
}

/**
 * Resolves a dismissed record as `restored` (when marked New RFP) or `soft_deleted`.
 */
export async function resolveDismissedItemByRef(
  params: {
    refKind: DismissRefKind;
    refId: number;
    status: "restored" | "soft_deleted";
    resolvedByUserId: number;
  },
  dbArg?: DbLike
): Promise<void> {
  const db = dbArg ?? getDb();
  if (!("dismissedRecords" in schema) || !schema.dismissedRecords) return;
  const hasTable = await detectDismissedRecordsTable(db);
  if (!hasTable) return;

  const now = new Date();
  await db
    .update(schema.dismissedRecords)
    .set({
      status: params.status,
      resolvedAt: now,
      resolvedByUserId: params.resolvedByUserId,
      ...(params.status === "soft_deleted" ? { deletedAt: now } : { deletedAt: null }),
    })
    .where(
      and(
        eq(schema.dismissedRecords.refKind, params.refKind),
        eq(schema.dismissedRecords.refId, params.refId)
      )
    );
}

/**
 * Strips `_undoSnapshot` from `rfp_changes.raw_diff` so settled/soft-deleted items do not keep
 * stale undo markers.
 */
export async function clearUndoSnapshotOnChanges(
  changeIds: number[],
  dbArg?: DbLike
): Promise<void> {
  if (changeIds.length === 0) return;
  const db = dbArg ?? getDb();
  await db
    .update(schema.rfpChanges)
    .set({
      rawDiff: sql`${schema.rfpChanges.rawDiff} - '_undoSnapshot'`,
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(schema.rfpChanges.id, changeIds),
        sql`${schema.rfpChanges.rawDiff} ? '_undoSnapshot'`
      )
    );
}

/**
 * Soft-deletes any pending dismissed records whose 7-day retention window has elapsed,
 * and clears `_undoSnapshot` on expired `rfp_change` rows.
 */
export async function softDeleteExpiredDismissedRecords(
  now: Date = new Date(),
  dbArg?: DbLike
): Promise<number> {
  const db = dbArg ?? getDb();
  if (!("dismissedRecords" in schema) || !schema.dismissedRecords) return 0;
  const hasTable = await detectDismissedRecordsTable(db);
  if (!hasTable) return 0;

  const expired = await db
    .update(schema.dismissedRecords)
    .set({
      status: "soft_deleted",
      deletedAt: now,
      resolvedAt: now,
    })
    .where(
      sql`${schema.dismissedRecords.status} = 'pending' AND ${schema.dismissedRecords.deletedAt} IS NULL AND ${schema.dismissedRecords.expiresAt} <= ${now}`
    )
    .returning({
      id: schema.dismissedRecords.id,
      refKind: schema.dismissedRecords.refKind,
      refId: schema.dismissedRecords.refId,
    });

  const expiredChangeIds = expired
    .filter((r) => r.refKind === "rfp_change" && r.refId > 0)
    .map((r) => r.refId);
  if (expiredChangeIds.length > 0) {
    await clearUndoSnapshotOnChanges(expiredChangeIds, db).catch(() => {});
  }

  return expired.length;
}
