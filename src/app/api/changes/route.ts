import { after, NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, notInArray, or, sql, SQL } from "drizzle-orm";
import { getDb, schema, type AppDb } from "@/db";
import { withDbRetry } from "@/db/retry";
import {
  connectionOrSharedScopeCondition,
  getAllowedConnectionIds,
  requireMemberOrAdminApi,
} from "@/lib/api-auth";
import { isFieldBlocked, stripBlockedFields } from "@/lib/accessPolicy";
import { getTodayIstDateString, isDueDatePastIst } from "@/lib/dateUtils";
import { loadActiveAssigneesCached, resolveAssigneeNameForUser } from "@/lib/sheets/resolveAssignee";
import { DEFAULT_VISIBLE_CHANGE_TYPES, SHOWN_UPDATE_CHANGE_TYPES } from "@/config/classifier";
import { formatUpdateSummaryLine, isShownUpdateType } from "@/lib/pipeline/updateLabels";
import {
  drainPendingWebhooks,
  shouldProcessWebhookInline,
  syncStaleActiveSourcesIfDue,
} from "@/lib/queue/serverlessWorker";
import { ensureManualReviewBacklogAssigned, flushPendingAssignmentsToSheet } from "@/lib/sheets/assign";

export const maxDuration = 60;

let lastChangesAutoDrainAt = 0;
let lastChangesSourceCheckAt = 0;
let cachedOwnerUsers: { loadedAt: number; rows: Array<{ id: number; email: string }> } | null = null;
const OWNER_USERS_TTL_MS = 30_000;

async function loadAdminOwnerEmailsCached(activeDb: AppDb): Promise<Array<{ id: number; email: string }>> {
  if (
    process.env.NODE_ENV !== "test" &&
    cachedOwnerUsers &&
    Date.now() - cachedOwnerUsers.loadedAt < OWNER_USERS_TTL_MS
  ) {
    return cachedOwnerUsers.rows;
  }
  const rows = await activeDb
    .select({ id: schema.users.id, email: schema.users.email })
    .from(schema.users)
    .orderBy(asc(schema.users.email));
  if (process.env.NODE_ENV !== "test") {
    cachedOwnerUsers = { loadedAt: Date.now(), rows };
  }
  return rows;
}

const RFP_VISIBLE_CHANGE_TYPES = [
  "new_rfp",
  "due_date_changed",
  "status_changed",
  "addendum",
  "documents_added",
  "closed_or_awarded",
  "removed",
] as const;

const TYPE_LABELS: Record<string, string> = {
  new_rfp: "new RFP",
  due_date_changed: "due date change",
  status_changed: "status change",
  addendum: "addendum",
  documents_added: "documents added",
  closed_or_awarded: "closed/awarded",
  removed: "removed",
  other: "other",
  not_relevant: "not relevant",
};

