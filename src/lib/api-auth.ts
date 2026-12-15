import { NextRequest, NextResponse } from "next/server";
import { AnyColumn, eq, inArray, isNull, or, sql, SQL } from "drizzle-orm";
import { auth } from "@/auth";
import { getDb, schema } from "@/db";
import {
  AccessPolicyData,
  getAccessPolicy,
  isActionBlocked,
  isApiBlocked,
  PREVIEW_MEMBER_COOKIE,
} from "@/lib/accessPolicy";

export interface ApiSessionUser {
  userId: number;
  email: string;
  role: "admin" | "member";
}

export async function requireSessionApi(): Promise<
  { ok: true; user: ApiSessionUser } | { ok: false; response: NextResponse }
> {
  const session = await auth();
  const rawUser = session?.user as { id?: string; email?: string; role?: string } | undefined;
  const role = rawUser?.role;
  const userId = Number(rawUser?.id);

  if (!session?.user || !Number.isInteger(userId) || userId <= 0 || (role !== "admin" && role !== "member")) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  return {
    ok: true,
    user: {
      userId,
      email: rawUser?.email ?? "",
      role,
    },
  };
}

export async function requireAdminApi(): Promise<
  { ok: true; user: ApiSessionUser } | { ok: false; response: NextResponse }
> {
  const check = await requireSessionApi();
  if (!check.ok) return check;
  if (check.user.role !== "admin") {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }
  return check;
}

export async function requireMemberOrAdminApi(
  req?: NextRequest,
  opts?: { apiPath?: string; action?: string }
): Promise<
  | { ok: true; user: ApiSessionUser; effectiveRole: "admin" | "member"; policy: AccessPolicyData }
  | { ok: false; response: NextResponse }
> {
  const check = await requireSessionApi();
  if (!check.ok) return check;
  const policy = await getAccessPolicy();
  const previewMember = req?.cookies?.get(PREVIEW_MEMBER_COOKIE)?.value === "1";
  const effectiveRole: "admin" | "member" =
    check.user.role === "member" || previewMember ? "member" : "admin";

  const apiPath = opts?.apiPath ?? req?.nextUrl?.pathname ?? "";
  if (apiPath && isApiBlocked(apiPath, policy, effectiveRole)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden by access policy" }, { status: 403 }),
    };
  }
  if (opts?.action && isActionBlocked(opts.action, policy, effectiveRole)) {
    return {
      ok: false,
      response: NextResponse.json({ error: `Action "${opts.action}" is blocked by access policy` }, { status: 403 }),
    };
  }
  return { ok: true, user: check.user, effectiveRole, policy };
}

/**
 * Resolves which `pagecrawl_connections.id` values the current user is allowed to see.
 * - When `team_wide_access` is enabled (default): `null` (all connections) for all logged-in users,
 *   unless `requestedOwnerId` is specified.
 * - When `team_wide_access` is disabled (legacy isolation): members see ONLY their own connections.
 */
export async function getAllowedConnectionIds(
  user: ApiSessionUser,
  requestedOwnerId?: number | null,
  existingPolicy?: AccessPolicyData
): Promise<number[] | null> {
  const db = getDb();
  const policy = existingPolicy ?? (await getAccessPolicy());

  if (!policy.teamWideAccess && user.role === "member") {
    const conns = await db
      .select({ id: schema.pagecrawlConnections.id })
      .from(schema.pagecrawlConnections)
      .where(eq(schema.pagecrawlConnections.ownerUserId, user.userId));
    return conns.map((c) => c.id);
  }

  if (requestedOwnerId && Number.isInteger(requestedOwnerId) && requestedOwnerId > 0) {
    const conns = await db
      .select({ id: schema.pagecrawlConnections.id })
      .from(schema.pagecrawlConnections)
      .where(eq(schema.pagecrawlConnections.ownerUserId, requestedOwnerId));
    return conns.map((c) => c.id);
  }

  return null;
}

export function connectionScopeCondition(
  column: AnyColumn,
  allowedIds: number[] | null
): SQL | undefined {
  if (allowedIds === null) return undefined;
  if (allowedIds.length === 0) return sql`1 = 0`;
  return inArray(column, allowedIds);
}

/**
 * Allows rows owned by the user's connections OR shared open-source rows (connection_id IS NULL).
 */
export function connectionOrSharedScopeCondition(
  column: AnyColumn,
  allowedIds: number[] | null
): SQL | undefined {
  if (allowedIds === null) return undefined;
  if (allowedIds.length === 0) return isNull(column);
  return or(isNull(column), inArray(column, allowedIds));
}
