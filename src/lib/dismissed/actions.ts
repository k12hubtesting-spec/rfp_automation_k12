import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { parseDueDateToIso } from "@/lib/dateUtils";
import { recordLabelledExample } from "@/lib/dataset/labelledDataset";
import { parsePageCrawlWebhookPayload } from "@/lib/pagecrawl/parsePayload";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import {
  DismissRefKind,
  resolveDismissedItemByRef,
} from "./service";

type DbLike = ReturnType<typeof getDb>;

export interface PromoteToNewRfpResult {
  changeId: number | null;
  assignmentInfo: {
    assignedCount: number;
    assignments: Array<{ rfpChangeId: number; assigneeName: string; tabName: string; status: string }>;
    skippedReasons: string[];
    sheetWritten: number;
    sheetSkippedReason?: string;
    sheetError?: string;
  } | null;
}

/**
 * Promotes an `rfp_change`, `check_ledger`, or `processing_log` record to a confirmed `new_rfp`,
 * trains the classifier, triggers member assignment + Sheet write, and marks `dismissed_records` restored.
 */
export async function promoteDismissedRefToNewRfp(params: {
  refKind: DismissRefKind;
  refId: number;
  actingUserId: number;
  db?: DbLike;
}): Promise<PromoteToNewRfpResult | null> {
  const db = params.db ?? getDb();
  const { refKind, refId, actingUserId } = params;

  let targetChangeId: number | null = null;
  let schoolName = "Unknown School";
  let diff: NormalizedDiff = {
    page_id: "",
    school_name: schoolName,
    page_url: "",
    pagecrawl_link: "",
    added_lines: [],
    removed_lines: [],
    edited_lines: [],
    labels: [],
    detected_at: new Date().toISOString(),
  };
  let rfpTitle = "";
  let rfpNumber = "";
  let dueDate = "";

  if (refKind === "rfp_change") {
    const [row] = await db
      .select({
        rc: schema.rfpChanges,
        schoolName: schema.schools.name,
      })
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .where(eq(schema.rfpChanges.id, refId))
      .limit(1);

    if (!row) return null;

    schoolName = row.schoolName ?? row.rc.agencyName ?? "Unknown School";
    const nextRaw =
      row.rc.rawDiff && typeof row.rc.rawDiff === "object"
        ? { ...(row.rc.rawDiff as Record<string, unknown>) }
        : {};
    delete nextRaw._undoSnapshot;
    diff = nextRaw as unknown as NormalizedDiff;
    rfpTitle = row.rc.rfpTitle;
    rfpNumber = row.rc.rfpId;
    dueDate = row.rc.dueDate;

    await db
      .update(schema.rfpChanges)
      .set({
        changeType: "new_rfp",
        needsReview: false,
        reviewStatus: "reviewed",
        isImportant: true,
        adminCorrected: true,
        needsReclassify: false,
        rawDiff: nextRaw,
        summary: row.rc.summary || "Confirmed as New RFP from Dismissed Records.",
        updatedAt: new Date(),
      })
      .where(eq(schema.rfpChanges.id, refId));

    if (row.rc.rfpRowId && schema.rfps) {
      await Promise.resolve(
        db
          .update(schema.rfps)
          .set({ status: "open", lastSeenAt: new Date() })
          .where(eq(schema.rfps.id, row.rc.rfpRowId))
      ).catch(() => {});
    }

    targetChangeId = refId;
  } else if (refKind === "check_ledger") {
    const [ledgerRow] = await db
      .select({
        cl: schema.checkLedger,
        schoolName: schema.schools.name,
        parsedBody: schema.webhookEvents.parsedBody,
        receivedAt: schema.webhookEvents.receivedAt,
      })
      .from(schema.checkLedger)
      .leftJoin(schema.schools, eq(schema.checkLedger.schoolId, schema.schools.id))
      .leftJoin(schema.webhookEvents, eq(schema.checkLedger.webhookEventId, schema.webhookEvents.id))
      .where(eq(schema.checkLedger.id, refId))
      .limit(1);

    if (!ledgerRow) return null;

    const parsedPayload = ledgerRow.parsedBody
      ? parsePageCrawlWebhookPayload(ledgerRow.parsedBody)
      : null;
    schoolName =
      ledgerRow.schoolName ?? parsedPayload?.diff.school_name ?? `Page #${ledgerRow.cl.pageId}`;
    diff = parsedPayload?.diff ?? {
      ...diff,
      page_id: ledgerRow.cl.pageId,
      school_name: schoolName,
      detected_at: (ledgerRow.receivedAt ?? new Date()).toISOString(),
    };

    const [
      { extractStructuredListingIfCertain, RFP_NUMBER_SIGNAL_REGEX, DATE_SIGNAL_REGEX },
      { classifyEducationLevel },
    ] = await Promise.all([
      import("@/lib/pipeline/classifier"),
      import("@/lib/sources/educationFilter"),
    ]);
    const structured = extractStructuredListingIfCertain(diff)?.[0];
    const allDiffText = [
      ...diff.added_lines,
      ...diff.edited_lines.map((e) => e.new),
      ...diff.removed_lines,
    ].join(" ");
    rfpTitle = (
      structured?.rfp_title ||
      diff.added_lines[0] ||
      diff.edited_lines[0]?.new ||
      diff.removed_lines[0] ||
      schoolName
    ).slice(0, 180);
    rfpNumber = (structured?.rfp_id || allDiffText.match(RFP_NUMBER_SIGNAL_REGEX)?.[0]?.trim() || "").slice(0, 80);
    dueDate = (structured?.due_date || allDiffText.match(DATE_SIGNAL_REGEX)?.[0]?.trim() || "").slice(0, 80);
    const dueParsed = parseDueDateToIso(dueDate) ?? "";

    const existingLinked = Array.isArray(ledgerRow.cl.linkedChangeIds)
      ? ledgerRow.cl.linkedChangeIds
      : [];
    targetChangeId = existingLinked[0] ?? null;

    if (targetChangeId) {
      const [updatedChange] = await db
        .update(schema.rfpChanges)
        .set({
          changeType: "new_rfp",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: true,
          adminCorrected: true,
          needsReclassify: false,
          summary: "Confirmed as New RFP from Dismissed Records.",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, targetChangeId))
        .returning({ rfpRowId: schema.rfpChanges.rfpRowId });

      if (updatedChange?.rfpRowId && schema.rfps) {
        await Promise.resolve(
          db
            .update(schema.rfps)
            .set({ status: "open", lastSeenAt: new Date() })
            .where(
              and(
                eq(schema.rfps.id, updatedChange.rfpRowId),
                inArray(schema.rfps.status, ["closed", "awarded", "cancelled", "canceled"])
              )
            )
        ).catch(() => {});
      }
    } else {
      const changeKey = `restored:ledger:${ledgerRow.cl.id}`;
      const [existingByKey] = await db
        .select({ id: schema.rfpChanges.id })
        .from(schema.rfpChanges)
        .where(eq(schema.rfpChanges.changeKey, changeKey))
        .limit(1);
      if (existingByKey) {
        targetChangeId = existingByKey.id;
        await db
          .update(schema.rfpChanges)
          .set({
            changeType: "new_rfp",
            needsReview: false,
            reviewStatus: "reviewed",
            isImportant: true,
            adminCorrected: true,
            needsReclassify: false,
            summary: "Confirmed as New RFP from Dismissed Records.",
            updatedAt: new Date(),
          })
          .where(eq(schema.rfpChanges.id, targetChangeId));
      } else {
        const [inserted] = await db
          .insert(schema.rfpChanges)
          .values({
            connectionId: ledgerRow.cl.connectionId,
            changeKey,
            schoolId: ledgerRow.cl.schoolId,
            sourceKey: "pagecrawl",
            agencyName: schoolName,
            isEducation: true,
            educationLevel: classifyEducationLevel({ agency: schoolName, title: rfpTitle }),
            detectedAt: new Date(diff.detected_at),
            changeType: "new_rfp",
            rfpTitle,
            rfpId: rfpNumber,
            dueDate,
            dueDateParsed: dueParsed,
            summary: "Confirmed as New RFP from Dismissed Records.",
            confidence: 0.95,
            classifierModel: "user_confirmed",
            pipelineVersion: "user_confirmed",
            needsReview: false,
            reviewStatus: "reviewed",
            isImportant: true,
            adminCorrected: true,
            rawDiff: diff as unknown as Record<string, unknown>,
          })
          .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
          .returning({ id: schema.rfpChanges.id });
        targetChangeId = inserted?.id ?? null;
      }
    }

    if (targetChangeId) {
      await db
        .update(schema.checkLedger)
        .set({
          outcome: "analysed",
          outcomeDetail: "rfp_changes_saved",
          linkedChangeIds: [targetChangeId],
          adminPreserved: true,
          updatedAt: new Date(),
        })
        .where(eq(schema.checkLedger.id, ledgerRow.cl.id));
    }
  } else {
    // processing_log
    const [log] = await db
      .select({
        pl: schema.processingLog,
        schoolName: schema.schools.name,
        schoolPageId: schema.schools.pagecrawlPageId,
        connectionId: schema.schools.connectionId,
        parsedBody: schema.webhookEvents.parsedBody,
        receivedAt: schema.webhookEvents.receivedAt,
      })
      .from(schema.processingLog)
      .leftJoin(schema.schools, eq(schema.processingLog.schoolId, schema.schools.id))
      .leftJoin(schema.webhookEvents, eq(schema.processingLog.webhookEventId, schema.webhookEvents.id))
      .where(eq(schema.processingLog.id, refId))
      .limit(1);

    if (!log) return null;

    const parsedPayload = log.parsedBody ? parsePageCrawlWebhookPayload(log.parsedBody) : null;
    schoolName =
      log.schoolName ?? parsedPayload?.diff.school_name ?? `Page #${log.schoolPageId || log.pl.id}`;
    diff = parsedPayload?.diff ?? {
      ...diff,
      page_id: log.schoolPageId || "",
      school_name: schoolName,
      detected_at: (log.receivedAt ?? log.pl.processedAt ?? new Date()).toISOString(),
    };

    const [
      { extractStructuredListingIfCertain, RFP_NUMBER_SIGNAL_REGEX, DATE_SIGNAL_REGEX },
      { classifyEducationLevel },
    ] = await Promise.all([
      import("@/lib/pipeline/classifier"),
      import("@/lib/sources/educationFilter"),
    ]);
    const structured = extractStructuredListingIfCertain(diff)?.[0];
    const allDiffText = [
      ...diff.added_lines,
      ...diff.edited_lines.map((e) => e.new),
      ...diff.removed_lines,
    ].join(" ");
    rfpTitle = (
      structured?.rfp_title ||
      diff.added_lines[0] ||
      diff.edited_lines[0]?.new ||
      diff.removed_lines[0] ||
      schoolName
    ).slice(0, 180);
    rfpNumber = (structured?.rfp_id || allDiffText.match(RFP_NUMBER_SIGNAL_REGEX)?.[0]?.trim() || "").slice(0, 80);
    dueDate = (structured?.due_date || allDiffText.match(DATE_SIGNAL_REGEX)?.[0]?.trim() || "").slice(0, 80);
    const dueParsed = parseDueDateToIso(dueDate) ?? "";

    const changeKey = `restored:log:${refId}`;
    const [existingChange] = await db
      .select({ id: schema.rfpChanges.id })
      .from(schema.rfpChanges)
      .where(eq(schema.rfpChanges.changeKey, changeKey))
      .limit(1);

    targetChangeId = existingChange?.id ?? null;
    if (targetChangeId) {
      const [updatedChange] = await db
        .update(schema.rfpChanges)
        .set({
          changeType: "new_rfp",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: true,
          adminCorrected: true,
          needsReclassify: false,
          summary: "Confirmed as New RFP from Dismissed Records.",
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, targetChangeId))
        .returning({ rfpRowId: schema.rfpChanges.rfpRowId });

      if (updatedChange?.rfpRowId && schema.rfps) {
        await Promise.resolve(
          db
            .update(schema.rfps)
            .set({ status: "open", lastSeenAt: new Date() })
            .where(
              and(
                eq(schema.rfps.id, updatedChange.rfpRowId),
                inArray(schema.rfps.status, ["closed", "awarded", "cancelled", "canceled"])
              )
            )
        ).catch(() => {});
      }
    } else {
      const [inserted] = await db
        .insert(schema.rfpChanges)
        .values({
          connectionId: log.connectionId ?? null,
          changeKey,
          schoolId: log.pl.schoolId,
          sourceKey: "pagecrawl",
          agencyName: schoolName,
          isEducation: true,
          educationLevel: classifyEducationLevel({ agency: schoolName, title: rfpTitle }),
          detectedAt: new Date(diff.detected_at),
          changeType: "new_rfp",
          rfpTitle,
          rfpId: rfpNumber,
          dueDate,
          dueDateParsed: dueParsed,
          summary: "Confirmed as New RFP from Dismissed Records.",
          confidence: 0.95,
          classifierModel: "user_confirmed",
          pipelineVersion: "user_confirmed",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: true,
          adminCorrected: true,
          rawDiff: diff as unknown as Record<string, unknown>,
        })
        .onConflictDoNothing({ target: schema.rfpChanges.changeKey })
        .returning({ id: schema.rfpChanges.id });
      targetChangeId = inserted?.id ?? null;
    }
  }

  await recordLabelledExample({
    source: "filtered_report_feedback",
    schoolName,
    diff,
    isRfpChange: true,
    changeType: "new_rfp",
    rfpTitle,
    rfpNumber,
    dueDate,
  });

  let assignmentInfo: PromoteToNewRfpResult["assignmentInfo"] = null;
  if (targetChangeId) {
    const { triggerAssignmentForChangesDetailed } = await import("@/lib/sheets/assignTrigger");
    assignmentInfo = await triggerAssignmentForChangesDetailed([targetChangeId], {
      respectStartFrom: false,
      preferredUserId: actingUserId,
      flushNow: true,
    }).catch(() => null);
  }

  await resolveDismissedItemByRef(
    {
      refKind,
      refId,
      status: "restored",
      resolvedByUserId: actingUserId,
    },
    db
  );

  return { changeId: targetChangeId, assignmentInfo };
}

