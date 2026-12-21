import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import {
  connectionOrSharedScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { isActionBlocked, stripBlockedFields } from "@/lib/accessPolicy";

import { CHANGE_TYPES, DEFAULT_VISIBLE_CHANGE_TYPES } from "@/config/classifier";
import { getTodayIstDateString, isDueDatePastIst, parseDueDateToIso } from "@/lib/dateUtils";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { trimRfpDetailsText, trimRawDiffContext } from "@/lib/pagecrawl/trimDiffContext";
import { deriveFilterReason, describeMatchedChangeLocation } from "@/lib/pipeline/filterReason";
import {
  isChangeAssignedToUser,
  lookupAssigneeNameForChange,
  lookupUserAssigneeName,
} from "@/lib/sheets/resolveAssignee";
import {
  buildDiffPreviewLines,
  detectDismissedRecordsTable,
  recordDismissedItem,
  resolveDismissedItemByRef,
} from "@/lib/dismissed/service";
import { isSchoolAccessibleToMember } from "@/lib/workspace/urlScope";

const patchSchema = z.object({
  reviewStatus: z.enum(["new", "reviewed", "flagged"]).optional(),
  notes: z.string().max(5000).optional(),
  needsReview: z.boolean().optional(),
  changeType: z.enum(CHANGE_TYPES).optional(),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const tStart = Date.now();
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;
  const tAuth = Date.now();

  const { id } = await context.params;
  const changeId = Number(id);
  if (!Number.isInteger(changeId) || changeId <= 0) {
    return NextResponse.json({ error: "Invalid change ID" }, { status: 400 });
  }

  const allowedIds = await getAllowedConnectionIds(authCheck.user, null, authCheck.policy);
  const scopeCond = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const whereCond = scopeCond
    ? and(eq(schema.rfpChanges.id, changeId), scopeCond)
    : eq(schema.rfpChanges.id, changeId);

  const tBeforeRow = Date.now();
  const db = getDb();
  const selectFields = {
    change: schema.rfpChanges,
    school: {
      id: schema.schools.id,
      name: schema.schools.name,
      pageUrl: schema.schools.pageUrl,
      pagecrawlLink: schema.schools.pagecrawlLink,
      labels: schema.schools.labels,
    },
    rfp: {
      id: schema.rfps.id,
      detailUrl: schema.rfps.detailUrl,
      documents: schema.rfps.documents,
      linksFound: schema.rfps.linksFound,
      status: schema.rfps.status,
      agency: schema.rfps.agency,
      postedDate: schema.rfps.postedDate,
      sourceNotice: schema.rfps.sourceNotice,
      sourcePageUrl: schema.rfps.sourcePageUrl,
    },
  };

  let [row] = await db
    .select(selectFields)
    .from(schema.rfpChanges)
    .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
    .where(whereCond)
    .limit(1);

  const isMemberRestricted = authCheck.effectiveRole === "member" || authCheck.user.role === "member";
  if (!row && scopeCond && isMemberRestricted) {
    const [unscopedRow] = await db
      .select(selectFields)
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
      .where(eq(schema.rfpChanges.id, changeId))
      .limit(1);
    if (
      unscopedRow &&
      (await isChangeAssignedToUser({
        changeId,
        rfpRowId: unscopedRow.change.rfpRowId,
        userId: authCheck.user.userId,
        email: authCheck.user.email,
      }))
    ) {
      row = unscopedRow;
    }
  }
  const tRow = Date.now();

  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const [updateHistory, assigneeName, memberAssigneeInfo, assignedDirectMatch] = await Promise.all([
    row.change.rfpRowId
      ? db
          .select({
            id: schema.rfpChanges.id,
            detectedAt: schema.rfpChanges.detectedAt,
            changeType: schema.rfpChanges.changeType,
            oldValue: schema.rfpChanges.oldValue,
            newValue: schema.rfpChanges.newValue,
            dueDate: schema.rfpChanges.dueDate,
            summary: schema.rfpChanges.summary,
            sourceNotice: schema.rfpChanges.sourceNotice,
          })
          .from(schema.rfpChanges)
          .where(eq(schema.rfpChanges.rfpRowId, row.change.rfpRowId))
          .orderBy(asc(schema.rfpChanges.detectedAt), asc(schema.rfpChanges.id))
      : Promise.resolve([]),
    lookupAssigneeNameForChange(row.change.id, row.change.rfpRowId),
    isMemberRestricted ? lookupUserAssigneeName(authCheck.user) : Promise.resolve(null),
    isMemberRestricted
      ? isChangeAssignedToUser({
          changeId: row.change.id,
          rfpRowId: row.change.rfpRowId,
          userId: authCheck.user.userId,
          email: authCheck.user.email,
        })
      : Promise.resolve(false),
  ]);
  const isFilteredOrPastDue =
    ["not_relevant", "filtered_noise"].includes(row.change.changeType) ||
    (!row.change.needsReview &&
      !(DEFAULT_VISIBLE_CHANGE_TYPES as readonly string[]).includes(row.change.changeType)) ||
    isDueDatePastIst(row.change.dueDate);
  if (isMemberRestricted && !isFilteredOrPastDue && memberAssigneeInfo) {
    const { assigneeName: memberAssignee, hasAssigneesConfigured } = memberAssigneeInfo;
    if (hasAssigneesConfigured) {
      const nameMatches = Boolean(
        memberAssignee &&
          assigneeName &&
          assigneeName.toLowerCase() === memberAssignee.toLowerCase()
      );
      if (!nameMatches && !assignedDirectMatch) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
    }
  }
  if (isMemberRestricted && isFilteredOrPastDue) {
    const ownAssigned =
      assignedDirectMatch ||
      (Boolean(memberAssigneeInfo?.assigneeName && assigneeName) &&
        assigneeName.toLowerCase() === memberAssigneeInfo!.assigneeName!.toLowerCase());
    if (!ownAssigned) {
      const canAccessUrl = await isSchoolAccessibleToMember(
        db,
        authCheck.user.userId,
        row.change.schoolId
      );
      if (!canAccessUrl) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
    }
  }

  let duplicateTags: string[] = [];
  let duplicateFilterNote = "";
  let duplicateMatch:
    | {
        matchedChangeId: number | null;
        matchedTitle: string;
        matchedNumber: string;
        matchedLocation: string;
        matchedDetectedAt: string;
        similarity: number;
      }
    | undefined;
  if (schema.possibleDuplicates && row.change.rfpRowId) {
    try {
      const [dupRow] = await db
        .select()
        .from(schema.possibleDuplicates)
        .where(
          and(
            inArray(schema.possibleDuplicates.status, ["pending", "merged"]),
            or(
              eq(schema.possibleDuplicates.rfpIdB, row.change.rfpRowId),
              eq(schema.possibleDuplicates.rfpIdA, row.change.rfpRowId)
            )
          )
        )
        .limit(1);
      if (dupRow) {
        duplicateTags = ["duplicate"];
        const otherId =
          dupRow.rfpIdB === row.change.rfpRowId ? dupRow.rfpIdA : dupRow.rfpIdB;
        const [[otherRfp], [otherChange]] = await Promise.all([
          db
            .select({ title: schema.rfps.title, rfpNumber: schema.rfps.rfpNumber })
            .from(schema.rfps)
            .where(eq(schema.rfps.id, otherId))
            .limit(1),
          db
            .select({
              id: schema.rfpChanges.id,
              changeType: schema.rfpChanges.changeType,
              needsReview: schema.rfpChanges.needsReview,
              dueDateParsed: schema.rfpChanges.dueDateParsed,
              detectedAt: schema.rfpChanges.detectedAt,
            })
            .from(schema.rfpChanges)
            .where(eq(schema.rfpChanges.rfpRowId, otherId))
            .orderBy(desc(schema.rfpChanges.detectedAt), desc(schema.rfpChanges.id))
            .limit(1),
        ]);
        const todayIst = getTodayIstDateString();
        const loc = otherChange
          ? describeMatchedChangeLocation(otherChange, todayIst, DEFAULT_VISIBLE_CHANGE_TYPES)
          : "Tracked RFPs Archive";
        if (otherRfp && dupRow.rfpIdB === row.change.rfpRowId) {
          const pct = Math.round(dupRow.similarity * 100);
          duplicateFilterNote = `Duplicate of "${otherRfp.title || otherRfp.rfpNumber || "Existing RFP"}"${otherRfp.rfpNumber ? ` (${otherRfp.rfpNumber})` : ""} — ${pct}% match (${dupRow.reason}) · currently in ${loc}`;
        }
        duplicateMatch = {
          matchedChangeId: otherChange?.id ?? null,
          matchedTitle: otherRfp?.title || otherRfp?.rfpNumber || "Existing RFP",
          matchedNumber: otherRfp?.rfpNumber || "",
          matchedLocation: loc,
          matchedDetectedAt:
            otherChange?.detectedAt instanceof Date
              ? otherChange.detectedAt.toISOString()
              : otherChange?.detectedAt
                ? String(otherChange.detectedAt)
                : "",
          similarity: dupRow.similarity,
        };
      }
    } catch {}
  }

  const mergedTags = Array.from(
    new Set([...(Array.isArray(row.change.tags) ? row.change.tags : []), ...duplicateTags])
  );

  const payload = stripBlockedFields({
    ...row.change,
    tags: mergedTags,
    ...(duplicateMatch ? { duplicateMatch } : {}),
    rfpDetails: trimRfpDetailsText(row.change.rfpDetails),
    rawDiff: trimRawDiffContext(row.change.rawDiff),
    schoolName: row.school?.name ?? row.change.agencyName ?? "Direct Source",
    schoolUrl: row.school?.pageUrl || row.rfp?.sourcePageUrl || "",
    pagecrawlLink: row.school?.pagecrawlLink ?? "",
    schoolLabels: row.school?.labels ?? [],
    detailUrl: row.rfp?.detailUrl ?? "",
    documents: row.rfp?.documents ?? [],
    linksFound: row.rfp?.linksFound ?? false,
    rfpStatus: row.rfp?.status ?? "",
    agencyName: row.change.agencyName || row.rfp?.agency || row.school?.name || "",
    postedDate: row.change.postedDate || row.rfp?.postedDate || "",
    sourceNotice: row.change.sourceNotice || row.rfp?.sourceNotice || "",
    assigneeName,
    filterReason: deriveFilterReason({
      explicitReason: duplicateFilterNote || undefined,
      changeType: row.change.changeType,
      userTrainedNotRelevant: row.change.adminCorrected && row.change.changeType === "not_relevant",
      dueDate: row.change.dueDate,
      needsReview: row.change.needsReview,
    }),
    updateHistory,
  }, authCheck.policy, authCheck.effectiveRole);

  const tDone = Date.now();
  return NextResponse.json(payload, {
    headers: {
      "Server-Timing": `auth;dur=${tAuth - tStart},db_row;dur=${tRow - tBeforeRow},db_extras;dur=${tDone - tRow},total;dur=${tDone - tStart}`,
    },
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const changeId = Number(id);
  if (!Number.isInteger(changeId) || changeId <= 0) {
    return NextResponse.json({ error: "Invalid change ID" }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  if (parsed.data.changeType && isActionBlocked("change_type", authCheck.policy, authCheck.effectiveRole)) {
    return NextResponse.json({ error: 'Action "change_type" is blocked by access policy' }, { status: 403 });
  }
  if (
    parsed.data.changeType === "not_relevant" &&
    isActionBlocked("dismiss", authCheck.policy, authCheck.effectiveRole)
  ) {
    return NextResponse.json({ error: 'Action "dismiss" is blocked by access policy' }, { status: 403 });
  }
  if (
    parsed.data.needsReview === false &&
    parsed.data.changeType !== "not_relevant" &&
    isActionBlocked("confirm", authCheck.policy, authCheck.effectiveRole)
  ) {
    return NextResponse.json({ error: 'Action "confirm" is blocked by access policy' }, { status: 403 });
  }

  const allowedIds = await getAllowedConnectionIds(authCheck.user, null, authCheck.policy);
  const scopeCond = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const whereCond = scopeCond
    ? and(eq(schema.rfpChanges.id, changeId), scopeCond)
    : eq(schema.rfpChanges.id, changeId);

  const db = getDb();
  const patchSelectFields = {
    id: schema.rfpChanges.id,
    schoolId: schema.rfpChanges.schoolId,
    rfpRowId: schema.rfpChanges.rfpRowId,
    agencyName: schema.rfpChanges.agencyName,
    changeType: schema.rfpChanges.changeType,
    dedupeSignature: schema.rfpChanges.dedupeSignature,
    changeKey: schema.rfpChanges.changeKey,
    rawDiff: schema.rfpChanges.rawDiff,
    rfpTitle: schema.rfpChanges.rfpTitle,
    rfpId: schema.rfpChanges.rfpId,
    dueDate: schema.rfpChanges.dueDate,
    summary: schema.rfpChanges.summary,
    needsReview: schema.rfpChanges.needsReview,
  };
  let [existing] = await db
    .select(patchSelectFields)
    .from(schema.rfpChanges)
    .where(whereCond)
    .limit(1);

  let effectivePatchWhere = whereCond;
  const isPatchMember = authCheck.effectiveRole === "member" || authCheck.user.role === "member";
  if (!existing && scopeCond && isPatchMember) {
    const [unscopedExisting] = await db
      .select(patchSelectFields)
      .from(schema.rfpChanges)
      .where(eq(schema.rfpChanges.id, changeId))
      .limit(1);
    if (
      unscopedExisting &&
      (await isChangeAssignedToUser({
        changeId,
        rfpRowId: unscopedExisting.rfpRowId,
        userId: authCheck.user.userId,
        email: authCheck.user.email,
      }))
    ) {
      existing = unscopedExisting;
      effectivePatchWhere = eq(schema.rfpChanges.id, changeId);
    }
  }

  if (!existing) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const updates: Partial<typeof schema.rfpChanges.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (parsed.data.reviewStatus !== undefined) updates.reviewStatus = parsed.data.reviewStatus;
  if (parsed.data.notes !== undefined) updates.notes = parsed.data.notes;
  if (parsed.data.needsReview !== undefined) updates.needsReview = parsed.data.needsReview;
  if (parsed.data.changeType !== undefined && parsed.data.changeType !== existing.changeType) {
    updates.changeType = parsed.data.changeType;
    updates.adminCorrected = true;
    updates.needsReclassify = false;
    updates.needsReview = false;
    if (parsed.data.changeType === "not_relevant") {
      updates.isImportant = false;
      const baseRaw =
        existing.rawDiff && typeof existing.rawDiff === "object"
          ? { ...(existing.rawDiff as Record<string, unknown>) }
          : {};
      if (!baseRaw._undoSnapshot) {
        baseRaw._undoSnapshot = {
          changeType: existing.changeType,
          needsReview: existing.needsReview,
        };
      }
      updates.rawDiff = baseRaw;
    } else if (parsed.data.changeType === "new_rfp") {
      updates.isImportant = true;
    }
  }

  let resolvedTitle = (existing.rfpTitle ?? "").trim();
  let resolvedId = (existing.rfpId ?? "").trim();
  let resolvedDueDate = (existing.dueDate ?? "").trim();
  const isPromotingRelevant =
    parsed.data.changeType !== undefined && parsed.data.changeType !== "not_relevant";

  if (isPromotingRelevant && (!resolvedTitle || !resolvedId || !resolvedDueDate)) {
    const raw = (existing.rawDiff ?? {}) as {
      added_lines?: unknown;
      edited_lines?: unknown;
      removed_lines?: unknown;
    };
    const diffForExtract = {
      page_id: "",
      school_name: existing.agencyName ?? "",
      page_url: "",
      pagecrawl_link: "",
      labels: [],
      detected_at: "",
      added_lines: Array.isArray(raw.added_lines) ? raw.added_lines.map(String) : [],
      removed_lines: Array.isArray(raw.removed_lines) ? raw.removed_lines.map(String) : [],
      edited_lines: Array.isArray(raw.edited_lines)
        ? (raw.edited_lines as Array<{ old?: unknown; new?: unknown }>).map((e) => ({
            old: String(e?.old ?? ""),
            new: String(e?.new ?? ""),
          }))
        : [],
      context: "",
      full_contents: "",
      previous_contents: "",
    };
    const {
      extractStructuredListingIfCertain,
      deriveReviewDisplayTitle,
      RFP_NUMBER_SIGNAL_REGEX,
      DATE_SIGNAL_REGEX,
    } = await import("@/lib/pipeline/classifier");
    const structured = extractStructuredListingIfCertain(diffForExtract)?.[0];
    const allDiffText = [
      ...diffForExtract.added_lines,
      ...diffForExtract.edited_lines.map((e) => e.new),
      ...diffForExtract.removed_lines,
    ].join(" ");
    if (!resolvedTitle) {
      resolvedTitle = (
        structured?.rfp_title ||
        deriveReviewDisplayTitle(raw, existing.summary ?? "") ||
        ""
      ).trim();
      if (resolvedTitle) {
        updates.rfpTitle = resolvedTitle;
      }
    }
    if (!resolvedId) {
      resolvedId = (
        structured?.rfp_id ||
        allDiffText.match(RFP_NUMBER_SIGNAL_REGEX)?.[0]?.trim() ||
        ""
      ).trim();
      if (resolvedId) {
        updates.rfpId = resolvedId;
      }
    }
    if (!resolvedDueDate) {
      resolvedDueDate = (
        structured?.due_date ||
        allDiffText.match(DATE_SIGNAL_REGEX)?.[0]?.trim() ||
        ""
      ).trim();
      if (resolvedDueDate) {
        updates.dueDate = resolvedDueDate;
        const parsedIso = parseDueDateToIso(resolvedDueDate);
        if (parsedIso) {
          updates.dueDateParsed = parsedIso;
        }
      }
    }
  }

  const [updated] = await db
    .update(schema.rfpChanges)
    .set(updates)
    .where(effectivePatchWhere)
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (
    parsed.data.changeType === "new_rfp" &&
    existing.rfpRowId &&
    schema.rfps
  ) {
    try {
      await Promise.resolve(
        db
          .update(schema.rfps)
          .set({ status: "open", lastSeenAt: new Date() })
          .where(
            and(
              eq(schema.rfps.id, existing.rfpRowId),
              inArray(schema.rfps.status, ["closed", "awarded", "cancelled", "canceled"])
            )
          )
      ).catch(() => {});
    } catch {
      // Non-fatal in minimal test mocks
    }
  }

  if (
    schema.checkLedger &&
    (parsed.data.changeType === "new_rfp" || (parsed.data.needsReview === false && existing.needsReview))
  ) {
    try {
      const { sql: rawSql } = await import("drizzle-orm");
      await Promise.resolve(
        db
          .update(schema.checkLedger)
          .set({ outcomeDetail: "rfp_changes_saved", updatedAt: new Date() })
          .where(
            and(
              eq(schema.checkLedger.outcomeDetail, "needs_review"),
              rawSql`${schema.checkLedger.linkedChangeIds} @> ${JSON.stringify([existing.id])}::jsonb`
            )
          )
      ).catch(() => {});
    } catch {
      // Non-fatal in minimal test mocks without checkLedger
    }
  }

  const resolvedReview =
    parsed.data.changeType !== undefined &&
    (parsed.data.changeType !== existing.changeType ||
      (existing.needsReview && parsed.data.needsReview === false));

  if (resolvedReview && parsed.data.changeType !== undefined) {
    if (parsed.data.changeType !== existing.changeType) {
      await db.insert(schema.typeCorrections).values({
        changeId: existing.id,
        schoolId: existing.schoolId,
        diffSignature: existing.dedupeSignature || existing.changeKey,
        oldType: existing.changeType,
        correctedType: parsed.data.changeType,
        correctedBy: authCheck.user.userId,
      });
    }
    const { recordLabelledExample } = await import("@/lib/dataset/labelledDataset");
    await recordLabelledExample({
      source: "admin_correction",
      schoolName: existing.agencyName ?? "",
      diff: (existing.rawDiff ?? {}) as unknown as NormalizedDiff,
      isRfpChange: parsed.data.changeType !== "not_relevant",
      changeType: parsed.data.changeType,
      rfpTitle: resolvedTitle,
      rfpNumber: resolvedId,
      dueDate: resolvedDueDate,
    });
  }

  // Assignment lifecycle: confirm as new_rfp or shown update triggers assignment; correction away withdraws
  let assignmentInfo: {
    assignedCount: number;
    assignments: Array<{ rfpChangeId: number; assigneeName: string; tabName: string; status: string }>;
    skippedReasons: string[];
    sheetWritten: number;
    sheetSkippedReason?: string;
    sheetError?: string;
  } | null = null;
  try {
    if ((DEFAULT_VISIBLE_CHANGE_TYPES as readonly string[]).includes(updated.changeType) && !updated.needsReview) {
      const { triggerAssignmentForChangesDetailed } = await import("@/lib/sheets/assignTrigger");
      const promotedToVisible = existing.needsReview || existing.changeType !== updated.changeType;
      assignmentInfo = await triggerAssignmentForChangesDetailed([updated.id], {
        respectStartFrom: false,
        preferredUserId: promotedToVisible ? authCheck.user.userId : undefined,
        flushNow: promotedToVisible,
      });
    } else if (
      parsed.data.changeType !== undefined &&
      !(DEFAULT_VISIBLE_CHANGE_TYPES as readonly string[]).includes(parsed.data.changeType)
    ) {
      const { withdrawAssignmentForChange } = await import("@/lib/sheets/assign");
      await withdrawAssignmentForChange(updated.id, `Corrected to ${parsed.data.changeType}`);
    }
  } catch (err) {
    console.warn("[assign] Non-blocking assignment update error:", err);
  }

  try {
    if (await detectDismissedRecordsTable(db)) {
      if (parsed.data.changeType === "not_relevant") {
        let schoolNameResolved = updated.agencyName || "Direct Source";
        let schoolUrl = "";
        let pagecrawlLink = "";
        if (updated.schoolId) {
          const [sc] = await db
            .select({
              name: schema.schools.name,
              pageUrl: schema.schools.pageUrl,
              pagecrawlLink: schema.schools.pagecrawlLink,
            })
            .from(schema.schools)
            .where(eq(schema.schools.id, updated.schoolId))
            .limit(1)
            .catch(() => []);
          if (sc) {
            schoolNameResolved = sc.name || schoolNameResolved;
            schoolUrl = sc.pageUrl || "";
            pagecrawlLink = sc.pagecrawlLink || "";
          }
        }
        await recordDismissedItem(
          {
            refKind: "rfp_change",
            refId: updated.id,
            dismissedByUserId: authCheck.user.userId,
            dismissedByEmail: authCheck.user.email,
            sourceSection: existing.needsReview ? "manual_review" : "new_rfps",
            connectionId: updated.connectionId ?? null,
            schoolId: updated.schoolId ?? null,
            schoolName: schoolNameResolved,
            schoolUrl,
            pagecrawlLink,
            sourceKey: updated.sourceKey || "pagecrawl",
            rfpTitle: updated.rfpTitle || "",
            rfpId: updated.rfpId || "",
            dueDate: updated.dueDate || "",
            summary: updated.summary || "",
            diffLines: buildDiffPreviewLines(updated.rawDiff, updated.oldValue, updated.newValue),
            previousChangeType: existing.changeType,
            previousNeedsReview: existing.needsReview,
            previousReviewStatus: updated.reviewStatus || "new",
            previousIsImportant: Boolean(updated.isImportant),
          },
          db
        );
      } else if (
        parsed.data.changeType === "new_rfp" ||
        (existing.changeType === "not_relevant" && parsed.data.changeType !== undefined)
      ) {
        await resolveDismissedItemByRef(
          {
            refKind: "rfp_change",
            refId: updated.id,
            status: "restored",
            resolvedByUserId: authCheck.user.userId,
          },
          db
        );
      }
    }
  } catch (err) {
    console.warn("[dismissed] Non-blocking dismissed_records sync error:", err);
  }

  return NextResponse.json({
    ...updated,
    ...(assignmentInfo ? { assignmentInfo } : {}),
  });
}
