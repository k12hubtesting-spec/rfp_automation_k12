import { asc, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getBoss, QUEUE_NAMES } from "@/lib/queue/boss";
import { shouldProcessWebhookInline } from "@/lib/queue/serverlessWorker";
import { assignRfpChangeIfEligible, flushPendingAssignmentsToSheet } from "./assign";

export interface TriggerAssignmentResult {
  assignedCount: number;
  assignments: Array<{
    rfpChangeId: number;
    assigneeName: string;
    tabName: string;
    status: string;
  }>;
  skippedReasons: string[];
  sheetWritten: number;
  sheetSkippedReason?: string;
  sheetError?: string;
}

/**
 * Evaluates a set of rfp_changes IDs in stable order (detectedAt ASC, rfpTitle ASC, id ASC),
 * creates round-robin (or preferredUserId) assignments for eligible new_rfp rows,
 * optionally flushes immediately to Google Sheets, and enqueues a sheet-write job as fallback.
 * Safe to call anywhere; never throws into callers if pg-boss is not running.
 */
export async function triggerAssignmentForChangesDetailed(
  changeIds: number[],
  options: { respectStartFrom?: boolean; preferredUserId?: number; flushNow?: boolean } = {}
): Promise<TriggerAssignmentResult> {
  const uniqueIds = [...new Set(changeIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (uniqueIds.length === 0) {
    return { assignedCount: 0, assignments: [], skippedReasons: [], sheetWritten: 0 };
  }

  const db = getDb();
  const rows = await db
    .select({
      id: schema.rfpChanges.id,
      detectedAt: schema.rfpChanges.detectedAt,
      rfpTitle: schema.rfpChanges.rfpTitle,
    })
    .from(schema.rfpChanges)
    .where(inArray(schema.rfpChanges.id, uniqueIds))
    .orderBy(
      asc(schema.rfpChanges.detectedAt),
      asc(schema.rfpChanges.rfpTitle),
      asc(schema.rfpChanges.id)
    );

  let assignedCount = 0;
  const assignments: TriggerAssignmentResult["assignments"] = [];
  const skippedReasons: string[] = [];
  for (const row of rows) {
    const res = await assignRfpChangeIfEligible({
      rfpChangeId: row.id,
      respectStartFrom: options.respectStartFrom ?? true,
      preferredUserId: options.preferredUserId,
    });
    if (res.assigned && res.assignment) {
      assignedCount++;
      assignments.push({
        rfpChangeId: row.id,
        assigneeName: res.assignment.assigneeName,
        tabName: res.assignment.tabName,
        status: res.assignment.status,
      });
    } else if (res.assignment) {
      assignments.push({
        rfpChangeId: row.id,
        assigneeName: res.assignment.assigneeName,
        tabName: res.assignment.tabName,
        status: res.assignment.status,
      });
      if (res.reason) skippedReasons.push(res.reason);
    } else if (res.reason) {
      skippedReasons.push(res.reason);
    }
  }

  let sheetWritten = 0;
  let sheetSkippedReason: string | undefined;
  let sheetError: string | undefined;

  const hasPendingSheetWrite = assignments.some((a) => a.status === "pending_write");
  const shouldFlushNow = options.flushNow ?? shouldProcessWebhookInline();
  if (shouldFlushNow && hasPendingSheetWrite) {
    try {
      const flushRes = await flushPendingAssignmentsToSheet();
      sheetWritten = flushRes.written;
      if (flushRes.skipped) sheetSkippedReason = flushRes.reason;
      if (flushRes.errors.length > 0) {
        sheetError = flushRes.errors.map((e) => e.error).join("; ");
      }
      for (const a of assignments) {
        if (
          a.status === "pending_write" &&
          flushRes.positions.some((p) => p.id > 0 && flushRes.written > 0) &&
          !sheetError
        ) {
          a.status = "written";
        }
      }
    } catch (err) {
      sheetError = err instanceof Error ? err.message : "Immediate sheet flush failed";
    }
  }

  if (hasPendingSheetWrite && (!shouldFlushNow || Boolean(sheetError))) {
    try {
      const boss = await getBoss();
      await boss.send(
        QUEUE_NAMES.ASSIGN_SHEET_WRITE,
        {},
        { retryLimit: 5, retryDelay: 30, retryBackoff: true }
      );
    } catch {
      // Worker also runs a periodic flush every 5 minutes
    }
  }

  return {
    assignedCount,
    assignments,
    skippedReasons,
    sheetWritten,
    sheetSkippedReason,
    sheetError,
  };
}

export async function triggerAssignmentForChanges(
  changeIds: number[],
  options: { respectStartFrom?: boolean; preferredUserId?: number; flushNow?: boolean } = {}
): Promise<{ assignedCount: number }> {
  const res = await triggerAssignmentForChangesDetailed(changeIds, options);
  return { assignedCount: res.assignedCount };
}
