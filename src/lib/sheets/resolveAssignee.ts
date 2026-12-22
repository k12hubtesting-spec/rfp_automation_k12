import { and, asc, desc, eq, inArray, notInArray, or } from "drizzle-orm";
import { getDb, schema } from "@/db";

export interface AssigneeCandidate {
  id?: number;
  name: string;
  tabName?: string | null;
  userId?: number | null;
}

const globalForAssignees = globalThis as unknown as {
  __cachedAssignees?: { loadedAt: number; rows: Array<{ id: number; name: string; tabName: string; userId: number | null }> } | null;
  __inFlightAssignees?: Promise<Array<{ id: number; name: string; tabName: string; userId: number | null }>> | null;
};
const ASSIGNEES_TTL_MS = 30_000;

export function invalidateAssigneesCache(): void {
  globalForAssignees.__cachedAssignees = null;
  globalForAssignees.__inFlightAssignees = null;
}

export async function loadActiveAssigneesCached(): Promise<
  Array<{ id: number; name: string; tabName: string; userId: number | null }>
> {
  if (
    process.env.NODE_ENV !== "test" &&
    globalForAssignees.__cachedAssignees &&
    Date.now() - globalForAssignees.__cachedAssignees.loadedAt < ASSIGNEES_TTL_MS
  ) {
    return globalForAssignees.__cachedAssignees.rows;
  }
  if (process.env.NODE_ENV !== "test" && globalForAssignees.__inFlightAssignees) {
    return globalForAssignees.__inFlightAssignees;
  }
  const load = (async () => {
    try {
      const db = getDb();
      if (!schema.assignmentAssignees) return [];
      const rawRows = await db
        .select({
          id: schema.assignmentAssignees.id,
          name: schema.assignmentAssignees.name,
          tabName: schema.assignmentAssignees.tabName,
          userId: schema.assignmentAssignees.userId,
        })
        .from(schema.assignmentAssignees)
        .where(eq(schema.assignmentAssignees.isActive, true))
        .orderBy(asc(schema.assignmentAssignees.sortOrder), asc(schema.assignmentAssignees.id));
      const userIds = rawRows.map((r) => r.userId).filter((uid): uid is number => uid != null && uid > 0);
      const disabledUserIds = new Set<number>();
      if (userIds.length > 0 && "users" in schema && schema.users) {
        const userRows = await Promise.resolve(
          db
            .select({ id: schema.users.id, isActive: schema.users.isActive })
            .from(schema.users)
            .where(inArray(schema.users.id, userIds))
        ).catch(() => []);
        for (const u of userRows) {
          if (u && u.isActive === false && u.id != null) {
            disabledUserIds.add(u.id);
          }
        }
      }
      const rows = rawRows.filter((r) => r.userId == null || !disabledUserIds.has(r.userId));
      if (process.env.NODE_ENV !== "test") {
        globalForAssignees.__cachedAssignees = { loadedAt: Date.now(), rows };
      }
      return rows;
    } catch {
      return [];
    } finally {
      globalForAssignees.__inFlightAssignees = null;
    }
  })();
  if (process.env.NODE_ENV !== "test") {
    globalForAssignees.__inFlightAssignees = load;
  }
  return load;
}

export function resolveMemberAssigneeDetails(
  assignees: AssigneeCandidate[],
  user: { userId: number; email?: string | null; firstName?: string | null }
): { assigneeId: number | null; assigneeName: string | null; tabName: string | null; candidateNames: string[] } {
  const byUserId = assignees.find((a) => a.userId === user.userId);
  const emailPrefix = (user.email ?? "").split("@")[0].toLowerCase();
  const firstToken = emailPrefix.split(/[._-]/)[0] ?? "";
  const firstNameNorm = (user.firstName ?? "").trim().toLowerCase();

  const matched =
    byUserId ??
    assignees.find((a) => {
      const nm = a.name.trim().toLowerCase();
      const tb = (a.tabName ?? "").trim().toLowerCase();
      return (
        (firstNameNorm && (nm === firstNameNorm || tb === firstNameNorm)) ||
        (emailPrefix && (nm === emailPrefix || tb === emailPrefix)) ||
        (firstToken && (nm === firstToken || tb === firstToken))
      );
    });

  if (!matched) {
    return { assigneeId: null, assigneeName: null, tabName: null, candidateNames: [] };
  }

  const candidateNames = Array.from(
    new Set(
      [matched.name, matched.tabName ?? ""]
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    )
  );

  return {
    assigneeId: matched.id ?? null,
    assigneeName: matched.name,
    tabName: matched.tabName ?? null,
    candidateNames,
  };
}