/**
 * Permanently soft-deletes a record from Dismissed Records when the user confirms "Not New RFP".
 */
export async function finalizeSoftDeleteDismissedRef(params: {
  refKind: DismissRefKind;
  refId: number;
  actingUserId: number;
  schoolName?: string;
  rfpTitle?: string;
  rfpNumber?: string;
  dueDate?: string;
  db?: DbLike;
}): Promise<void> {
  const db = params.db ?? getDb();
  const { refKind, refId, actingUserId } = params;

  if (refKind === "rfp_change") {
    await db
      .update(schema.rfpChanges)
      .set({
        changeType: "not_relevant",
        needsReview: false,
        reviewStatus: "reviewed",
        isImportant: false,
        adminCorrected: true,
        needsReclassify: false,
        rawDiff: sql`${schema.rfpChanges.rawDiff} - '_undoSnapshot'`,
        updatedAt: new Date(),
      })
      .where(eq(schema.rfpChanges.id, refId));

    const { withdrawAssignmentForChange } = await import("@/lib/sheets/assign");
    await withdrawAssignmentForChange(refId, "Confirmed Not New RFP in Dismissed Records").catch(
      () => {}
    );
  }

  await resolveDismissedItemByRef(
    {
      refKind,
      refId,
      status: "soft_deleted",
      resolvedByUserId: actingUserId,
    },
    db
  );
}
