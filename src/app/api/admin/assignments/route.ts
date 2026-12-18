import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { requireMemberOrAdminApi } from "@/lib/api-auth";
import { invalidateAssigneesCache } from "@/lib/sheets/resolveAssignee";
import {
  ensureAssignmentDefaults,
  flushPendingAssignmentsToSheet,
  getPublicBaseUrl,
  getTodayIstIso,
  isLocalhostBaseUrl,
  isSheetAssignWriteEnabled,
  reassignRfpAssignment,
  rewriteWrittenAssignmentLinksInSheet,
  sanitizeSheetError,
} from "@/lib/sheets/assign";

function getIstDaysAgoIso(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return getTodayIstIso(d);
}

export async function GET(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  await ensureAssignmentDefaults();
  const db = getDb();

  const sp = req.nextUrl.searchParams;
  const rawPage = Number(sp.get("page") || "1");
  const rawLimit = Number(sp.get("limit") || "25");
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, Math.floor(rawLimit))) : 25;
  const offset = (page - 1) * limit;

  const todayIst = getTodayIstIso();
  const weekAgoIst = getIstDaysAgoIso(6);
  const visibleAssignmentCond = and(
    eq(schema.rfpAssignments.isTest, false),
    ne(schema.rfpAssignments.status, "withdrawn"),
    ne(schema.rfpAssignments.status, "web_only")
  );

  const [
    [settings],
    assignees,
    adminUsers,
    allAssignments,
    [totalRow],
    countRows,
    effectiveWritesEnabled,
  ] = await Promise.all([
    db
      .select()
      .from(schema.assignmentSettings)
      .where(eq(schema.assignmentSettings.id, 1))
      .limit(1),
    db
      .select({
        id: schema.assignmentAssignees.id,
        name: schema.assignmentAssignees.name,
        tabName: schema.assignmentAssignees.tabName,
        userId: schema.assignmentAssignees.userId,
        userEmail: schema.users.email,
        sortOrder: schema.assignmentAssignees.sortOrder,
        isActive: schema.assignmentAssignees.isActive,
      })
      .from(schema.assignmentAssignees)
      .leftJoin(schema.users, eq(schema.assignmentAssignees.userId, schema.users.id))
      .orderBy(asc(schema.assignmentAssignees.sortOrder), asc(schema.assignmentAssignees.id)),
    db
      .select({ id: schema.users.id, email: schema.users.email })
      .from(schema.users)
      .where(eq(schema.users.isActive, true))
      .orderBy(asc(schema.users.email)),
    db
      .select()
      .from(schema.rfpAssignments)
      .where(visibleAssignmentCond)
      .orderBy(desc(schema.rfpAssignments.assignedAt), desc(schema.rfpAssignments.id))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.rfpAssignments)
      .where(visibleAssignmentCond),
    db
      .select({
        assigneeId: schema.rfpAssignments.assigneeId,
        status: schema.rfpAssignments.status,
        total: sql<number>`count(*)::int`,
        todayCount: sql<number>`count(*) FILTER (WHERE ${schema.rfpAssignments.assignedDateIst} = ${todayIst})::int`,
        weekCount: sql<number>`count(*) FILTER (WHERE ${schema.rfpAssignments.assignedDateIst} >= ${weekAgoIst})::int`,
      })
      .from(schema.rfpAssignments)
      .where(and(eq(schema.rfpAssignments.isTest, false), ne(schema.rfpAssignments.status, "web_only")))
      .groupBy(schema.rfpAssignments.assigneeId, schema.rfpAssignments.status),
    isSheetAssignWriteEnabled(),
  ]);

  const statusCounts = {
    pendingWrite: 0,
    written: 0,
    failed: 0,
    withdrawn: 0,
    reassigned: 0,
  };
  const todayByAssignee = new Map<number, number>();
  const weekByAssignee = new Map<number, number>();

  for (const r of countRows) {
    const cnt = r.total ?? 0;
    if (r.status === "pending_write") statusCounts.pendingWrite += cnt;
    else if (r.status === "written") statusCounts.written += cnt;
    else if (r.status === "failed") statusCounts.failed += cnt;
    else if (r.status === "withdrawn") statusCounts.withdrawn += cnt;
    else if (r.status === "reassigned") statusCounts.reassigned += cnt;

    if (r.status !== "withdrawn" && r.status !== "reassigned") {
      if (r.todayCount) {
        todayByAssignee.set(r.assigneeId, (todayByAssignee.get(r.assigneeId) ?? 0) + r.todayCount);
      }
      if (r.weekCount) {
        weekByAssignee.set(r.assigneeId, (weekByAssignee.get(r.assigneeId) ?? 0) + r.weekCount);
      }
    }
  }

  const activeAssignees = assignees.filter((a) => a.isActive);
  let nextAssigneeName: string | null = null;
  if (activeAssignees.length > 0) {
    const lastIdx = settings?.lastAssignedAssigneeId
      ? activeAssignees.findIndex((a) => a.id === settings.lastAssignedAssigneeId)
      : -1;
    const nextIdx = lastIdx >= 0 ? (lastIdx + 1) % activeAssignees.length : 0;
    nextAssigneeName = activeAssignees[nextIdx]?.name ?? null;
  }

  return NextResponse.json({
    settings: {
      writesEnabled: settings?.writesEnabled ?? false,
      effectiveWritesEnabled,
      startFrom: settings?.startFrom?.toISOString() ?? new Date().toISOString(),
      lastAssignedAssigneeId: settings?.lastAssignedAssigneeId ?? null,
      nextAssigneeName,
      lastError: settings?.lastError ?? "",
      lastErrorAt: settings?.lastErrorAt?.toISOString() ?? null,
      publicBaseUrlIsLocalhost: isLocalhostBaseUrl(getPublicBaseUrl(req.nextUrl.origin)),
    },
    assignees: assignees.map((a) => ({
      ...a,
      todayCount: todayByAssignee.get(a.id) ?? 0,
      weekCount: weekByAssignee.get(a.id) ?? 0,
    })),
    adminUsers,
    counts: statusCounts,
    pagination: {
      page,
      limit,
      total: totalRow?.count ?? 0,
      totalPages: Math.max(1, Math.ceil((totalRow?.count ?? 0) / limit)),
    },
    assignments: allAssignments.map((a) => ({
      id: a.id,
      rfpChangeId: a.rfpChangeId,
      assigneeId: a.assigneeId,
      assigneeName: a.assigneeName,
      tabName: a.tabName,
      assignedDateIst: a.assignedDateIst,
      dateHeader: a.dateHeader,
      schoolName: a.schoolName,
      rfpNumber: a.rfpNumber,
      rfpTitle: a.rfpTitle,
      status: a.status,
      sheetRowNumber: a.sheetRowNumber,
      sheetIndex: a.sheetIndex,
      lastError: a.lastError,
      assignedAt: a.assignedAt.toISOString(),
      writtenAt: a.writtenAt?.toISOString() ?? null,
    })),
  });
}

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_settings"),
    writesEnabled: z.boolean().optional(),
    startFrom: z.string().optional(),
  }),
  z.object({
    action: z.literal("reset_order"),
  }),
  z.object({
    action: z.literal("update_assignee"),
    id: z.number().int().positive(),
    name: z.string().trim().min(1).max(64).optional(),
    tabName: z.string().trim().min(1).max(64).optional(),
    userId: z.number().int().positive().nullable().optional(),
    sortOrder: z.number().int().min(1).max(100).optional(),
    isActive: z.boolean().optional(),
  }),
]);