function buildSummaryLine(
  items: Array<{ changeType: string; needsReview?: boolean }>,
  showOtherChanges = false
): string {
  if (!showOtherChanges) {
    const newCount = items.filter((i) => i.changeType === "new_rfp" && !i.needsReview).length;
    const updatedCount = items.filter((i) => isShownUpdateType(i.changeType) && !i.needsReview).length;
    const reviewCount = items.filter((i) => i.needsReview).length;
    const parts: string[] = [];
    if (newCount > 0) parts.push(`${newCount} new RFP${newCount > 1 ? "s" : ""}`);
    if (updatedCount > 0) parts.push(`${updatedCount} updated`);
    if (reviewCount > 0) parts.push(`${reviewCount} to review`);
    return parts.join(", ") || `${items.length} item${items.length > 1 ? "s" : ""}`;
  }
  const counts = new Map<string, number>();
  for (const it of items) {
    counts.set(it.changeType, (counts.get(it.changeType) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([t, n]) => {
      const lbl = TYPE_LABELS[t] ?? t;
      return `${n} ${lbl}${n > 1 && !lbl.endsWith("s") ? "s" : ""}`;
    })
    .join(", ");
}

export async function GET(req: NextRequest) {
  const tStart = Date.now();
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;
  const { user, effectiveRole, policy } = authCheck;
  const tAuth = Date.now();

  const sp = req.nextUrl.searchParams;
  const requestedOwnerId = sp.get("ownerId") ? Number(sp.get("ownerId")) : null;
  const needsReview = sp.get("needsReview");
  const isManualReviewBackfillNeeded =
    needsReview === "true" && sp.get("page") !== "0" && (!sp.get("page") || sp.get("page") === "1");
  const [allowedIds, assigneesList] = await Promise.all([
    getAllowedConnectionIds(user, requestedOwnerId, policy),
    loadActiveAssigneesCached(),
  ]);
  const scopeCond = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const from = sp.get("from");
  const to = sp.get("to");
  const school = sp.get("school");
  const type = sp.get("type");
  const status = sp.get("status");
  const source = sp.get("source");
  const educationOnly = sp.get("educationOnly") !== "false";
  const educationLevel = sp.get("educationLevel");
  const showOtherChanges = sp.get("showOtherChanges") === "true";
  const includeExisting = sp.get("includeExisting") === "true";
  const hidePastDue = sp.get("hidePastDue") !== "false";
  const includeHidden = (policy.teamWideAccess || effectiveRole === "admin") && sp.get("includeHidden") === "true";
  const important = sp.get("important");
  const hasDocuments = sp.get("hasDocuments");
  const minConfidence = sp.get("minConfidence");
  const kind = sp.get("kind"); // "new" | "updated" | "all"
  const assignee = sp.get("assignee")?.trim();
  const q = sp.get("q")?.trim();
  const sort = sp.get("sort") === "due_date" ? "due_date" : "detected_at";
  if (
    (sp.get("sort") === "due_date" && isFieldBlocked("dueDate", policy, effectiveRole)) ||
    (hasDocuments && isFieldBlocked("documents", policy, effectiveRole)) ||
    (minConfidence && isFieldBlocked("confidence", policy, effectiveRole))
  ) {
    return NextResponse.json({ error: "Requested filter or sort field is blocked by access policy" }, { status: 403 });
  }
  const order = sp.get("order") === "asc" ? "asc" : "desc";
  const rawPage = Number(sp.get("page") || "1");
  const rawLimit = Number(sp.get("limit") || "25");
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, Math.floor(rawLimit))) : 25;
  const offset = (page - 1) * limit;

  const isMemberRestricted = effectiveRole === "member" || user.role === "member";

  const currentUserAssigneeName = resolveAssigneeNameForUser(assigneesList, {
    userId: user.userId,
    email: user.email,
  });
  const effectiveAssigneeParam = isMemberRestricted
    ? currentUserAssigneeName ?? (assigneesList.length > 0 ? "__unassigned_none__" : "")
    : assignee;

  const notTestCond = or(isNull(schema.rfpChanges.schoolId), eq(schema.schools.isTest, false));
  const conditions: SQL[] = [];
  if (notTestCond) conditions.push(notTestCond);
  if (scopeCond) conditions.push(scopeCond);

  // Default view shows new_rfp + SHOWN_UPDATE_CHANGE_TYPES (plus needs_review) unless showOtherChanges or includeHidden is enabled
  if (!includeHidden && !type) {
    if (showOtherChanges) {
      const rfpOnlyCond = or(
        inArray(schema.rfpChanges.changeType, [...RFP_VISIBLE_CHANGE_TYPES]),
        eq(schema.rfpChanges.needsReview, true)
      );
      if (rfpOnlyCond) conditions.push(rfpOnlyCond);
    } else {
      const defaultOnlyCond = or(
        and(
          inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]),
          or(
            eq(schema.rfpChanges.changeType, "new_rfp"),
            isNull(schema.rfps.id),
            sql`${schema.rfps.status} NOT IN ('closed', 'awarded', 'cancelled', 'canceled')`
          )
        ),
        eq(schema.rfpChanges.needsReview, true)
      );
      if (defaultOnlyCond) conditions.push(defaultOnlyCond);
    }
  }
  if (kind === "new") {
    conditions.push(eq(schema.rfpChanges.changeType, "new_rfp"));
    conditions.push(eq(schema.rfpChanges.needsReview, false));
  } else if (kind === "updated") {
    conditions.push(inArray(schema.rfpChanges.changeType, [...SHOWN_UPDATE_CHANGE_TYPES]));
    conditions.push(eq(schema.rfpChanges.needsReview, false));
  }

  if (source) conditions.push(eq(schema.rfpChanges.sourceKey, source));
  if (educationOnly) conditions.push(eq(schema.rfpChanges.isEducation, true));
  if (educationLevel && ["k12", "higher_ed", "other"].includes(educationLevel)) {
    conditions.push(eq(schema.rfpChanges.educationLevel, educationLevel));
  }

  if (from) {
    const d = new Date(from);
    if (!Number.isNaN(d.getTime())) conditions.push(gte(schema.rfpChanges.detectedAt, d));
  }
  if (to) {
    const d = new Date(to);
    if (!Number.isNaN(d.getTime())) conditions.push(lte(schema.rfpChanges.detectedAt, d));
  }
  if (school) {
    const schoolIdNum = Number(school);
    if (Number.isInteger(schoolIdNum) && schoolIdNum > 0) {
      conditions.push(eq(schema.rfpChanges.schoolId, schoolIdNum));
    } else {
      conditions.push(ilike(schema.schools.name, `%${school}%`));
    }
  }
  if (type) conditions.push(eq(schema.rfpChanges.changeType, type));
  if (status) conditions.push(eq(schema.rfpChanges.reviewStatus, status));
  if (needsReview === "true") conditions.push(eq(schema.rfpChanges.needsReview, true));
  else if (needsReview === "false") conditions.push(eq(schema.rfpChanges.needsReview, false));
  if (hidePastDue) {
    const todayIst = getTodayIstDateString();
    const pastDueChoices = [
      isNull(schema.rfpChanges.dueDateParsed),
      eq(schema.rfpChanges.dueDateParsed, ""),
      gte(schema.rfpChanges.dueDateParsed, todayIst),
    ];
    if ("adminCorrected" in schema.rfpChanges && schema.rfpChanges.adminCorrected) {
      pastDueChoices.push(eq(schema.rfpChanges.adminCorrected, true));
    }
    const notPastDueCond = or(...pastDueChoices);
    if (notPastDueCond) conditions.push(notPastDueCond);
  }
  if (important === "true") conditions.push(eq(schema.rfpChanges.isImportant, true));
  if (hasDocuments === "true") {
    conditions.push(sql`jsonb_array_length(COALESCE(${schema.rfps.documents}, '[]'::jsonb)) > 0`);
  }
  if (minConfidence) {
    const c = Number(minConfidence);
    if (Number.isFinite(c)) conditions.push(gte(schema.rfpChanges.confidence, c));
  }
  if (effectiveAssigneeParam && effectiveAssigneeParam.toLowerCase() !== "all") {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM rfp_assignments ra
        WHERE (ra.rfp_change_id = ${schema.rfpChanges.id}
          OR (${schema.rfpChanges.rfpRowId} IS NOT NULL AND ra.rfp_row_id = ${schema.rfpChanges.rfpRowId}))
          AND ra.status NOT IN ('withdrawn', 'reassigned')
          AND lower(ra.assignee_name) = lower(${effectiveAssigneeParam})
      )`
    );
  }
  if (q) {
    const pattern = `%${q}%`;
    const searchCond = or(
      ilike(schema.schools.name, pattern),
      ilike(schema.rfpChanges.agencyName, pattern),
      ilike(schema.rfpChanges.rfpTitle, pattern),
      ilike(schema.rfpChanges.rfpId, pattern),
      ilike(schema.rfpChanges.summary, pattern)
    );
    if (searchCond) conditions.push(searchCond);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const groupKeySql = sql<string>`(COALESCE('school:' || ${schema.rfpChanges.schoolId}::text, 'agency:' || lower(COALESCE(NULLIF(${schema.rfpChanges.agencyName}, ''), 'unknown'))) || '|' || to_char(${schema.rfpChanges.detectedAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'))`;

  const groupSortCol =
    sort === "due_date"
      ? sql`MAX(${schema.rfpChanges.dueDate})`
      : sql`MAX(${schema.rfpChanges.detectedAt})`;
  const groupOrderExpr = order === "asc" ? asc(groupSortCol) : desc(groupSortCol);

  const fetchPending = async (activeDb: AppDb): Promise<{
    rows: Array<{
      id: number;
      receivedAt: Date;
      processStatus: string;
      schoolName?: string;
    }>;
    totalCount: number;
  }> => {
    if (!schema.webhookEvents) return { rows: [], totalCount: 0 };
    try {
      const pendingConds: SQL[] = [
        inArray(schema.webhookEvents.processStatus, ["pending", "processing", "paused_quota"]),
        sql`${schema.webhookEvents.receivedAt} >= NOW() - INTERVAL '48 hours'`,
        sql`(${schema.webhookEvents.headers} ? 'x-pagecrawl-signature' OR ${schema.webhookEvents.headers} ? 'X-PageCrawl-Signature' OR ${schema.webhookEvents.headers} ? 'x-reconciliation')`,
      ];
      if (allowedIds !== null) {
        if (allowedIds.length > 0) {
          pendingConds.push(inArray(schema.webhookEvents.connectionId, allowedIds));
        } else {
          pendingConds.push(sql`false`);
        }
      }
      const rows = await activeDb
        .select({
          id: schema.webhookEvents.id,
          receivedAt: schema.webhookEvents.receivedAt,
          processStatus: schema.webhookEvents.processStatus,
          schoolName: sql<string>`COALESCE(${schema.webhookEvents.parsedBody}->'page'->>'name', ${schema.webhookEvents.parsedBody}->>'title', '')`,
          totalCount: sql<number>`COUNT(*) OVER()::int`,
        })
        .from(schema.webhookEvents)
        .where(and(...pendingConds))
        .orderBy(desc(schema.webhookEvents.receivedAt))
        .limit(20);
      return {
        rows: rows.map(({ totalCount: _tc, ...rest }) => rest),
        totalCount: Number(rows[0]?.totalCount ?? rows.length),
      };
    } catch {
      return { rows: [], totalCount: 0 };
    }
  };

  try {
    let queryDurationMs = 0;
    const [pagedGroups, owners, pendingResult, [hiddenByEduRow]] = await withDbRetry((activeDb) => {
      const qStart = Date.now();
      return Promise.all([
        activeDb
          .select({
            groupKey: groupKeySql,
            totalCount: sql<number>`COUNT(*) OVER()::int`,
          })
          .from(schema.rfpChanges)
          .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
          .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
          .where(whereClause)
          .groupBy(groupKeySql)
          .orderBy(groupOrderExpr)
          .limit(limit)
          .offset(offset),
        page === 1 && user.role === "admin"
          ? loadAdminOwnerEmailsCached(activeDb)
          : Promise.resolve([] as Array<{ id: number; email: string }>),
        page === 1
          ? fetchPending(activeDb)
          : Promise.resolve({ rows: [], totalCount: 0 }),
        page === 1 && educationOnly
          ? activeDb
            .select({ count: sql<number>`count(*)::int` })
            .from(schema.rfpChanges)
            .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
            .where(
              and(
                or(isNull(schema.rfpChanges.schoolId), eq(schema.schools.isTest, false)),
                scopeCond ?? sql`true`,
                showOtherChanges
                  ? or(inArray(schema.rfpChanges.changeType, [...RFP_VISIBLE_CHANGE_TYPES]), eq(schema.rfpChanges.needsReview, true))
                  : or(inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]), eq(schema.rfpChanges.needsReview, true)),
                eq(schema.rfpChanges.isEducation, false)
              )
            )
          : Promise.resolve([{ count: 0 }]),
      ]).finally(() => {
        queryDurationMs += Date.now() - qStart;
      });
    });

    let totalGroupsCount = 0;
    if (pagedGroups.length > 0) {
      totalGroupsCount = Number(
        (pagedGroups[0] as { totalCount?: number } | undefined)?.totalCount ?? pagedGroups.length
      );
    } else if (offset > 0) {
      // Page requested is beyond the end of results; run fallback count only in that edge case
      const [fallbackCountRow] = await withDbRetry((activeDb) => {
        const qStart = Date.now();
        return activeDb
          .select({ count: sql<number>`COUNT(DISTINCT ${groupKeySql})::int` })
          .from(schema.rfpChanges)
          .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
          .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
          .where(whereClause)
          .finally(() => {
            queryDurationMs += Date.now() - qStart;
          });
      });
      totalGroupsCount = Number(fallbackCountRow?.count ?? 0);
    }

    const groupKeys = pagedGroups.map((g) => g.groupKey).filter(Boolean);
    let entries: Array<Record<string, unknown>> = [];

    if (groupKeys.length > 0) {
      // Extract exact school IDs and IST day bounds from the paged groupKeys so Postgres can use indexes cleanly
      const pagedSchoolIds: number[] = [];
      let allGroupsHaveSchoolId = true;
      let minDay = "";
      let maxDay = "";
      for (const gk of groupKeys) {
        const sep = gk.indexOf("|");
        const prefix = sep >= 0 ? gk.slice(0, sep) : gk;
        const day = sep >= 0 ? gk.slice(sep + 1) : "";
        if (prefix.startsWith("school:")) {
          const sid = Number(prefix.slice("school:".length));
          if (Number.isInteger(sid) && sid > 0) pagedSchoolIds.push(sid);
          else allGroupsHaveSchoolId = false;
        } else {
          allGroupsHaveSchoolId = false;
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
          if (!minDay || day < minDay) minDay = day;
          if (!maxDay || day > maxDay) maxDay = day;
        }
      }

      const indexHints: SQL[] = [inArray(groupKeySql, groupKeys)];
      if (allGroupsHaveSchoolId && pagedSchoolIds.length > 0) {
        indexHints.push(inArray(schema.rfpChanges.schoolId, pagedSchoolIds));
      }
      if (minDay && maxDay) {
        // ±1 day buffer around UTC ensures IST day boundaries are always included
        const minBound = new Date(Date.parse(`${minDay}T00:00:00Z`) - 24 * 3600_000);
        const maxBound = new Date(Date.parse(`${maxDay}T23:59:59Z`) + 24 * 3600_000);
        if (!Number.isNaN(minBound.getTime())) indexHints.push(gte(schema.rfpChanges.detectedAt, minBound));
        if (!Number.isNaN(maxBound.getTime())) indexHints.push(lte(schema.rfpChanges.detectedAt, maxBound));
      }

      const childCond = whereClause ? and(whereClause, ...indexHints) : and(...indexHints);

      const childRows = await withDbRetry((activeDb) => {
        const qStart = Date.now();
        const baseQuery = activeDb
          .select({
            groupKey: groupKeySql,
            dayIst: sql<string>`to_char(${schema.rfpChanges.detectedAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`,
            id: schema.rfpChanges.id,
            changeKey: schema.rfpChanges.changeKey,
            schoolId: schema.rfpChanges.schoolId,
            schoolName: sql<string>`COALESCE(${schema.schools.name}, ${schema.rfpChanges.agencyName}, 'Direct Source')`,
            schoolUrl: sql<string>`COALESCE(${schema.schools.pageUrl}, '')`,
            pagecrawlLink: sql<string>`COALESCE(${schema.schools.pagecrawlLink}, '')`,
            sourceKey: schema.rfpChanges.sourceKey,
            agencyName: schema.rfpChanges.agencyName,
            isEducation: schema.rfpChanges.isEducation,
            postedDate: schema.rfpChanges.postedDate,
            sourceNotice: schema.rfpChanges.sourceNotice,
            rfpRowId: schema.rfpChanges.rfpRowId,
            detectedAt: schema.rfpChanges.detectedAt,
            changeType: schema.rfpChanges.changeType,
            rfpTitle: schema.rfpChanges.rfpTitle,
            rfpId: schema.rfpChanges.rfpId,
            dueDate: schema.rfpChanges.dueDate,
            oldValue: schema.rfpChanges.oldValue,
            newValue: schema.rfpChanges.newValue,
            summary: schema.rfpChanges.summary,
            confidence: schema.rfpChanges.confidence,
            needsReview: schema.rfpChanges.needsReview,
            isImportant: schema.rfpChanges.isImportant,
            tags: schema.rfpChanges.tags,
            linksUnavailable: schema.rfpChanges.linksUnavailable,
            detailUrl: sql<string>`COALESCE(${schema.rfps.detailUrl}, '')`,
            documents: sql<Array<{ url: string; label: string; file_type: string }>>`COALESCE(${schema.rfps.documents}, '[]'::jsonb)`,
            reviewStatus: schema.rfpChanges.reviewStatus,
            notes: schema.rfpChanges.notes,
            rawAdded:
              needsReview === "true"
                ? sql<unknown>`CASE WHEN ${schema.rfpChanges.rawDiff} ? 'added_lines' THEN jsonb_path_query_array(${schema.rfpChanges.rawDiff}->'added_lines', '$[0 to 4]') ELSE NULL END`
                : sql<unknown>`NULL`,
            rawEdited:
              needsReview === "true"
                ? sql<unknown>`CASE WHEN ${schema.rfpChanges.rawDiff} ? 'edited_lines' THEN jsonb_path_query_array(${schema.rfpChanges.rawDiff}->'edited_lines', '$[0 to 4]') ELSE NULL END`
                : sql<unknown>`NULL`,
            rawRemoved:
              needsReview === "true"
                ? sql<unknown>`CASE WHEN ${schema.rfpChanges.rawDiff} ? 'removed_lines' THEN jsonb_path_query_array(${schema.rfpChanges.rawDiff}->'removed_lines', '$[0 to 4]') ELSE NULL END`
                : sql<unknown>`NULL`,
            ownerEmail:
              user.role === "admin"
                ? sql<string>`COALESCE(${schema.users.email}, '')`
                : sql<string>`''`,
          })
          .from(schema.rfpChanges)
          .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
          .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id));

        const joinedQuery =
          user.role === "admin"
            ? baseQuery
                .leftJoin(
                  schema.pagecrawlConnections,
                  eq(schema.rfpChanges.connectionId, schema.pagecrawlConnections.id)
                )
                .leftJoin(schema.users, eq(schema.pagecrawlConnections.ownerUserId, schema.users.id))
            : baseQuery;

        return joinedQuery
          .where(childCond)
          .orderBy(desc(schema.rfpChanges.detectedAt), desc(schema.rfpChanges.id))
          .finally(() => {
            queryDurationMs += Date.now() - qStart;
          });
      });

      // Batch-resolve active assignees in 1 query instead of N correlated subqueries
      const assigneeByChangeId = new Map<number, string>();
      const assigneeByRfpRowId = new Map<number, string>();
      if (childRows.length > 0 && schema.rfpAssignments) {
        try {
          const changeIds = childRows.map((r) => r.id);
          const rfpRowIds = Array.from(
            new Set(childRows.map((r) => r.rfpRowId).filter((v): v is number => v != null))
          );
          const assignRows = await withDbRetry((activeDb) => {
            const qStart = Date.now();
            return activeDb
              .select({
                rfpChangeId: schema.rfpAssignments.rfpChangeId,
                rfpRowId: schema.rfpAssignments.rfpRowId,
                assigneeName: schema.rfpAssignments.assigneeName,
              })
              .from(schema.rfpAssignments)
              .where(
                and(
                  notInArray(schema.rfpAssignments.status, ["withdrawn", "reassigned"]),
                  rfpRowIds.length > 0
                    ? or(
                      inArray(schema.rfpAssignments.rfpChangeId, changeIds),
                      inArray(schema.rfpAssignments.rfpRowId, rfpRowIds)
                    )
                    : inArray(schema.rfpAssignments.rfpChangeId, changeIds)
                )
              )
              .orderBy(desc(schema.rfpAssignments.assignedAt))
              .finally(() => {
                queryDurationMs += Date.now() - qStart;
              });
          });
          for (const a of assignRows) {
            if (a.rfpChangeId != null && !assigneeByChangeId.has(a.rfpChangeId)) {
              assigneeByChangeId.set(a.rfpChangeId, a.assigneeName);
            }
            if (a.rfpRowId != null && !assigneeByRfpRowId.has(a.rfpRowId)) {
              assigneeByRfpRowId.set(a.rfpRowId, a.assigneeName);
            }
          }
        } catch {
          // Non-fatal fallback
        }
      }

      const byGroup = new Map<
        string,
        Array<
          Omit<(typeof childRows)[number], "rawAdded" | "rawEdited" | "rawRemoved"> & {
            assigneeName: string;
            isPastDue: boolean;
            updateOneLiner: string;
            changedLinesPreview: string[];
          }
        >
      >();
      for (const r of childRows) {
        const pastDue = isDueDatePastIst(r.dueDate);
        const fallbackDiff = (r as { rawDiff?: { added_lines?: unknown; removed_lines?: unknown; edited_lines?: unknown } }).rawDiff;
        const addedLines = r.rawAdded ?? fallbackDiff?.added_lines;
        const editedLines = r.rawEdited ?? fallbackDiff?.edited_lines;
        const removedLines = r.rawRemoved ?? fallbackDiff?.removed_lines;
        const preview: string[] = [];
        if (Array.isArray(addedLines)) {
          for (const l of addedLines) {
            if (preview.length >= 5) break;
            const t = String(l ?? "").trim();
            if (t) preview.push(`+ ${t.slice(0, 140)}`);
          }
        }
        if (Array.isArray(editedLines) && preview.length < 5) {
          for (const e of editedLines as Array<{ old?: string; new?: string }>) {
            if (preview.length >= 5) break;
            const t = `${String(e?.old ?? "").trim()} -> ${String(e?.new ?? "").trim()}`.trim();
            if (t && t !== "->") preview.push(`~ ${t.slice(0, 140)}`);
          }
        }
        if (Array.isArray(removedLines) && preview.length < 5) {
          for (const l of removedLines) {
            if (preview.length >= 5) break;
            const t = String(l ?? "").trim();
            if (t) preview.push(`- ${t.slice(0, 140)}`);
          }
        }
        const { rawAdded: _a, rawEdited: _e, rawRemoved: _r, ...rest } = r;
        const resolvedAssignee =
          (r as { assigneeName?: string }).assigneeName ||
          assigneeByChangeId.get(r.id) ||
          (r.rfpRowId != null ? assigneeByRfpRowId.get(r.rfpRowId) : undefined) ||
          "";
        const list = byGroup.get(r.groupKey) ?? [];
        list.push({
          ...rest,
          assigneeName: resolvedAssignee,
          isPastDue: pastDue,
          updateOneLiner: formatUpdateSummaryLine(r),
          changedLinesPreview: preview.slice(0, 5),
        });
        byGroup.set(r.groupKey, list);
      }

      entries = groupKeys
        .map((gk) => {
          const items = byGroup.get(gk) ?? [];
          if (items.length === 0) return null;
          const first = items[0];
          const sources = Array.from(new Set(items.map((i) => i.sourceKey || "pagecrawl")));
          const docsCount = items.reduce((acc, i) => acc + (i.documents?.length ?? 0), 0);
          const allReviewed = items.every((i) => i.reviewStatus === "reviewed");
          const anyFlagged = items.some((i) => i.reviewStatus === "flagged");
          return {
            entryKey: gk,
            id: first.id,
            schoolId: first.schoolId,
            schoolName: first.schoolName,
            schoolUrl: first.schoolUrl,
            pagecrawlLink: first.pagecrawlLink,
            dayIst: first.dayIst,
            detectedAt: first.detectedAt,
            changeCount: items.length,
            summaryLine: buildSummaryLine(items, showOtherChanges),
            sources,
            docsCount,
            isImportant: items.some((i) => i.isImportant),
            needsReview: items.some((i) => i.needsReview),
            reviewStatus: anyFlagged ? "flagged" : allReviewed ? "reviewed" : "new",
            ownerEmail: first.ownerEmail,
            assignedTo: Array.from(new Set(items.map((i) => i.assigneeName).filter(Boolean))),
            items,
          };
        })
        .filter((e): e is NonNullable<typeof e> => e !== null);
    }

    const pendingRaw = pendingResult.rows;
    const pendingTotalCount = pendingResult.totalCount;
    const pendingEvents = pendingRaw.map((p) => ({
      id: p.id,
      schoolName: p.schoolName || `Webhook Event #${p.id}`,
      receivedAt: p.receivedAt,
      processStatus: p.processStatus,
      statusLabel: "Pending classification",
    }));

    if (includeExisting && !isMemberRestricted && page === 1 && !needsReview && (!type || type === "existing")) {
      const existingConds: SQL[] = [
        eq(schema.rfps.isBaseline, true),
        eq(schema.rfps.status, "existing"),
      ];
      const rfpScope = connectionOrSharedScopeCondition(schema.rfps.connectionId, allowedIds);
      if (rfpScope) existingConds.push(rfpScope);
      if (educationOnly) existingConds.push(eq(schema.rfps.isEducation, true));
      if (school) existingConds.push(ilike(schema.rfps.agency, `%${school}%`));
      if (hasDocuments === "true") {
        existingConds.push(
          sql`(jsonb_array_length(COALESCE(${schema.rfps.documents}, '[]'::jsonb)) > 0 OR COALESCE(${schema.rfps.detailUrl}, '') <> '')`
        );
      }
      if (q) {
        const pattern = `%${q}%`;
        existingConds.push(
          or(
            ilike(schema.rfps.agency, pattern),
            ilike(schema.rfps.title, pattern),
            ilike(schema.rfps.rfpNumber, pattern)
          )!
        );
      }
      const existingRows = await withDbRetry((activeDb) => {
        const qStart = Date.now();
        return activeDb
          .select({
            id: schema.rfps.id,
            schoolId: schema.rfps.schoolId,
            schoolName: sql<string>`COALESCE(${schema.schools.name}, ${schema.rfps.agency})`,
            schoolUrl: sql<string>`COALESCE(${schema.schools.pageUrl}, ${schema.rfps.sourcePageUrl})`,
            pagecrawlLink: sql<string>`COALESCE(${schema.schools.pagecrawlLink}, '')`,
            sourceKey: schema.rfps.sourceKey,
            rfpTitle: schema.rfps.title,
            rfpId: schema.rfps.rfpNumber,
            dueDate: schema.rfps.dueDate,
            detailUrl: schema.rfps.detailUrl,
            documents: schema.rfps.documents,
            firstSeenAt: schema.rfps.firstSeenAt,
            lastSeenAt: schema.rfps.lastSeenAt,
          })
          .from(schema.rfps)
          .leftJoin(schema.schools, eq(schema.rfps.schoolId, schema.schools.id))
          .where(and(...existingConds))
          .orderBy(desc(schema.rfps.lastSeenAt))
          .limit(100)
          .finally(() => {
            queryDurationMs += Date.now() - qStart;
          });
      });

      const bySchool = new Map<string, typeof existingRows>();
      for (const row of existingRows) {
        const gk = `existing:${row.schoolId ?? row.schoolName}`;
        const arr = bySchool.get(gk) ?? [];
        arr.push(row);
        bySchool.set(gk, arr);
      }

      for (const [gk, list] of bySchool.entries()) {
        const first = list[0];
        const docsCount = list.reduce((acc, r) => acc + (r.documents?.length ?? 0), 0);
        entries.push({
          entryKey: gk,
          id: -first.id,
          schoolId: first.schoolId,
          schoolName: first.schoolName,
          schoolUrl: first.schoolUrl,
          pagecrawlLink: first.pagecrawlLink,
          dayIst: new Date(first.firstSeenAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
          latestDetectedAt: first.lastSeenAt,
          summaryLine: `${list.length} existing RFP${list.length > 1 ? "s" : ""}`,
          itemCount: list.length,
          sources: Array.from(new Set(list.map((r) => r.sourceKey || "pagecrawl"))),
          docsCount,
          allReviewed: true,
          anyFlagged: false,
          items: list.map((r) => ({
            id: -r.id,
            schoolId: r.schoolId,
            schoolName: r.schoolName,
            schoolUrl: r.schoolUrl,
            pagecrawlLink: r.pagecrawlLink,
            sourceKey: r.sourceKey,
            agencyName: r.schoolName,
            educationLevel: "other",
            rfpRowId: r.id,
            sourceNotice: "existing baseline listing",
            groupKey: gk,
            dayIst: new Date(r.firstSeenAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
            detectedAt: r.firstSeenAt,
            changeType: "existing",
            rfpTitle: r.rfpTitle,
            rfpId: r.rfpId,
            dueDate: r.dueDate,
            oldValue: "",
            newValue: "",
            summary: "Existing RFP tracked on school page",
            confidence: 1,
            needsReview: false,
            isImportant: false,
            tags: [],
            linksUnavailable: false,
            detailUrl: r.detailUrl || "",
            documents: r.documents ?? [],
            reviewStatus: "reviewed",
            notes: "",
            ownerEmail: "",
            isPastDue: isDueDatePastIst(r.dueDate),
            updateOneLiner: "",
            changedLinesPreview: [],
          })),
        });
      }
    }

    const needsMoreManualBackfill = isManualReviewBackfillNeeded;
    if (shouldProcessWebhookInline() || needsMoreManualBackfill) {
      const shouldDrainPending =
        shouldProcessWebhookInline() && pendingTotalCount > 0 && Date.now() - lastChangesAutoDrainAt > 15_000;
      const shouldCheckSources =
        shouldProcessWebhookInline() && pendingTotalCount === 0 && Date.now() - lastChangesSourceCheckAt > 120_000;

      if (shouldDrainPending || shouldCheckSources || needsMoreManualBackfill) {
        if (shouldDrainPending) lastChangesAutoDrainAt = Date.now();
        if (shouldCheckSources) lastChangesSourceCheckAt = Date.now();
        const origin = req.nextUrl.origin;
        try {
          after(async () => {
            try {
              if (needsMoreManualBackfill) {
                await ensureManualReviewBacklogAssigned({ limit: 200 }).catch(() => 0);
              }
              if (shouldDrainPending) {
                await drainPendingWebhooks({
                  maxEvents: 25,
                  timeBudgetMs: 38_000,
                  chainOrigin: origin,
                });
                await flushPendingAssignmentsToSheet({ includeFailed: false }).catch(() => null);
              }
              if (shouldCheckSources) {
                await syncStaleActiveSourcesIfDue({ staleAfterMinutes: 10, maxRequests: 12 });
              }
            } catch (err) {
              console.error("[changes] Background sync/drain failed:", err);
            }
          });
        } catch {
          // Outside Next.js request scope (e.g. unit tests)
        }
      }
    }

    const tDone = Date.now();
    const authMs = tAuth - tStart;
    const totalMs = tDone - tStart;
    const queryMs = Math.min(queryDurationMs, Math.max(0, totalMs - authMs));
    const transformMs = Math.max(0, totalMs - authMs - queryMs);

    if (process.env.NODE_ENV !== "test" && totalMs > 500) {
      console.info(
        `[api/changes] page=${page} needsReview=${needsReview ?? "all"} total=${totalGroupsCount} auth=${authMs}ms query=${queryMs}ms transform=${transformMs}ms total=${totalMs}ms`
      );
    }

    return NextResponse.json(
      {
        items: stripBlockedFields(entries, policy, effectiveRole),
        pendingEvents,
        pendingTotalCount,
        hiddenByFilterCount: hiddenByEduRow?.count ?? 0,
        total: totalGroupsCount,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalGroupsCount / limit)),
        role: user.role,
        owners,
        assignees: isMemberRestricted ? [] : assigneesList,
        currentUserAssigneeName,
      },
      {
        headers: {
          "Server-Timing": `auth;dur=${authMs},query;dur=${queryMs},transform;dur=${transformMs},total;dur=${totalMs}`,
        },
      }
    );
  } catch (err) {
    console.error("[changes GET] Failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load RFP changes" },
      { status: 500 }
    );
  }
}
