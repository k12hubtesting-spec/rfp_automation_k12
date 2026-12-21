import { and, asc, desc, eq, inArray, notInArray, or } from "drizzle-orm";
import { getDb, schema } from "@/db";

export interface AssigneeCandidate {
  id?: number;
  name: string;
  tabName?: string | null;
  userId?: number | null;
}

let cachedAssignees: { loadedAt: number; rows: Array<{ id: number; name: string; tabName: string; userId: number | null }> } | null = null;
let inFlightAssignees: Promise<Array<{ id: number; name: string; tabName: string; userId: number | null }>> | null = null;
const ASSIGNEES_TTL_MS = 30_000;

export function invalidateAssigneesCache(): void {
  cachedAssignees = null;
  inFlightAssignees = null;
}

export async function loadActiveAssigneesCached(): Promise<
  Array<{ id: number; name: string; tabName: string; userId: number | null }>
> {
  if (
    process.env.NODE_ENV !== "test" &&
    cachedAssignees &&
    Date.now() - cachedAssignees.loadedAt < ASSIGNEES_TTL_MS
  ) {
    return cachedAssignees.rows;
  }
  if (process.env.NODE_ENV !== "test" && inFlightAssignees) {
    return inFlightAssignees;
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
        cachedAssignees = { loadedAt: Date.now(), rows };
      }
      return rows;
    } catch {
      return [];
    } finally {
      inFlightAssignees = null;
    }
  })();
  if (process.env.NODE_ENV !== "test") {
    inFlightAssignees = load;
  }
  return load;
}

export function resolveAssigneeNameForUser(
  assignees: AssigneeCandidate[],
  user: { userId: number; email?: string | null; firstName?: string | null }
): string | null {
  const byUserId = assignees.find((a) => a.userId === user.userId);
  if (byUserId) return byUserId.name;

  const emailPrefix = (user.email ?? "").split("@")[0].toLowerCase();
  const firstToken = emailPrefix.split(/[._-]/)[0] ?? "";
  const firstNameNorm = (user.firstName ?? "").trim().toLowerCase();

  const byName = assignees.find((a) => {
    const nm = a.name.trim().toLowerCase();
    const tb = (a.tabName ?? "").trim().toLowerCase();
    return (
      (firstNameNorm && (nm === firstNameNorm || tb === firstNameNorm)) ||
      (firstToken && (nm === firstToken || tb === firstToken))
    );
  });

  return byName?.name ?? null;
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

    const [row] = await db
      .select({ assigneeName: schema.rfpAssignments.assigneeName })
      .from(schema.rfpAssignments)
      .where(
        and(
          matchCond,
          notInArray(schema.rfpAssignments.status, ["withdrawn", "reassigned"])
        )
      )
      .orderBy(desc(schema.rfpAssignments.assignedAt))
      .limit(1);

    return row?.assigneeName ?? "";
  } catch {
    return "";
  }
}