export async function PATCH(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  await ensureAssignmentDefaults();
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const db = getDb();
  const data = parsed.data;

  if (data.action === "update_settings") {
    const updates: Partial<typeof schema.assignmentSettings.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (data.writesEnabled !== undefined) {
      updates.writesEnabled = data.writesEnabled;
      if (data.writesEnabled && data.startFrom === undefined) {
        const [cur] = await db
          .select({ writesEnabled: schema.assignmentSettings.writesEnabled })
          .from(schema.assignmentSettings)
          .where(eq(schema.assignmentSettings.id, 1))
          .limit(1);
        if (!cur?.writesEnabled) {
          updates.startFrom = new Date();
        }
      }
    }
    if (data.startFrom !== undefined) {
      const d = new Date(data.startFrom);
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json({ error: "Invalid startFrom timestamp" }, { status: 400 });
      }
      updates.startFrom = d;
    }
    await db
      .update(schema.assignmentSettings)
      .set(updates)
      .where(eq(schema.assignmentSettings.id, 1));
    return NextResponse.json({ ok: true });
  }

  if (data.action === "reset_order") {
    await db
      .update(schema.assignmentSettings)
      .set({ lastAssignedAssigneeId: null, updatedAt: new Date() })
      .where(eq(schema.assignmentSettings.id, 1));
    return NextResponse.json({ ok: true });
  }

  if (data.action === "update_assignee") {
    if (data.isActive === true) {
      const [currentAssignee] = await db
        .select({ userId: schema.assignmentAssignees.userId })
        .from(schema.assignmentAssignees)
        .where(eq(schema.assignmentAssignees.id, data.id))
        .limit(1);
      const effectiveUserId = data.userId !== undefined ? data.userId : currentAssignee?.userId ?? null;
      if (effectiveUserId != null) {
        const [linkedUser] = await db
          .select({ isActive: schema.users.isActive })
          .from(schema.users)
          .where(eq(schema.users.id, effectiveUserId))
          .limit(1);
        if (linkedUser && linkedUser.isActive === false) {
          return NextResponse.json(
            { error: "Cannot activate assignment for a disabled user account. Enable the user first." },
            { status: 400 }
          );
        }
      }
    }

    const updates: Partial<typeof schema.assignmentAssignees.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (data.name !== undefined) updates.name = data.name;
    if (data.tabName !== undefined) updates.tabName = data.tabName;
    if (data.userId !== undefined) updates.userId = data.userId;
    if (data.sortOrder !== undefined) updates.sortOrder = data.sortOrder;
    if (data.isActive !== undefined) updates.isActive = data.isActive;

    await db
      .update(schema.assignmentAssignees)
      .set(updates)
      .where(eq(schema.assignmentAssignees.id, data.id));
    invalidateAssigneesCache();
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("retry_failed") }),
  z.object({ action: z.literal("flush_pending") }),
  z.object({ action: z.literal("rewrite_links"), onlyStale: z.boolean().optional() }),
  z.object({
    action: z.literal("reassign"),
    assignmentId: z.number().int().positive(),
    targetAssigneeId: z.number().int().positive(),
  }),
]);

