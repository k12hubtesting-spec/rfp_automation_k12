import { NextRequest, NextResponse } from "next/server";
import { and, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import {
  connectionOrSharedScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { isActionBlocked } from "@/lib/accessPolicy";
import { NormalizedDiff } from "@/lib/pagecrawl/types";

const bulkSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(200),
  action: z.enum(["review", "dismiss_not_relevant", "restore"]).default("review"),
  reviewStatus: z.enum(["new", "reviewed", "flagged"]).default("reviewed"),
});

export async function POST(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = bulkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const actionName =
    parsed.data.action === "dismiss_not_relevant"
      ? "dismiss"
      : parsed.data.action === "restore"
        ? "restore"
        : parsed.data.action;
  if (isActionBlocked(actionName, authCheck.policy, authCheck.effectiveRole)) {
    return NextResponse.json({ error: `Action "${actionName}" is blocked by access policy` }, { status: 403 });
  }

  const allowedIds = await getAllowedConnectionIds(authCheck.user);
  const scopeCond = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const whereCond = scopeCond
    ? and(inArray(schema.rfpChanges.id, parsed.data.ids), scopeCond)
    : inArray(schema.rfpChanges.id, parsed.data.ids);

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

  if (parsed.data.action === "restore") {
    const rows = await db
      .select({
        id: schema.rfpChanges.id,
        rawDiff: schema.rfpChanges.rawDiff,
      })
      .from(schema.rfpChanges)
      .where(whereCond);

    const restoredIds: number[] = [];
    for (const row of rows) {
      const raw = { ...(row.rawDiff ?? {}) } as Record<string, unknown>;
      const snap = (raw._undoSnapshot ?? {}) as {
        changeType?: string;
        needsReview?: boolean;
        reviewStatus?: string;
        isImportant?: boolean;
      };
      delete raw._undoSnapshot;

      await db
        .update(schema.rfpChanges)
        .set({
          changeType: snap.changeType || "other",
          needsReview: snap.needsReview ?? true,
          reviewStatus: snap.reviewStatus || "new",
          isImportant: snap.isImportant ?? false,
          rawDiff: raw,
          updatedAt: new Date(),
        })
        .where(inArray(schema.rfpChanges.id, [row.id]));
      restoredIds.push(row.id);
    }
    return NextResponse.json({ updatedCount: restoredIds.length, ids: restoredIds });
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

  return NextResponse.json({ updatedCount: updated.length });
}