export function resolveAssigneeNameForUser(
  assignees: AssigneeCandidate[],
  user: { userId: number; email?: string | null; firstName?: string | null }
): string | null {
  return resolveMemberAssigneeDetails(assignees, user).assigneeName;
}

export async function lookupUserAssigneeName(user: {
  userId: number;
  email?: string | null;
  firstName?: string | null;
}): Promise<{ assigneeName: string | null; hasAssigneesConfigured: boolean }> {
  try {
    const assignees = await loadActiveAssigneesCached();
    return {
      assigneeName: resolveAssigneeNameForUser(assignees, user),
      hasAssigneesConfigured: assignees.length > 0,
    };
  } catch {
    return { assigneeName: null, hasAssigneesConfigured: false };
  }
}

export async function isChangeAssignedToUser(params: {
  changeId: number;
  rfpRowId?: number | null;
  userId: number;
  email?: string | null;
  firstName?: string | null;
}): Promise<boolean> {
  try {
    const db = getDb();
    if (!schema.rfpAssignments) return false;
    const assignees = await loadActiveAssigneesCached();
    if (assignees.length === 0) return false;
    const member = resolveMemberAssigneeDetails(assignees, {
      userId: params.userId,
      email: params.email,
      firstName: params.firstName,
    });
    if (member.assigneeId == null && member.candidateNames.length === 0) {
      return false;
    }

    const matchCond =
      params.rfpRowId != null
        ? or(
            eq(schema.rfpAssignments.rfpChangeId, params.changeId),
            eq(schema.rfpAssignments.rfpRowId, params.rfpRowId)
          )
        : eq(schema.rfpAssignments.rfpChangeId, params.changeId);

    const rows = await Promise.resolve(
      db
        .select({
          assigneeId: schema.rfpAssignments.assigneeId,
          assigneeName: schema.rfpAssignments.assigneeName,
          tabName: schema.rfpAssignments.tabName,
        })
        .from(schema.rfpAssignments)
        .where(
          and(
            matchCond,
            notInArray(schema.rfpAssignments.status, ["withdrawn", "reassigned"])
          )
        )
        .limit(10)
    ).catch(() => []);

    return rows.some((r) => {
      if (member.assigneeId != null && r.assigneeId === member.assigneeId) return true;
      const aName = (r.assigneeName ?? "").trim().toLowerCase();
      const tName = (r.tabName ?? "").trim().toLowerCase();
      return Boolean(
        (aName && member.candidateNames.includes(aName)) ||
          (tName && member.candidateNames.includes(tName))
      );
    });
  } catch {
    return false;
  }
}

export async function lookupAssigneeNameForChange(
  changeId: number,
  rfpRowId: number | null | undefined
): Promise<string> {
  try {
    const db = getDb();
    const matchCond =
      rfpRowId != null
        ? or(
            eq(schema.rfpAssignments.rfpChangeId, changeId),
            eq(schema.rfpAssignments.rfpRowId, rfpRowId)
          )
        : eq(schema.rfpAssignments.rfpChangeId, changeId);

    const rows = await db
      .select({
        rfpChangeId: schema.rfpAssignments.rfpChangeId,
        assigneeName: schema.rfpAssignments.assigneeName,
      })
      .from(schema.rfpAssignments)
      .where(
        and(
          matchCond,
          notInArray(schema.rfpAssignments.status, ["withdrawn", "reassigned"])
        )
      )
      .orderBy(desc(schema.rfpAssignments.assignedAt))
      .limit(10);

    const exact = rows.find((r) => r.rfpChangeId === changeId);
    return (exact ?? rows[0])?.assigneeName ?? "";
  } catch {
    return "";
  }
}
