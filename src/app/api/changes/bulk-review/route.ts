import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { DEFAULT_VISIBLE_CHANGE_TYPES } from "@/config/classifier";
import {
  connectionOrSharedScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { isActionBlocked } from "@/lib/accessPolicy";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import {
  buildDiffPreviewLines,
  detectDismissedRecordsTable,
  recordDismissedItem,
  resolveDismissedItemByRef,
} from "@/lib/dismissed/service";

const bulkSchema = z.object({
  ids: z.array(z.number().int().positive()).max(200).optional(),
  action: z
    .enum([
      "review",
      "dismiss_not_relevant",
      "restore",
      "restore_undo_snapshots",
      "promote_new_rfp",
    ])
    .default("review"),
  reviewStatus: z.enum(["new", "reviewed", "flagged"]).default("reviewed"),
});

async function reactivateAndAssignRestoredChanges(
  sheetAssignableIds: number[],
  manualReviewRestoreIds: number[],
  preferredUserId: number
) {
  const allIds = [...new Set([...sheetAssignableIds, ...manualReviewRestoreIds])];
  if (allIds.length === 0) return { restoredAssignments: 0, assignmentInfo: null };
  const db = getDb();
  const sheetSet = new Set(sheetAssignableIds);
  const existingRows = await db
    .select({
      id: schema.rfpAssignments.id,
      rfpChangeId: schema.rfpAssignments.rfpChangeId,
      status: schema.rfpAssignments.status,
      assignmentKind: schema.rfpAssignments.assignmentKind,
      sheetRowNumber: schema.rfpAssignments.sheetRowNumber,
    })
    .from(schema.rfpAssignments)
    .where(inArray(schema.rfpAssignments.rfpChangeId, allIds));

  const alreadyHandledIds = new Set<number>();
  const writtenRestoreIds: number[] = [];
  const pendingRestoreIds: number[] = [];
  const webOnlyRestoreIds: number[] = [];

  for (const row of existingRows) {
    if (row.rfpChangeId == null) continue;
    const isSheetPromo = sheetSet.has(row.rfpChangeId);
    if (row.status === "withdrawn") {
      if (!isSheetPromo || row.assignmentKind === "manual_review") {
        if (isSheetPromo) {
          // Was a withdrawn manual_review row now being promoted to New RFP: let trigger upgrade it cleanly
          continue;
        }
        webOnlyRestoreIds.push(row.id);
      } else if (row.sheetRowNumber != null) {
        writtenRestoreIds.push(row.id);
      } else {
        pendingRestoreIds.push(row.id);
      }
      alreadyHandledIds.add(row.rfpChangeId);
    } else if (row.status !== "reassigned") {
      if (isSheetPromo && (row.status === "web_only" || row.status === "failed")) {
        // Needs promotion from web_only or failed retry -> pending_write via triggerAssignmentForChangesDetailed
        continue;
      }
      alreadyHandledIds.add(row.rfpChangeId);
    }
  }

  if (writtenRestoreIds.length > 0) {
    await db
      .update(schema.rfpAssignments)
      .set({ status: "written", lastError: "" })
      .where(inArray(schema.rfpAssignments.id, writtenRestoreIds));
  }
  if (pendingRestoreIds.length > 0) {
    await db
      .update(schema.rfpAssignments)
      .set({ status: "pending_write", lastError: "" })
      .where(inArray(schema.rfpAssignments.id, pendingRestoreIds));
  }
  if (webOnlyRestoreIds.length > 0) {
    await db
      .update(schema.rfpAssignments)
      .set({ status: "web_only", lastError: "" })
      .where(inArray(schema.rfpAssignments.id, webOnlyRestoreIds));
  }

  const missingSheetIds = sheetAssignableIds.filter((id) => !alreadyHandledIds.has(id));
  const missingReviewIds = manualReviewRestoreIds.filter((id) => !alreadyHandledIds.has(id));
  const { triggerAssignmentForChangesDetailed } = await import("@/lib/sheets/assignTrigger");
  const { flushPendingAssignmentsToSheet } = await import("@/lib/sheets/assign");

  let assignmentInfo = null;
  if (missingSheetIds.length > 0) {
    assignmentInfo = await triggerAssignmentForChangesDetailed(missingSheetIds, {
      respectStartFrom: false,
      preferredUserId,
      flushNow: true,
    }).catch(() => null);
  } else if (pendingRestoreIds.length > 0) {
    await flushPendingAssignmentsToSheet({ includeFailed: false }).catch(() => null);
  }

  if (missingReviewIds.length > 0) {
    await triggerAssignmentForChangesDetailed(missingReviewIds, {
      respectStartFrom: false,
      flushNow: false,
    }).catch(() => null);
  }

  return {
    restoredAssignments: writtenRestoreIds.length + pendingRestoreIds.length + webOnlyRestoreIds.length,
    assignmentInfo,
  };
}

export async function POST(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = bulkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const ids = parsed.data.ids ?? [];
  if (parsed.data.action !== "restore_undo_snapshots" && ids.length === 0) {
    return NextResponse.json({ error: "Select at least one item" }, { status: 400 });
  }

  const actionName =
    parsed.data.action === "dismiss_not_relevant"
      ? "dismiss"
      : parsed.data.action === "restore" || parsed.data.action === "restore_undo_snapshots"
        ? "restore"
        : parsed.data.action === "promote_new_rfp"
          ? "confirm"
          : parsed.data.action;
  if (isActionBlocked(actionName, authCheck.policy, authCheck.effectiveRole)) {
    return NextResponse.json({ error: `Action "${actionName}" is blocked by access policy` }, { status: 403 });
  }

  const allowedIds = await getAllowedConnectionIds(authCheck.user, null, authCheck.policy);
  const scopeCond = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const whereCond =
    ids.length > 0
      ? scopeCond
        ? and(inArray(schema.rfpChanges.id, ids), scopeCond)
        : inArray(schema.rfpChanges.id, ids)
      : scopeCond;

  const db = getDb();

  if (parsed.data.action === "dismiss_not_relevant") {
    const rows = await db
      .select({
        id: schema.rfpChanges.id,
        agencyName: schema.rfpChanges.agencyName,
        rfpTitle: schema.rfpChanges.rfpTitle,
        rfpId: schema.rfpChanges.rfpId,
        dueDate: schema.rfpChanges.dueDate,
        changeType: schema.rfpChanges.changeType,
        needsReview: schema.rfpChanges.needsReview,
        reviewStatus: schema.rfpChanges.reviewStatus,
        isImportant: schema.rfpChanges.isImportant,
        rawDiff: schema.rfpChanges.rawDiff,
      })
      .from(schema.rfpChanges)
      .where(whereCond);

    const [{ withdrawAssignmentForChange }, { recordLabelledExample }] = await Promise.all([
      import("@/lib/sheets/assign"),
      import("@/lib/dataset/labelledDataset"),
    ]);
    const hasDismissedTable = await detectDismissedRecordsTable(db);
    const updatedIds: number[] = [];
    for (const row of rows) {
      const nextRawDiff = {
        ...(row.rawDiff ?? {}),
        _undoSnapshot: {
          changeType: row.changeType,
          needsReview: row.needsReview,
          reviewStatus: row.reviewStatus,
          isImportant: row.isImportant,
        },
      };
      await db
        .update(schema.rfpChanges)
        .set({
          changeType: "not_relevant",
          needsReview: false,
          reviewStatus: "reviewed",
          isImportant: false,
          rawDiff: nextRawDiff,
          updatedAt: new Date(),
        })
        .where(inArray(schema.rfpChanges.id, [row.id]));
      await withdrawAssignmentForChange(row.id, "Dismissed as not an RFP").catch(() => {});
      if (hasDismissedTable) {
        await recordDismissedItem(
          {
            refKind: "rfp_change",
            refId: row.id,
            dismissedByUserId: authCheck.user.userId,
            dismissedByEmail: authCheck.user.email,
            sourceSection: row.needsReview ? "manual_review" : "new_rfps",
            schoolName: row.agencyName || "Direct Source",
            rfpTitle: row.rfpTitle || "",
            rfpId: row.rfpId || "",
            dueDate: row.dueDate || "",
            diffLines: buildDiffPreviewLines(row.rawDiff),
            previousChangeType: row.changeType,
            previousNeedsReview: row.needsReview,
            previousReviewStatus: row.reviewStatus,
            previousIsImportant: row.isImportant,
          },
          db
        ).catch(() => {});
      }
      await recordLabelledExample({
        source: "admin_correction",
        schoolName: row.agencyName ?? "",
        diff: (row.rawDiff ?? {}) as unknown as NormalizedDiff,
        isRfpChange: false,
        changeType: "not_relevant",
        rfpTitle: row.rfpTitle ?? "",
        rfpNumber: row.rfpId ?? "",
        dueDate: row.dueDate ?? "",
      });
      updatedIds.push(row.id);
    }
    return NextResponse.json({ updatedCount: updatedIds.length, ids: updatedIds });
  }

  if (
    parsed.data.action === "restore" ||
    parsed.data.action === "restore_undo_snapshots" ||
    parsed.data.action === "promote_new_rfp"
  ) {
    const queryCond =
      parsed.data.action === "restore_undo_snapshots"
        ? and(
            eq(schema.rfpChanges.changeType, "not_relevant"),
            sql`${schema.rfpChanges.rawDiff} ? '_undoSnapshot'`,
            whereCond ?? sql`true`
          )
        : whereCond;

    const rows = await db
      .select({
        id: schema.rfpChanges.id,
        rfpRowId: schema.rfpChanges.rfpRowId,
        rawDiff: schema.rfpChanges.rawDiff,
        summary: schema.rfpChanges.summary,
      })
      .from(schema.rfpChanges)
      .where(queryCond)
      .orderBy(desc(schema.rfpChanges.updatedAt))
      .limit(200);

    const restoredIds: number[] = [];
    const assignableIds: number[] = [];
    const manualReviewRestoreIds: number[] = [];

    for (const row of rows) {
      const raw = { ...(row.rawDiff ?? {}) } as Record<string, unknown>;
      const snap = (raw._undoSnapshot ?? {}) as {
        changeType?: string;
        needsReview?: boolean;
        reviewStatus?: string;
        isImportant?: boolean;
      };
      delete raw._undoSnapshot;

      const nextChangeType =
        parsed.data.action === "promote_new_rfp"
          ? "new_rfp"
          : snap.changeType || "other";
      const nextNeedsReview =
        parsed.data.action === "promote_new_rfp"
          ? false
          : snap.needsReview ?? true;
      const nextReviewStatus =
        parsed.data.action === "promote_new_rfp"
          ? "reviewed"
          : snap.reviewStatus || "new";
      const nextIsImportant =
        parsed.data.action === "promote_new_rfp"
          ? true
          : snap.isImportant ?? false;

      await db
        .update(schema.rfpChanges)
        .set({
          changeType: nextChangeType,
          needsReview: nextNeedsReview,
          reviewStatus: nextReviewStatus,
          isImportant: nextIsImportant,
          adminCorrected: true,
          needsReclassify: false,
          rawDiff: raw,
          ...(parsed.data.action === "promote_new_rfp" && !row.summary
            ? { summary: "Confirmed as New RFP from Filtered Reports." }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.rfpChanges.id, row.id));

      if (parsed.data.action === "promote_new_rfp" && row.rfpRowId && schema.rfps) {
        await Promise.resolve(
          db
            .update(schema.rfps)
            .set({ status: "open", lastSeenAt: new Date() })
            .where(
              and(
                eq(schema.rfps.id, row.rfpRowId),
                inArray(schema.rfps.status, ["closed", "awarded", "cancelled", "canceled"])
              )
            )
        ).catch(() => {});
      }

      restoredIds.push(row.id);
      if (
        !nextNeedsReview &&
        (DEFAULT_VISIBLE_CHANGE_TYPES as readonly string[]).includes(nextChangeType)
      ) {
        assignableIds.push(row.id);
      } else if (nextNeedsReview) {
        manualReviewRestoreIds.push(row.id);
      }
    }

    if (restoredIds.length > 0 && (await detectDismissedRecordsTable(db))) {
      for (const rid of restoredIds) {
        await resolveDismissedItemByRef(
          {
            refKind: "rfp_change",
            refId: rid,
            status: "restored",
            resolvedByUserId: authCheck.user.userId,
          },
          db
        ).catch(() => {});
      }
    }

    const { restoredAssignments, assignmentInfo } = await reactivateAndAssignRestoredChanges(
      assignableIds,
      manualReviewRestoreIds,
      authCheck.user.userId
    );

    return NextResponse.json({
      updatedCount: restoredIds.length,
      ids: restoredIds,
      restoredAssignments,
      assignmentInfo,
    });
  }

  const updated = await db
    .update(schema.rfpChanges)
    .set({
      reviewStatus: parsed.data.reviewStatus,
      needsReview: parsed.data.reviewStatus === "reviewed" ? false : undefined,
      updatedAt: new Date(),
    })
    .where(whereCond)
    .returning({ id: schema.rfpChanges.id });

  if (parsed.data.reviewStatus === "reviewed" && updated.length > 0 && schema.checkLedger) {
    try {
      for (const u of updated) {
        await Promise.resolve(
          db
            .update(schema.checkLedger)
            .set({ outcomeDetail: "rfp_changes_saved", updatedAt: new Date() })
            .where(
              and(
                eq(schema.checkLedger.outcomeDetail, "needs_review"),
                sql`${schema.checkLedger.linkedChangeIds} @> ${JSON.stringify([u.id])}::jsonb`
              )
            )
        ).catch(() => {});
      }
    } catch {
      // Non-fatal in minimal test mocks
    }
  }

  return NextResponse.json({ updatedCount: updated.length });
}