export async function POST(req: NextRequest) {
  const authCheck = await requireMemberOrAdminApi(req);
  if (!authCheck.ok) return authCheck.response;

  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const data = parsed.data;
  if (data.action === "retry_failed") {
    try {
      const res = await flushPendingAssignmentsToSheet({ includeFailed: true });
      return NextResponse.json(res);
    } catch (err) {
      return NextResponse.json(
        { error: sanitizeSheetError(err) },
        { status: 500 }
      );
    }
  }
  if (data.action === "flush_pending") {
    try {
      const res = await flushPendingAssignmentsToSheet({ includeFailed: false });
      return NextResponse.json(res);
    } catch (err) {
      return NextResponse.json(
        { error: sanitizeSheetError(err) },
        { status: 500 }
      );
    }
  }
  if (data.action === "rewrite_links") {
    try {
      const res = await rewriteWrittenAssignmentLinksInSheet({
        baseUrl: req.nextUrl.origin,
        onlyStale: data.onlyStale ?? false,
      });
      return NextResponse.json(res);
    } catch (err) {
      return NextResponse.json(
        { error: sanitizeSheetError(err) },
        { status: 500 }
      );
    }
  }
  if (data.action === "reassign") {
    let created: typeof schema.rfpAssignments.$inferSelect;
    try {
      created = await reassignRfpAssignment(data.assignmentId, data.targetAssigneeId);
    } catch (err) {
      return NextResponse.json(
        { error: sanitizeSheetError(err) },
        { status: 400 }
      );
    }
    let flush;
    try {
      flush = await flushPendingAssignmentsToSheet({ includeFailed: false });
    } catch (err) {
      flush = {
        skipped: false,
        written: 0,
        failed: 1,
        positions: [],
        errors: [{ tabName: created.tabName, error: sanitizeSheetError(err) }],
      };
    }
    return NextResponse.json({ assignment: created, flush });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
