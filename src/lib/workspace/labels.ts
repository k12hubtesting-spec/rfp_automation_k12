/**
 * Pure client-safe helpers and constants for PageCrawl workspace labels and URL normalization.
 * Keep this module free of server-only (`pg`, `fs`, `@/db`) imports so client components can use it safely.
 */

const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
]);

/**
 * Default mapping between PageCrawl workspace names and portal assignee names/tokens.
 * Left side: workspace label/suffix; Right side: target portal assignee.
 */
export const WORKSPACE_USER_MAPPINGS: ReadonlyArray<{
  workspaceKey: string;
  assigneeName: string;
}> = [
  { workspaceKey: "akshay", assigneeName: "vansh" },
  { workspaceKey: "daksh", assigneeName: "daksh" },
  { workspaceKey: "manan", assigneeName: "priyansh" },
  { workspaceKey: "mehil", assigneeName: "vansh" },
  { workspaceKey: "pratham", assigneeName: "daksh" },
  { workspaceKey: "priyansh", assigneeName: "priyansh" },
];

/**
 * Resolves the mapped assignee token ("vansh" | "daksh" | "priyansh") from a PageCrawl
 * workspace name such as "RFP Collection - Akshay" or "Akshay".
 */
export function resolveMappedAssigneeForWorkspaceName(workspaceName: string): string | null {
  const lower = (workspaceName || "").trim().toLowerCase();
  if (!lower) return null;
  for (const m of WORKSPACE_USER_MAPPINGS) {
    const re = new RegExp(`(?:^|[^a-z0-9])${m.workspaceKey}(?:$|[^a-z0-9])`, "i");
    if (re.test(lower)) {
      return m.assigneeName;
    }
  }
  return null;
}

/**
 * Formats user-facing connection/profile names cleanly without internal env suffixes.
 */
export function formatWorkspaceConnectionLabel(rawName: string | null | undefined): string {
  const trimmed = (rawName ?? "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\s*\(from\s+\.env\)\s*$/i, "").trim();
}

/**
 * Normalizes a monitored webpage URL for matching shared websites across PageCrawl workspaces:
 * - lowercases scheme + hostname, drops default ports (:80, :443) and leading `www.`
 * - collapses duplicate slashes and strips trailing non-root slash
 * - drops hash fragments and pure analytics params while sorting meaningful query params
 */
export function normalizeWebsiteUrl(rawUrl: string | null | undefined): string {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    if (!host) return trimmed.toLowerCase();

    let portPart = "";
    if (
      parsed.port &&
      !((scheme === "http" && parsed.port === "80") || (scheme === "https" && parsed.port === "443"))
    ) {
      portPart = `:${parsed.port}`;
    }

    let path = parsed.pathname.replace(/\/{2,}/g, "/");
    if (!path) path = "/";
    if (path.length > 1 && path.endsWith("/")) {
      path = path.slice(0, -1);
    }

    const keptParams: Array<[string, string]> = [];
    parsed.searchParams.forEach((value, key) => {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lowerKey)) return;
      keptParams.push([key, value]);
    });
    keptParams.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const qs =
      keptParams.length > 0
        ? `?${keptParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`
        : "";

    return `${scheme}://${host}${portPart}${path}${qs}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, "");
  }
}
