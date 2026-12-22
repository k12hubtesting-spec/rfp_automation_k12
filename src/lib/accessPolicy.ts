import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { matchesBlockedPagePattern } from "@/lib/routeAliases";

export interface AccessPolicyData {
  teamWideAccess: boolean;
  blockedPages: string[];
  blockedApis: string[];
  blockedFields: string[];
  blockedActions: string[];
}

export const DEFAULT_ACCESS_POLICY: AccessPolicyData = {
  teamWideAccess: true,
  blockedPages: [],
  blockedApis: [],
  blockedFields: [],
  blockedActions: [],
};

export const PREVIEW_MEMBER_COOKIE = "rfp_preview_member";

const globalForPolicy = globalThis as unknown as {
  __cachedAccessPolicy?: { loadedAt: number; value: AccessPolicyData } | null;
  __inFlightAccessPolicy?: Promise<AccessPolicyData> | null;
};
const ACCESS_POLICY_TTL_MS = 60_000;

export function invalidateAccessPolicyCache(): void {
  globalForPolicy.__cachedAccessPolicy = null;
  globalForPolicy.__inFlightAccessPolicy = null;
}

export async function getAccessPolicy(): Promise<AccessPolicyData> {
  if (
    process.env.NODE_ENV !== "test" &&
    globalForPolicy.__cachedAccessPolicy &&
    Date.now() - globalForPolicy.__cachedAccessPolicy.loadedAt < ACCESS_POLICY_TTL_MS
  ) {
    return globalForPolicy.__cachedAccessPolicy.value;
  }
  if (process.env.NODE_ENV !== "test" && globalForPolicy.__inFlightAccessPolicy) {
    return globalForPolicy.__inFlightAccessPolicy;
  }
  const load = (async (): Promise<AccessPolicyData> => {
    try {
      const db = getDb();
      const [row] = await db
        .select()
        .from(schema.accessPolicyConfig)
        .where(eq(schema.accessPolicyConfig.id, 1))
        .limit(1);
      const val: AccessPolicyData = !row
        ? { ...DEFAULT_ACCESS_POLICY }
        : {
            teamWideAccess: row.teamWideAccess ?? true,
            blockedPages: Array.isArray(row.blockedPages) ? row.blockedPages : [],
            blockedApis: Array.isArray(row.blockedApis) ? row.blockedApis : [],
            blockedFields: Array.isArray(row.blockedFields) ? row.blockedFields : [],
            blockedActions: Array.isArray(row.blockedActions) ? row.blockedActions : [],
          };
      if (process.env.NODE_ENV !== "test") {
        globalForPolicy.__cachedAccessPolicy = { loadedAt: Date.now(), value: val };
      }
      return val;
    } catch {
      return { ...DEFAULT_ACCESS_POLICY };
    } finally {
      globalForPolicy.__inFlightAccessPolicy = null;
    }
  })();
  if (process.env.NODE_ENV !== "test") {
    globalForPolicy.__inFlightAccessPolicy = load;
  }
  return load;
}

export function isPageBlocked(pathname: string, policy: AccessPolicyData, effectiveRole: "admin" | "member"): boolean {
  if (effectiveRole !== "member" || policy.blockedPages.length === 0) return false;
  return matchesBlockedPagePattern(pathname, policy.blockedPages);
}

export function isApiBlocked(pathname: string, policy: AccessPolicyData, effectiveRole: "admin" | "member"): boolean {
  if (effectiveRole !== "member" || policy.blockedApis.length === 0) return false;
  return policy.blockedApis.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function isActionBlocked(action: string, policy: AccessPolicyData, effectiveRole: "admin" | "member"): boolean {
  if (effectiveRole !== "member" || policy.blockedActions.length === 0) return false;
  return policy.blockedActions.includes(action);
}

export function isFieldBlocked(field: string, policy: AccessPolicyData, effectiveRole: "admin" | "member"): boolean {
  if (effectiveRole !== "member" || policy.blockedFields.length === 0) return false;
  return policy.blockedFields.includes(field);
}

export function stripBlockedFields<T>(
  data: T,
  policy: AccessPolicyData,
  effectiveRole: "admin" | "member"
): T {
  if (effectiveRole !== "member" || policy.blockedFields.length === 0) {
    return data;
  }
  const blocked = new Set(policy.blockedFields);
  const walk = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(walk);
    if (val && typeof val === "object" && !(val instanceof Date)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (blocked.has(k)) continue;
        out[k] = walk(v);
      }
      return out;
    }
    return val;
  };
  return walk(data) as T;
}
