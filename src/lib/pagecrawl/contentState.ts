import crypto from "crypto";
import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

export type SchoolContentState = "active" | "quiet" | "unreadable" | "no_data" | "stale";

export const ACTIVE_CHANGE_WINDOW_DAYS = 7;
export const STALE_SEEN_WINDOW_DAYS = 14;

const ERROR_PAGE_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bHTTP\s+ERROR\s+406\b/i, label: "HTTP ERROR 406" },
  { re: /\b403\s+(?:ERROR|FORBIDDEN)\b|generated\s+by\s+cloudfront/i, label: "403 Forbidden / CloudFront block" },
  { re: /\b404\s+(?:NOT\s+FOUND|PAGE\s+NOT\s+FOUND)\b|\bpage\s+not\s+found\b/i, label: "404 Page Not Found" },
  { re: /\baccess\s+denied\b|\byou\s+don't\s+have\s+permission\b/i, label: "Access Denied" },
  { re: /\bverify\s+you\s+are\s+human\b|\bcloudflare\b.*\bjust\s+a\s+moment\b|\bcaptcha\b/i, label: "Anti-bot / CAPTCHA challenge" },
  { re: /\bthis\s+page\s+isn['’]t\s+working\b|\b502\s+bad\s+gateway\b|\b503\s+service\s+unavailable\b/i, label: "HTTP 5xx / page not working" },
];

const PROCUREMENT_HINT_RE =
  /\b(rfp|rfq|itb|ifb|itn|rfb|bid|solicitation|proposal|addendum|due\s*date|closing\s*date|e-rate|470)\b/i;

export function computeContentHash(contents: string): string {
  const normalized = (contents || "").replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function detectErrorPageInContent(text: string): { isErrorPage: boolean; reason: string } {
  const trimmed = (text || "").trim();
  if (!trimmed) {
    return { isErrorPage: false, reason: "" };
  }
  // If the text clearly contains real procurement listings alongside any header text, do not treat as unreadable
  if (PROCUREMENT_HINT_RE.test(trimmed) && trimmed.length > 200) {
    return { isErrorPage: false, reason: "" };
  }
  for (const { re, label } of ERROR_PAGE_PATTERNS) {
    if (re.test(trimmed)) {
      return {
        isErrorPage: true,
        reason: `latest content looks like an error page: ${label}`,
      };
    }
  }
  return { isErrorPage: false, reason: "" };
}

export function isProcurementPageSchool(
  school: { name?: string | null; pageUrl?: string | null; labels?: string[] | null },
  rfpChangeCount = 0
): boolean {
  if (rfpChangeCount > 0) return true;
  const text = `${school.pageUrl ?? ""} ${school.name ?? ""} ${(school.labels ?? []).join(" ")}`.toLowerCase();
  return /\b(bids?|rfps?|rfqs?|procurement|purchasing|solicitations?|bidding|tenders?|vendors?|contracts?)\b/i.test(text);
}

export function computeSchoolContentState(input: {
  lastContentSeenAt: Date | null;
  lastContentChangeAt: Date | null;
  latestContentText?: string;
  hasDiffLines?: boolean;
  now?: Date;
}): { state: SchoolContentState; reason: string } {
  const nowMs = (input.now ?? new Date()).getTime();
  const text = (input.latestContentText ?? "").trim();

  const errCheck = detectErrorPageInContent(text);
  if (errCheck.isErrorPage) {
    return { state: "unreadable", reason: errCheck.reason };
  }

  if (!input.lastContentSeenAt && !input.hasDiffLines && !text) {
    return { state: "no_data", reason: "no readable content or check seen yet" };
  }

  const seenMs = input.lastContentSeenAt?.getTime() ?? nowMs;
  if (nowMs - seenMs > STALE_SEEN_WINDOW_DAYS * 86_400_000) {
    return {
      state: "stale",
      reason: `no content seen in over ${STALE_SEEN_WINDOW_DAYS} days`,
    };
  }

  const changeMs = input.lastContentChangeAt?.getTime() ?? 0;
  if (changeMs > 0 && nowMs - changeMs <= ACTIVE_CHANGE_WINDOW_DAYS * 86_400_000) {
    return {
      state: "active",
      reason: `content change observed within last ${ACTIVE_CHANGE_WINDOW_DAYS} days`,
    };
  }

  return {
    state: "quiet",
    reason: `readable content seen within ${STALE_SEEN_WINDOW_DAYS}d; no change in ${ACTIVE_CHANGE_WINDOW_DAYS}d`,
  };
}

export async function refreshSchoolContentState(
  schoolId: number,
  opts: {
    contentSeenAt?: Date;
    contentChangedAt?: Date;
    contentText?: string;
    hasDiffLines?: boolean;
  } = {}
): Promise<{ state: SchoolContentState; reason: string }> {
  const db = getDb();
  const [school] = await db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);

  if (!school) {
    return { state: "no_data", reason: "school not found" };
  }

  const [rfpStats] = await db
    .select({
      cnt: sql<number>`count(*)::int`,
      latest: sql<Date | null>`max(${schema.rfpChanges.detectedAt})`,
    })
    .from(schema.rfpChanges)
    .where(
      sql`${schema.rfpChanges.schoolId} = ${schoolId} AND ${schema.rfpChanges.changeType} != 'not_relevant'`
    );

  const lastContentSeenAt =
    opts.contentSeenAt && (!school.lastContentSeenAt || opts.contentSeenAt > school.lastContentSeenAt)
      ? opts.contentSeenAt
      : school.lastContentSeenAt ?? (rfpStats?.latest ? new Date(rfpStats.latest) : null);

  const lastContentChangeAt =
    opts.contentChangedAt &&
    (!school.lastContentChangeAt || opts.contentChangedAt > school.lastContentChangeAt)
      ? opts.contentChangedAt
      : school.lastContentChangeAt ?? (rfpStats?.latest ? new Date(rfpStats.latest) : null);

  const contentHash = opts.contentText ? computeContentHash(opts.contentText) : school.lastContentHash;
  const computed = computeSchoolContentState({
    lastContentSeenAt,
    lastContentChangeAt,
    latestContentText: opts.contentText ?? "",
    hasDiffLines: opts.hasDiffLines ?? (rfpStats?.cnt ?? 0) > 0,
  });

  const procurementFlag = isProcurementPageSchool(
    { name: school.name, pageUrl: school.pageUrl, labels: school.labels },
    rfpStats?.cnt ?? 0
  );

  await db
    .update(schema.schools)
    .set({
      lastContentSeenAt,
      lastContentChangeAt,
      lastContentHash: contentHash,
      contentState: computed.state,
      contentStateReason: computed.reason,
      lastRfpChangeAt: rfpStats?.latest ? new Date(rfpStats.latest) : school.lastRfpChangeAt,
      rfpChangeCount: rfpStats?.cnt ?? 0,
      isProcurementPage: procurementFlag,
      updatedAt: new Date(),
    })
    .where(eq(schema.schools.id, schoolId));

  return computed;
}
