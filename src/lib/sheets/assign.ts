import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import * as dbNamespace from "@/db";
import { computeCanonicalRfpKey, normalizeAgencyName } from "@/lib/dedupe/normalize";
import { sameMomentItemsMatch } from "@/lib/dedupe/sameMomentMatch";
import { parseDueDateToIso } from "@/lib/dateUtils";
import { hasClosureOrAwardMarker } from "@/lib/pipeline/classifier";
import { formatAssignmentSheetStatus, isShownUpdateType } from "@/lib/pipeline/updateLabels";
import {
  AssignSheetAdapter,
  DEFAULT_ASSIGN_SHEET_HEADERS,
  createGoogleAssignSheetAdapter,
  formatTabRange,
  isAssignHeaderRow,
} from "./assignAdapter";
import { loadGoogleServiceAccountCredentials } from "./credentials";
import { invalidateAssigneesCache } from "./resolveAssignee";
import {
  DbInstance,
  detectUrlRotationTable,
  detectUserSchoolsTable,
  normalizeWebsiteUrl,
} from "@/lib/workspace/urlScope";

const manualClaimAssignmentIds = new Set<number>();
let lastAutoStaleRewriteHost = "";
let lastManualReviewBacklogCheckAt = 0;
let flushSheetInFlight: Promise<void> = Promise.resolve();

export function resetAssignmentRuntimeStateForTests(): void {
  manualClaimAssignmentIds.clear();
  lastAutoStaleRewriteHost = "";
  lastManualReviewBacklogCheckAt = 0;
  flushSheetInFlight = Promise.resolve();
}

function extractSqlRows(res: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(res)) return res as Array<Record<string, unknown>>;
  if (res && typeof res === "object" && Array.isArray((res as { rows?: unknown[] }).rows)) {
    return (res as { rows: Array<Record<string, unknown>> }).rows;
  }
  return [];
}

async function resolveEligibleWebsiteAssignees(
  tx: DbInstance,
  params: {
    schoolId: number | null;
    connectionId: number | null;
    normalizedUrl: string;
    activeAssignees: Array<typeof schema.assignmentAssignees.$inferSelect>;
  }
): Promise<{
  candidates: Array<typeof schema.assignmentAssignees.$inferSelect>;
  urlScoped: boolean;
}> {
  const { schoolId, connectionId, normalizedUrl, activeAssignees } = params;
  if (activeAssignees.length === 0) {
    return { candidates: [], urlScoped: false };
  }

  const hasUserSchools = await detectUserSchoolsTable(tx);
  if (!hasUserSchools) {
    return { candidates: activeAssignees, urlScoped: false };
  }

  const ownerUserIds = new Set<number>();
  if (normalizedUrl && schoolId != null) {
    const res = await tx.execute(sql`
      SELECT DISTINCT us.user_id AS user_id
      FROM user_schools us
      INNER JOIN schools s ON s.id = us.school_id
      WHERE s.is_test = false
        AND (s.normalized_url = ${normalizedUrl} OR s.id = ${schoolId})
    `);
    for (const r of extractSqlRows(res)) {
      const uid = Number(r.user_id ?? r.userId);
      if (Number.isFinite(uid) && uid > 0) ownerUserIds.add(uid);
    }
  } else if (normalizedUrl) {
    const res = await tx.execute(sql`
      SELECT DISTINCT us.user_id AS user_id
      FROM user_schools us
      INNER JOIN schools s ON s.id = us.school_id
      WHERE s.is_test = false
        AND s.normalized_url = ${normalizedUrl}
    `);
    for (const r of extractSqlRows(res)) {
      const uid = Number(r.user_id ?? r.userId);
      if (Number.isFinite(uid) && uid > 0) ownerUserIds.add(uid);
    }
  } else if (schoolId != null) {
    const res = await tx.execute(sql`
      SELECT DISTINCT us.user_id AS user_id
      FROM user_schools us
      WHERE us.school_id = ${schoolId}
    `);
    for (const r of extractSqlRows(res)) {
      const uid = Number(r.user_id ?? r.userId);
      if (Number.isFinite(uid) && uid > 0) ownerUserIds.add(uid);
    }
  }

  let matched = activeAssignees.filter(
    (a) => a.userId != null && ownerUserIds.has(a.userId)
  );

  // Fallback to mapped workspace connection owner if user_schools links were not populated yet
  if (matched.length === 0 && connectionId != null) {
    const connRes = await tx.execute(sql`
      SELECT owner_user_id
      FROM pagecrawl_connections
      WHERE id = ${connectionId}
      LIMIT 1
    `);
    for (const r of extractSqlRows(connRes)) {
      const uid = Number(r.owner_user_id ?? r.ownerUserId);
      if (Number.isFinite(uid) && uid > 0) ownerUserIds.add(uid);
    }
    matched = activeAssignees.filter(
      (a) => a.userId != null && ownerUserIds.has(a.userId)
    );
  }

  if (matched.length === 0) {
    return { candidates: activeAssignees, urlScoped: false };
  }

  return { candidates: matched, urlScoped: true };
}

export class SheetLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SheetLayoutError";
  }
}

export function getTodayIstIso(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/**
 * Formats a date in IST as e.g. "Friday 12/11/2026" and "2026-12-11".
 */
export function formatIstSheetDateHeader(now: Date = new Date()): {
  dateKeyIst: string;
  headerText: string;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Monday";
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return {
    dateKeyIst: `${year}-${month}-${day}`,
    headerText: `${weekday} ${month}/${day}/${year}`,
  };
}

export function getPublicBaseUrl(fallbackOrigin?: string): string {
  const vercelProd = (process.env.VERCEL_PROJECT_PRODUCTION_URL || "").trim();
  const vercelUrl = (process.env.VERCEL_URL || "").trim();
  const candidates = [
    process.env.PUBLIC_BASE_URL,
    process.env.APP_URL,
    vercelProd ? `https://${vercelProd.replace(/^https?:\/\//i, "")}` : "",
    vercelUrl ? `https://${vercelUrl.replace(/^https?:\/\//i, "")}` : "",
    fallbackOrigin,
  ]
    .map((v) => (v || "").trim().replace(/\/+$/, ""))
    .filter(Boolean);

  const live = candidates.find((c) => !isNonProductionPortalUrl(c));
  if (live) return live;
  return candidates[0] || "http://localhost:3000";
}

export function buildRfpPortalUrl(rfpChangeId: number, baseUrl?: string): string {
  const base = (baseUrl ?? getPublicBaseUrl()).replace(/\/+$/, "");
  return `${base}/rfp/${rfpChangeId}`;
}

export function isLocalhostBaseUrl(baseUrl?: string): boolean {
  const url = (baseUrl ?? getPublicBaseUrl()).toLowerCase();
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/.test(url);
}

export function isNonProductionPortalUrl(urlStr?: string): boolean {
  const url = (urlStr ?? "").toLowerCase();
  return (
    !url ||
    isLocalhostBaseUrl(url) ||
    url.includes(".ngrok-free.") ||
    url.includes(".ngrok.io") ||
    url.includes(".ngrok.app")
  );
}

export function sanitizeSheetError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "Unknown sheet error");
  // Never leak file paths, private keys, or bearer tokens
  return msg
    .replace(/-----BEGIN[^-]+-----[\s\S]*?-----END[^-]+-----/g, "[REDACTED_KEY]")
    .replace(/[A-Za-z]:\\[^\s"']+/g, "[REDACTED_PATH]")
    .replace(/\/(?:Users|home|etc|var|tmp)\/[^\s"']+/g, "[REDACTED_PATH]")
    .slice(0, 500);
}

const DATE_HEADER_RE = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+\d{2}\/\d{2}\/\d{4}$/;
const FLEXIBLE_DATE_HEADER_RE =
  /^(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Tues|Wed|Thu|Thur|Fri|Sat|Sun)\s*,?\s+)?(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/i;
const ISO_DATE_HEADER_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_NAME_DATE_RE =
  /^(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Tues|Wed|Thu|Thur|Fri|Sat|Sun)\s*,?\s+)?(?:(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*[,\s]+(\d{4})|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s+(\d{4}))$/i;
const TEST_HEADER_RE = /^TEST\b/i;
const COLUMN_HEADER_RE = /^(sr\.?\s*no\.?|s\.?\s*no\.?|serial\s*(no\.?|number)?|no\.?|#|index)$/i;
const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseSheetDateKey(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const isoMatch = trimmed.match(ISO_DATE_HEADER_RE);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${pad2(month)}/${pad2(day)}/${year}`;
    }
    return null;
  }

  const flexMatch = trimmed.match(FLEXIBLE_DATE_HEADER_RE);
  if (flexMatch) {
    const p1 = Number(flexMatch[1]);
    const p2 = Number(flexMatch[2]);
    const rawYear = Number(flexMatch[3]);
    const year = flexMatch[3]!.length === 2 ? 2000 + rawYear : rawYear;
    if (p1 >= 1 && p1 <= 12 && p2 >= 1 && p2 <= 31) {
      return `${pad2(p1)}/${pad2(p2)}/${year}`;
    }
    if (p1 > 12 && p1 <= 31 && p2 >= 1 && p2 <= 12) {
      return `${pad2(p2)}/${pad2(p1)}/${year}`;
    }
    return null;
  }

  const monthMatch = trimmed.match(MONTH_NAME_DATE_RE);
  if (monthMatch) {
    const day = Number(monthMatch[1] ?? monthMatch[5]);
    const monRaw = String(monthMatch[2] ?? monthMatch[4] ?? "").toLowerCase();
    const year = Number(monthMatch[3] ?? monthMatch[6]);
    const month = MONTH_NAME_MAP[monRaw];
    if (month && day >= 1 && day <= 31) {
      return `${pad2(month)}/${pad2(day)}/${year}`;
    }
  }

  return null;
}

function headersRepresentSameBlock(a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true;
  const keyA = parseSheetDateKey(a);
  const keyB = parseSheetDateKey(b);
  return Boolean(keyA && keyB && keyA === keyB);
}

function parseRowIndexNumber(cellA: string): number | null {
  const m = cellA.trim().match(/^(?:#\s*)?(\d+)(?:[.)])?$/);
  if (!m) return null;
  return parseInt(m[1]!, 10);
}

export interface ParsedColumnAState {
  lastUsedRow: number; // 1-based; 0 if empty
  currentHeader: { row: number; text: string } | null;
  lastIndexInCurrentBlock: number;
}

function parseTabSheetRowsInternal(rowValues: string[][]): {
  state: ParsedColumnAState;
  hasDataWithoutHeader: boolean;
} {
  // Scan occupancy across all fetched columns (A:F) so manual rows without a Column A
  // index are still detected and never overwritten by subsequent auto-writes.
  let lastUsedRow = 0;
  for (let i = rowValues.length - 1; i >= 0; i--) {
    const row = rowValues[i] ?? [];
    if (row.some((c) => String(c ?? "").trim() !== "")) {
      lastUsedRow = i + 1;
      break;
    }
  }
  if (lastUsedRow === 0) {
    return {
      state: { lastUsedRow: 0, currentHeader: null, lastIndexInCurrentBlock: 0 },
      hasDataWithoutHeader: false,
    };
  }

  let currentHeader: { row: number; text: string } | null = null;
  let lastIndexInCurrentBlock = 0;
  let hasDataWithoutHeader = false;

  for (let i = 0; i < lastUsedRow; i++) {
    const rowNum = i + 1;
    const row = rowValues[i] ?? [];
    const cell = String(row[0] ?? "").trim();
    const colB = String(row[1] ?? "").trim();
    const hasOtherCols = row.slice(1).some((c) => String(c ?? "").trim() !== "");

    if (!cell) {
      if (hasOtherCols) {
        const looksLikeColumnHeader = !currentHeader && rowNum <= 2 && /^(school\s*name|school|district|agency)/i.test(colB);
        if (!looksLikeColumnHeader) {
          if (!currentHeader) {
            hasDataWithoutHeader = true;
          } else {
            lastIndexInCurrentBlock += 1;
          }
        }
      }
      continue;
    }

    if (COLUMN_HEADER_RE.test(cell) && (!currentHeader || /^(school|district|agency)/i.test(colB))) {
      continue;
    }

    if (!hasOtherCols && (DATE_HEADER_RE.test(cell) || TEST_HEADER_RE.test(cell) || parseSheetDateKey(cell) !== null)) {
      currentHeader = { row: rowNum, text: cell };
      lastIndexInCurrentBlock = 0;
      continue;
    }

    const parsedNum = parseRowIndexNumber(cell);
    if (parsedNum !== null) {
      if (!currentHeader) {
        hasDataWithoutHeader = true;
      } else {
        lastIndexInCurrentBlock = Math.max(lastIndexInCurrentBlock, parsedNum);
      }
      continue;
    }

    // Manual entry row (data present in B..F) vs standalone manual section banner (B..F empty)
    if (!hasOtherCols) {
      currentHeader = { row: rowNum, text: cell };
      lastIndexInCurrentBlock = 0;
    } else if (!currentHeader) {
      hasDataWithoutHeader = true;
    } else {
      lastIndexInCurrentBlock += 1;
    }
  }

  return {
    state: { lastUsedRow, currentHeader, lastIndexInCurrentBlock },
    hasDataWithoutHeader,
  };
}

/**
 * Parses rows (A:F or A:A) of an assignment tab to find the last occupied row,
 * active section/date header, and highest index so manual edits never conflict with auto-writes.
 */
export function parseTabSheetRows(_tabName: string, rowValues: string[][]): ParsedColumnAState {
  return parseTabSheetRowsInternal(rowValues).state;
}

/**
 * Parses Column A of an assignment tab to find the last used row, current date header,
 * and highest sequential index while tolerating manual edits and custom entries.
 */
export function parseTabColumnA(tabName: string, colAValues: string[][]): ParsedColumnAState {
  return parseTabSheetRows(tabName, colAValues);
}

export function computeAssignmentCanonicalIdentity(params: {
  rfpCanonicalKey?: string | null;
  agencyId?: number | null;
  schoolName?: string;
  rfpNumber?: string;
  rfpTitle?: string;
  dueDate?: string;
}): string {
  if (params.rfpCanonicalKey && params.rfpCanonicalKey.trim()) {
    return params.rfpCanonicalKey.trim();
  }
  const baseKey = computeCanonicalRfpKey(
    params.agencyId ?? null,
    params.rfpNumber ?? "",
    params.rfpTitle ?? "",
    params.dueDate ?? ""
  );
  if (params.agencyId) return baseKey;
  const normSchool = normalizeAgencyName(params.schoolName ?? "") || "0";
  return `sc:${normSchool}:${baseKey}`;
}

let assignmentDefaultsEnsured = false;

export async function ensureAssignmentDefaults(): Promise<void> {
  if (process.env.NODE_ENV !== "test" && assignmentDefaultsEnsured) {
    return;
  }
  const db = getDb();
  await db
    .insert(schema.assignmentSettings)
    .values({ id: 1, writesEnabled: false })
    .onConflictDoNothing();

  const existing = await db.select({ id: schema.assignmentAssignees.id }).from(schema.assignmentAssignees).limit(1);
  if (existing.length === 0) {
    await db
      .insert(schema.assignmentAssignees)
      .values([
        { name: "daksh", tabName: "daksh", sortOrder: 1, isActive: true },
        { name: "vansh", tabName: "vansh", sortOrder: 2, isActive: true },
        { name: "priyansh", tabName: "priyansh", sortOrder: 3, isActive: true },
      ])
      .onConflictDoNothing();
  }
  if (process.env.NODE_ENV !== "test") {
    assignmentDefaultsEnsured = true;
  }
}

export function deriveMemberAssigneeToken(email: string, firstName?: string | null): string {
  const nameToken = (firstName ?? "").trim().split(/\s+/)[0] ?? "";
  const emailLocal = (email ?? "").split("@")[0] ?? "";
  const emailToken = emailLocal.split(/[._+-]/)[0] ?? emailLocal;
  const raw = (nameToken || emailToken || "member").toLowerCase();
  const cleaned = raw.replace(/[^a-z0-9_-]+/g, "").slice(0, 48);
  return cleaned || "member";
}

/**
 * Ensures a newly created member portal user has an active `assignment_assignees` row
 * so they join round-robin assignment and receive their own Sheet tab name.
 */
export async function ensureAssigneeForNewMember(
  txDb: DbInstance,
  params: { userId: number; email: string; firstName?: string | null; isActive?: boolean }
): Promise<{ id: number; name: string; tabName: string; sortOrder: number } | null> {
  if (!("assignmentAssignees" in schema) || !schema.assignmentAssignees) {
    return null;
  }
  const desiredActive = params.isActive ?? true;

  let existingRows: Array<typeof schema.assignmentAssignees.$inferSelect> = [];
  try {
    existingRows = await txDb
      .select()
      .from(schema.assignmentAssignees)
      .orderBy(asc(schema.assignmentAssignees.sortOrder), asc(schema.assignmentAssignees.id));
  } catch {
    return null;
  }

  const alreadyForUser = existingRows.find((r) => r.userId === params.userId);
  if (alreadyForUser) {
    if (alreadyForUser.isActive !== desiredActive) {
      await txDb
        .update(schema.assignmentAssignees)
        .set({ isActive: desiredActive, updatedAt: new Date() })
        .where(eq(schema.assignmentAssignees.id, alreadyForUser.id));
      invalidateAssigneesCache();
    }
    return {
      id: alreadyForUser.id,
      name: alreadyForUser.name,
      tabName: alreadyForUser.tabName,
      sortOrder: alreadyForUser.sortOrder,
    };
  }

  const baseName = deriveMemberAssigneeToken(params.email, params.firstName);
  const usedTabs = new Set(existingRows.map((r) => r.tabName.trim().toLowerCase()));
  const usedNames = new Set(existingRows.map((r) => r.name.trim().toLowerCase()));

  let candidate = baseName;
  let suffix = 2;
  while (usedTabs.has(candidate) || usedNames.has(candidate)) {
    candidate = `${baseName}${suffix}`;
    suffix++;
  }

  const maxSort = existingRows.reduce((max, r) => Math.max(max, r.sortOrder ?? 0), 0);

  const [created] = await txDb
    .insert(schema.assignmentAssignees)
    .values({
      name: candidate,
      tabName: candidate,
      userId: params.userId,
      sortOrder: maxSort + 1,
      isActive: desiredActive,
    })
    .onConflictDoNothing()
    .returning({
      id: schema.assignmentAssignees.id,
      name: schema.assignmentAssignees.name,
      tabName: schema.assignmentAssignees.tabName,
      sortOrder: schema.assignmentAssignees.sortOrder,
    });

  invalidateAssigneesCache();
  return created ?? null;
}

export interface EnsureSheetTabResult {
  created: boolean;
  copiedFromTemplate: boolean;
  insertedHeaderRow?: boolean;
  skipped: boolean;
  tabName: string;
  reason?: string;
}

/**
 * Ensures an assignee's tab exists in the Google Assignment Sheet and has the
 * Row 1 header (`SR. NO. | SCHOOL NAME | ...`) copied from an existing tab (or initialized).
 */
export async function ensureAssigneeSheetTab(
  tabName: string,
  options: { adapter?: AssignSheetAdapter; templateTabs?: string[]; insertIfMissingHeader?: boolean } = {}
): Promise<EnsureSheetTabResult> {
  const cleanTab = (tabName ?? "").trim();
  if (!cleanTab) {
    return { created: false, copiedFromTemplate: false, skipped: true, tabName: "", reason: "Empty tab name" };
  }

  let adapter = options.adapter;
  if (!adapter) {
    const sheetId = (process.env.GOOGLE_ASSIGN_SHEET_ID ?? "").trim();
    const creds = loadGoogleServiceAccountCredentials();
    if (!sheetId || !creds) {
      return {
        created: false,
        copiedFromTemplate: false,
        skipped: true,
        tabName: cleanTab,
        reason: "GOOGLE_ASSIGN_SHEET_ID or Google service account credentials not configured",
      };
    }
    adapter = createGoogleAssignSheetAdapter(sheetId, creds.credentials);
  }

  if (typeof adapter.ensureTabWithHeader === "function") {
    const res = await adapter.ensureTabWithHeader(cleanTab, options.templateTabs, {
      insertIfMissingHeader: options.insertIfMissingHeader,
    });
    return {
      created: res.created,
      copiedFromTemplate: res.copiedFromTemplate,
      insertedHeaderRow: res.insertedHeaderRow,
      skipped: false,
      tabName: cleanTab,
    };
  }

  await adapter.ensureTabs([cleanTab]);
  const existingRow1 = await adapter.getRangeValues(formatTabRange(cleanTab, "A1:F1")).catch(() => []);
  const row1 = existingRow1[0] ?? [];
  const hasAnyCell = row1.some((c) => String(c ?? "").trim() !== "");
  const hasHeader = hasAnyCell && isAssignHeaderRow(row1);
  if (!hasAnyCell) {
    await adapter.batchUpdateValues([
      {
        range: formatTabRange(cleanTab, "A1:F1"),
        values: [DEFAULT_ASSIGN_SHEET_HEADERS],
      },
    ]);
  }
  return {
    created: !hasAnyCell && !hasHeader,
    copiedFromTemplate: false,
    skipped: false,
    tabName: cleanTab,
  };
}

export async function isSheetAssignWriteEnabled(): Promise<boolean> {
  if (process.env.SHEETS_ASSIGN_ENABLED === "true") return true;
  const db = getDb();
  const [settings] = await db
    .select({ writesEnabled: schema.assignmentSettings.writesEnabled })
    .from(schema.assignmentSettings)
    .where(eq(schema.assignmentSettings.id, 1))
    .limit(1);
  return settings?.writesEnabled ?? false;
}

export interface AssignCandidateInput {
  rfpChangeId: number;
  respectStartFrom?: boolean;
  preferredUserId?: number;
  now?: Date;
}

export interface AssignResult {
  assigned: boolean;
  reason?: string;
  assignment?: typeof schema.rfpAssignments.$inferSelect;
}

/**
 * Evaluates an rfp_changes row and, if eligible, assigns it round-robin to the next active
 * person under a PostgreSQL advisory lock. Safe under concurrency and idempotent per RFP identity.
 */
export async function assignRfpChangeIfEligible(input: AssignCandidateInput): Promise<AssignResult> {
  const db = getDb();
  const now = input.now ?? new Date();
  const respectStartFrom = input.respectStartFrom ?? true;
  const todayIst = getTodayIstIso(now);

  const [row] = await db
    .select({
      change: schema.rfpChanges,
      school: schema.schools,
      rfp: schema.rfps,
    })
    .from(schema.rfpChanges)
    .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
    .where(eq(schema.rfpChanges.id, input.rfpChangeId))
    .limit(1);

  if (!row) return { assigned: false, reason: "change_not_found" };

  const { change, school, rfp } = row;
  if (school?.isTest) return { assigned: false, reason: "test_data" };
  const allowHumanOverride = Boolean(input.preferredUserId);
  if (change.isEducation === false && !allowHumanOverride) {
    return { assigned: false, reason: "non_education_agency" };
  }
  const isManualReview = Boolean(change.needsReview);
  if (isManualReview && ["not_relevant", "filtered_noise"].includes(change.changeType)) {
    return { assigned: false, reason: `not_assignable_type:${change.changeType}` };
  }
  const isNew = !isManualReview && change.changeType === "new_rfp";
  // Do not create separate Sheet entries for documents_added; attach docs on the RFP while
  // still notifying the assignee on real updates like due_date_changed or addendum.
  const isUpdate =
    !isManualReview && isShownUpdateType(change.changeType) && change.changeType !== "documents_added";
  if (!isManualReview && !isNew && !isUpdate) {
    return { assigned: false, reason: `not_assignable_type:${change.changeType}` };
  }

  if (
    !allowHumanOverride &&
    rfp?.status &&
    (rfp.status === "closed" ||
      rfp.status === "awarded" ||
      rfp.status === "cancelled" ||
      hasClosureOrAwardMarker(rfp.status))
  ) {
    return { assigned: false, reason: `closed_or_awarded_rfp:${rfp.status}` };
  }

  const parsedDue = change.dueDateParsed || parseDueDateToIso(change.dueDate) || "";
  if (!allowHumanOverride && parsedDue && parsedDue < todayIst) {
    return { assigned: false, reason: `past_due:${parsedDue}` };
  }

  const sheetStatusText = isManualReview
    ? "Manual Review"
    : formatAssignmentSheetStatus({
        changeType: change.changeType,
        oldValue: change.oldValue,
        newValue: change.newValue,
        dueDate: change.dueDate,
      });

  const schoolName = school?.name ?? (change.agencyName || "Unknown School");
  const hasIdentifyingRfpFields = Boolean(
    rfp?.canonicalKey?.trim() || change.rfpId?.trim() || change.rfpTitle?.trim()
  );
  const canonicalIdentity =
    isManualReview && !hasIdentifyingRfpFields
      ? `manual-review:${change.id}`
      : computeAssignmentCanonicalIdentity({
          rfpCanonicalKey: rfp?.canonicalKey,
          agencyId: change.agencyId ?? rfp?.agencyId ?? school?.agencyId ?? null,
          schoolName,
          rfpNumber: change.rfpId,
          rfpTitle: change.rfpTitle,
          dueDate: change.dueDate,
        });

  const { dateKeyIst, headerText } = formatIstSheetDateHeader(now);
  const portalUrl = buildRfpPortalUrl(change.id);

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(918273645)`);

    // Ensure singleton settings row exists
    await tx
      .insert(schema.assignmentSettings)
      .values({ id: 1, writesEnabled: false })
      .onConflictDoNothing();

    const [settings] = await tx
      .select()
      .from(schema.assignmentSettings)
      .where(eq(schema.assignmentSettings.id, 1))
      .limit(1);

    const [existingForChange] = await tx
      .select()
      .from(schema.rfpAssignments)
      .where(
        and(
          eq(schema.rfpAssignments.rfpChangeId, change.id),
          ne(schema.rfpAssignments.status, "reassigned")
        )
      )
      .limit(1);

    const rawActiveAssignees = await tx
      .select()
      .from(schema.assignmentAssignees)
      .where(eq(schema.assignmentAssignees.isActive, true))
      .orderBy(asc(schema.assignmentAssignees.sortOrder), asc(schema.assignmentAssignees.id));

    const linkedUserIds = rawActiveAssignees
      .map((a) => a.userId)
      .filter((uid): uid is number => uid != null && uid > 0);
    const disabledUserIds = new Set<number>();
    if (linkedUserIds.length > 0 && "users" in schema && schema.users) {
      const userRows = await Promise.resolve(
        tx
          .select({ id: schema.users.id, isActive: schema.users.isActive })
          .from(schema.users)
          .where(inArray(schema.users.id, linkedUserIds))
      ).catch(() => []);
      for (const u of userRows) {
        if (u && u.isActive === false && u.id != null) {
          disabledUserIds.add(u.id);
        }
      }
    }
    const activeAssignees = rawActiveAssignees.filter(
      (a) => a.userId == null || !disabledUserIds.has(a.userId)
    );

    const normalizedWebsiteUrl = normalizeWebsiteUrl(
      rfp?.sourcePageUrl || school?.normalizedUrl || school?.pageUrl || ""
    );
    const { candidates: websiteCandidates, urlScoped } =
      await resolveEligibleWebsiteAssignees(tx as unknown as DbInstance, {
        schoolId: change.schoolId ?? school?.id ?? null,
        connectionId: change.connectionId ?? school?.connectionId ?? null,
        normalizedUrl: normalizedWebsiteUrl,
        activeAssignees,
      });
    const rotationPool =
      websiteCandidates.length > 0 ? websiteCandidates : activeAssignees;

    const preferred = input.preferredUserId
      ? activeAssignees.find((a) => a.userId === input.preferredUserId)
      : undefined;

    if (
      !isManualReview &&
      existingForChange &&
      existingForChange.status === "web_only" &&
      rotationPool.length > 0
    ) {
      const targetAssignee =
        preferred ??
        rotationPool.find((a) => a.id === existingForChange.assigneeId) ??
        rotationPool[0]!;
      const [promoted] = await tx
        .update(schema.rfpAssignments)
        .set({
          canonicalIdentity,
          assigneeId: targetAssignee.id,
          assigneeName: targetAssignee.name,
          tabName: targetAssignee.tabName,
          assignedDateIst: dateKeyIst,
          dateHeader: headerText,
          schoolName,
          rfpNumber: change.rfpId || "",
          rfpTitle: change.rfpTitle || change.summary || "",
          portalUrl,
          assignmentKind: isNew ? "initial" : "update",
          sheetStatusText,
          status: "pending_write",
          assignedAt: now,
        })
        .where(eq(schema.rfpAssignments.id, existingForChange.id))
        .returning();

      if (!promoted) {
        return { assigned: false, reason: "promotion_failed" };
      }
      if (preferred || row.change.adminCorrected) {
        manualClaimAssignmentIds.add(promoted.id);
      }
      return { assigned: true, assignment: promoted };
    }

    if (allowHumanOverride && existingForChange && existingForChange.status === "failed" && (isNew || isUpdate)) {
      const targetAssignee =
        preferred ??
        rotationPool.find((a) => a.id === existingForChange.assigneeId) ??
        rotationPool[0];
      if (targetAssignee) {
        const [retried] = await tx
          .update(schema.rfpAssignments)
          .set({
            canonicalIdentity,
            assigneeId: targetAssignee.id,
            assigneeName: targetAssignee.name,
            tabName: targetAssignee.tabName,
            assignedDateIst: dateKeyIst,
            dateHeader: headerText,
            schoolName,
            rfpNumber: change.rfpId || "",
            rfpTitle: change.rfpTitle || change.summary || "",
            portalUrl,
            assignmentKind: isNew ? "initial" : "update",
            sheetStatusText,
            status: "pending_write",
            lastError: "",
            assignedAt: now,
          })
          .where(eq(schema.rfpAssignments.id, existingForChange.id))
          .returning();
        if (retried) {
          manualClaimAssignmentIds.add(retried.id);
          return { assigned: true, assignment: retried };
        }
      }
    }

    if (existingForChange && !(allowHumanOverride && existingForChange.status === "withdrawn" && (isNew || isUpdate))) {
      return { assigned: false, reason: "already_assigned", assignment: existingForChange };
    }

    let [existing] = await tx
      .select()
      .from(schema.rfpAssignments)
      .where(
        and(
          eq(schema.rfpAssignments.canonicalIdentity, canonicalIdentity),
          ne(schema.rfpAssignments.status, "reassigned")
        )
      )
      .limit(1);

    // Fallback check for same-(schoolId, detectedAt) observation when an earlier assignment
    // was created from an empty-title Manual Review row (e.g. "ag:1487:title::due:")
    if (!existing && change.schoolId && change.detectedAt) {
      const siblingChanges = await Promise.resolve(
        tx
          .select({
            id: schema.rfpChanges.id,
            rfpId: schema.rfpChanges.rfpId,
            rfpTitle: schema.rfpChanges.rfpTitle,
            rawDiff: schema.rfpChanges.rawDiff,
          })
          .from(schema.rfpChanges)
          .where(
            and(
              eq(schema.rfpChanges.schoolId, change.schoolId),
              eq(schema.rfpChanges.detectedAt, change.detectedAt),
              ne(schema.rfpChanges.id, change.id)
            )
          )
          .limit(25)
      ).catch(() => []);

      const matchingSiblingIds = siblingChanges
        .filter((s) =>
          sameMomentItemsMatch(
            {
              id: s.id,
              rfpId: s.rfpId ?? "",
              rfpTitle: s.rfpTitle ?? "",
              rawDiff: (s.rawDiff as Record<string, unknown> | null) ?? null,
            },
            {
              rfpId: change.rfpId,
              rfpTitle: change.rfpTitle,
              rawDiff: (change.rawDiff as Record<string, unknown> | null) ?? null,
            }
          )
        )
        .map((s) => s.id);

      if (matchingSiblingIds.length > 0) {
        const [siblingExisting] = await Promise.resolve(
          tx
            .select()
            .from(schema.rfpAssignments)
            .where(
              and(
                inArray(schema.rfpAssignments.rfpChangeId, matchingSiblingIds),
                ne(schema.rfpAssignments.status, "reassigned")
              )
            )
            .limit(1)
        ).catch(() => []);
        if (siblingExisting) {
          existing = siblingExisting;
        }
      }
    }

    if (isManualReview && existing && existing.status !== "withdrawn") {
      if (activeAssignees.length === 0) {
        return { assigned: false, reason: "no_active_assignees" };
      }
      const existingOwner =
        activeAssignees.find((a) => a.id === existing.assigneeId) ?? activeAssignees[0]!;
      const [insertedReview] = await tx
        .insert(schema.rfpAssignments)
        .values({
          canonicalIdentity,
          rfpChangeId: change.id,
          rfpRowId: change.rfpRowId,
          schoolId: change.schoolId,
          connectionId: change.connectionId,
          assigneeId: existingOwner.id,
          assigneeName: existingOwner.name,
          tabName: existingOwner.tabName,
          assignedDateIst: dateKeyIst,
          dateHeader: headerText,
          schoolName,
          rfpNumber: change.rfpId || "",
          rfpTitle: change.rfpTitle || change.summary || "",
          portalUrl,
          assignmentKind: "manual_review",
          sheetStatusText,
          status: "web_only",
          assignedAt: now,
          isTest: false,
        })
        .onConflictDoNothing()
        .returning();

      if (!insertedReview) {
        return { assigned: false, reason: "already_assigned_conflict" };
      }
      return { assigned: true, assignment: insertedReview };
    }

    if (
      !isManualReview &&
      existing &&
      existing.status !== "web_only" &&
      !(allowHumanOverride && existing.status === "withdrawn" && (isNew || isUpdate))
    ) {
      if (isNew) {
        if (allowHumanOverride && existing.status === "failed") {
          const targetAssignee =
            preferred ??
            rotationPool.find((a) => a.id === existing.assigneeId) ??
            rotationPool[0];
          if (targetAssignee) {
            const [retried] = await tx
              .update(schema.rfpAssignments)
              .set({
                assigneeId: targetAssignee.id,
                assigneeName: targetAssignee.name,
                tabName: targetAssignee.tabName,
                assignedDateIst: dateKeyIst,
                dateHeader: headerText,
                schoolName,
                rfpNumber: change.rfpId || "",
                rfpTitle: change.rfpTitle || change.summary || "",
                portalUrl,
                sheetStatusText,
                status: "pending_write",
                lastError: "",
                assignedAt: now,
              })
              .where(eq(schema.rfpAssignments.id, existing.id))
              .returning();
            if (retried) {
              manualClaimAssignmentIds.add(retried.id);
              return { assigned: true, assignment: retried };
            }
          }
        }
        return { assigned: false, reason: "already_assigned", assignment: existing };
      }
      if (existing.status === "withdrawn") {
        return { assigned: false, reason: "withdrawn_rfp" };
      }
      // Route update to the existing RFP owner without advancing the rotation pointer
      const insertedUpdate = await tx
        .insert(schema.rfpAssignments)
        .values({
          canonicalIdentity,
          rfpChangeId: change.id,
          rfpRowId: change.rfpRowId,
          schoolId: change.schoolId,
          connectionId: change.connectionId,
          assigneeId: existing.assigneeId,
          assigneeName: existing.assigneeName,
          tabName: existing.tabName,
          assignedDateIst: dateKeyIst,
          dateHeader: headerText,
          schoolName,
          rfpNumber: change.rfpId || "",
          rfpTitle: change.rfpTitle || change.summary || "",
          portalUrl,
          assignmentKind: "update",
          sheetStatusText,
          status: "pending_write",
          assignedAt: now,
          isTest: false,
        })
        .onConflictDoNothing()
        .returning();

      if (!insertedUpdate[0]) {
        return { assigned: false, reason: "already_assigned_conflict" };
      }
      return { assigned: true, assignment: insertedUpdate[0] };
    }

    if (!allowHumanOverride && !isManualReview && respectStartFrom && settings?.startFrom && change.detectedAt < settings.startFrom) {
      return { assigned: false, reason: "before_start_from" };
    }

    if (rotationPool.length === 0) {
      return { assigned: false, reason: "no_active_assignees" };
    }

    const hasUrlRotation = Boolean(
      urlScoped &&
        normalizedWebsiteUrl &&
        (await detectUrlRotationTable(tx as unknown as DbInstance))
    );

    let nextIndex = 0;
    if (!preferred) {
      if (rotationPool.length === 1) {
        nextIndex = 0;
      } else if (isManualReview) {
        const poolIds = rotationPool.map((a) => a.id);
        // Independent round-robin for web-only Manual Review scoped to the eligible URL owners
        const [latestManualReview] = await tx
          .select({
            id: schema.rfpAssignments.id,
            assigneeId: schema.rfpAssignments.assigneeId,
          })
          .from(schema.rfpAssignments)
          .where(
            and(
              eq(schema.rfpAssignments.assignmentKind, "manual_review"),
              eq(schema.rfpAssignments.isTest, false),
              isNull(schema.rfpAssignments.reassignedFromId),
              inArray(schema.rfpAssignments.assigneeId, poolIds)
            )
          )
          .orderBy(desc(schema.rfpAssignments.assignedAt), desc(schema.rfpAssignments.id))
          .limit(1);
        const lastIdx = latestManualReview?.assigneeId
          ? rotationPool.findIndex((a) => a.id === latestManualReview.assigneeId)
          : -1;
        if (lastIdx >= 0) {
          nextIndex = (lastIdx + 1) % rotationPool.length;
        }
      } else if (hasUrlRotation) {
        await tx.execute(sql`
          INSERT INTO url_rotation_state (normalized_url, updated_at)
          VALUES (${normalizedWebsiteUrl}, NOW())
          ON CONFLICT (normalized_url) DO NOTHING
        `);
        const rotRes = await tx.execute(sql`
          SELECT last_assigned_assignee_id
          FROM url_rotation_state
          WHERE normalized_url = ${normalizedWebsiteUrl}
          FOR UPDATE
        `);
        const rotRow = extractSqlRows(rotRes)[0];
        let cursorAssigneeId: number | null =
          rotRow?.last_assigned_assignee_id != null
            ? Number(rotRow.last_assigned_assignee_id)
            : null;

        if (cursorAssigneeId == null) {
          const histRes = await tx.execute(sql`
            SELECT ra.assignee_id
            FROM rfp_assignments ra
            INNER JOIN schools s ON s.id = ra.school_id
            WHERE s.normalized_url = ${normalizedWebsiteUrl}
              AND ra.assignment_kind = 'initial'
              AND ra.is_test = false
              AND ra.reassigned_from_id IS NULL
              AND ra.status NOT IN ('withdrawn', 'reassigned')
            ORDER BY ra.assigned_at DESC, ra.id DESC
            LIMIT 1
          `);
          const histRow = extractSqlRows(histRes)[0];
          if (histRow?.assignee_id != null) {
            cursorAssigneeId = Number(histRow.assignee_id);
          }
        }

        const lastIdx = cursorAssigneeId
          ? rotationPool.findIndex((a) => a.id === cursorAssigneeId)
          : -1;
        if (lastIdx >= 0) {
          nextIndex = (lastIdx + 1) % rotationPool.length;
        }
      } else {
        let cursorAssigneeId: number | null = settings?.lastAssignedAssigneeId ?? null;
        const pendingAutoRows = await tx
          .select({
            id: schema.rfpAssignments.id,
            assigneeId: schema.rfpAssignments.assigneeId,
          })
          .from(schema.rfpAssignments)
          .where(
            and(
              eq(schema.rfpAssignments.status, "pending_write"),
              eq(schema.rfpAssignments.assignmentKind, "initial"),
              eq(schema.rfpAssignments.isTest, false),
              isNull(schema.rfpAssignments.reassignedFromId)
            )
          )
          .orderBy(desc(schema.rfpAssignments.assignedAt), desc(schema.rfpAssignments.id));

        const latestQueuedAuto = pendingAutoRows.find(
          (r) => !manualClaimAssignmentIds.has(r.id)
        );
        if (latestQueuedAuto) {
          cursorAssigneeId = latestQueuedAuto.assigneeId;
        }

        const lastIdx = cursorAssigneeId
          ? rotationPool.findIndex((a) => a.id === cursorAssigneeId)
          : -1;
        if (lastIdx >= 0) {
          nextIndex = (lastIdx + 1) % rotationPool.length;
        }
      }
    }
    const chosen = preferred ?? rotationPool[nextIndex]!;

    if (allowHumanOverride && (isNew || isUpdate)) {
      const withdrawnIds = [existingForChange, existing]
        .filter((r): r is NonNullable<typeof r> => Boolean(r && r.status === "withdrawn"))
        .map((r) => r.id);
      if (withdrawnIds.length > 0) {
        await tx
          .update(schema.rfpAssignments)
          .set({ status: "reassigned" })
          .where(inArray(schema.rfpAssignments.id, Array.from(new Set(withdrawnIds))));
      }
    }

    const inserted = await tx
      .insert(schema.rfpAssignments)
      .values({
        canonicalIdentity,
        rfpChangeId: change.id,
        rfpRowId: change.rfpRowId,
        schoolId: change.schoolId,
        connectionId: change.connectionId,
        assigneeId: chosen.id,
        assigneeName: chosen.name,
        tabName: chosen.tabName,
        assignedDateIst: dateKeyIst,
        dateHeader: headerText,
        schoolName,
        rfpNumber: change.rfpId || "",
        rfpTitle: change.rfpTitle || change.summary || "",
        portalUrl,
        assignmentKind: isManualReview ? "manual_review" : "initial",
        sheetStatusText,
        status: isManualReview ? "web_only" : "pending_write",
        assignedAt: now,
        isTest: false,
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted[0]) {
      return { assigned: false, reason: "already_assigned_conflict" };
    }

    if (
      hasUrlRotation &&
      !isManualReview &&
      !preferred &&
      !row.change.adminCorrected &&
      normalizedWebsiteUrl
    ) {
      await tx.execute(sql`
        INSERT INTO url_rotation_state (normalized_url, last_assigned_assignee_id, updated_at)
        VALUES (${normalizedWebsiteUrl}, ${chosen.id}, NOW())
        ON CONFLICT (normalized_url) DO UPDATE
        SET last_assigned_assignee_id = EXCLUDED.last_assigned_assignee_id,
            updated_at = NOW()
      `);
    }

    if (!isManualReview && (preferred || row.change.adminCorrected)) {
      manualClaimAssignmentIds.add(inserted[0].id);
    }

    return { assigned: true, assignment: inserted[0] };
  });
}

export async function ensureManualReviewBacklogAssigned(options: {
  limit?: number;
  force?: boolean;
} = {}): Promise<number> {
  if (!options.force && process.env.NODE_ENV !== "test") {
    if (Date.now() - lastManualReviewBacklogCheckAt < 30_000) {
      return 0;
    }
    lastManualReviewBacklogCheckAt = Date.now();
  }

  const db = getDb();
  const todayIst = getTodayIstIso();
  const unassignedRows = await db
    .select({ id: schema.rfpChanges.id })
    .from(schema.rfpChanges)
    .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(
      and(
        eq(schema.rfpChanges.needsReview, true),
        sql`${schema.rfpChanges.changeType} NOT IN ('not_relevant', 'filtered_noise')`,
        or(isNull(schema.rfpChanges.schoolId), eq(schema.schools.isTest, false)),
        or(
          isNull(schema.rfpChanges.dueDateParsed),
          eq(schema.rfpChanges.dueDateParsed, ""),
          sql`${schema.rfpChanges.dueDateParsed} >= ${todayIst}`
        ),
        sql`NOT EXISTS (
          SELECT 1 FROM rfp_assignments ra
          WHERE ra.rfp_change_id = ${schema.rfpChanges.id}
            AND ra.status <> 'reassigned'
        )`
      )
    )
    .orderBy(asc(schema.rfpChanges.detectedAt), asc(schema.rfpChanges.id))
    .limit(options.limit ?? 200);

  let assignedCount = 0;
  for (const row of unassignedRows) {
    const res = await assignRfpChangeIfEligible({
      rfpChangeId: row.id,
      respectStartFrom: false,
    }).catch(() => null);
    if (res?.assigned) assignedCount++;
  }
  return assignedCount;
}

export async function withdrawAssignmentForChange(
  rfpChangeId: number,
  reason = "Marked not an RFP"
): Promise<number> {
  const db = getDb();
  const updated = await db
    .update(schema.rfpAssignments)
    .set({
      status: "withdrawn",
      lastError: reason,
    })
    .where(
      and(
        eq(schema.rfpAssignments.rfpChangeId, rfpChangeId),
        inArray(schema.rfpAssignments.status, ["pending_write", "written", "failed", "web_only"])
      )
    )
    .returning({
      id: schema.rfpAssignments.id,
      assigneeId: schema.rfpAssignments.assigneeId,
      assignmentKind: schema.rfpAssignments.assignmentKind,
      reassignedFromId: schema.rfpAssignments.reassignedFromId,
    });

  if (updated.length > 0) {
    const withdrawnAssigneeIds = new Set(
      updated
        .filter((r) => r.assignmentKind === "initial" && r.reassignedFromId == null)
        .map((r) => r.assigneeId)
    );
    if (withdrawnAssigneeIds.size > 0) {
      const [settings] = await db
        .select({ lastAssignedAssigneeId: schema.assignmentSettings.lastAssignedAssigneeId })
        .from(schema.assignmentSettings)
        .where(eq(schema.assignmentSettings.id, 1))
        .limit(1);
      if (
        settings?.lastAssignedAssigneeId &&
        withdrawnAssigneeIds.has(settings.lastAssignedAssigneeId)
      ) {
        const [latestRemainingWritten] = await db
          .select({ assigneeId: schema.rfpAssignments.assigneeId })
          .from(schema.rfpAssignments)
          .where(
            and(
              eq(schema.rfpAssignments.status, "written"),
              eq(schema.rfpAssignments.assignmentKind, "initial"),
              eq(schema.rfpAssignments.isTest, false),
              isNull(schema.rfpAssignments.reassignedFromId)
            )
          )
          .orderBy(desc(schema.rfpAssignments.writtenAt), desc(schema.rfpAssignments.id))
          .limit(1);
        await db
          .update(schema.assignmentSettings)
          .set({
            lastAssignedAssigneeId: latestRemainingWritten?.assigneeId ?? null,
            updatedAt: new Date(),
          })
          .where(eq(schema.assignmentSettings.id, 1));
      }
    }
  }

  return updated.length;
}

export async function reassignRfpAssignment(
  assignmentId: number,
  targetAssigneeId: number,
  now: Date = new Date()
): Promise<typeof schema.rfpAssignments.$inferSelect> {
  const db = getDb();
  const { dateKeyIst, headerText } = formatIstSheetDateHeader(now);

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(918273645)`);

    const [oldRow] = await tx
      .select()
      .from(schema.rfpAssignments)
      .where(eq(schema.rfpAssignments.id, assignmentId))
      .limit(1);

    if (!oldRow) throw new Error("Assignment not found");
    if (oldRow.status === "reassigned") throw new Error("Assignment is already reassigned");
    if (oldRow.status === "withdrawn") throw new Error("Cannot reassign a withdrawn assignment");

    const [target] = await tx
      .select()
      .from(schema.assignmentAssignees)
      .where(eq(schema.assignmentAssignees.id, targetAssigneeId))
      .limit(1);

    if (!target) throw new Error("Target assignee not found");
    if (!target.isActive) throw new Error("Cannot reassign to a disabled assignee");
    if (target.userId != null && "users" in schema && schema.users) {
      const [targetUser] = await Promise.resolve(
        tx
          .select({ id: schema.users.id, isActive: schema.users.isActive })
          .from(schema.users)
          .where(eq(schema.users.id, target.userId))
          .limit(1)
      ).catch(() => []);
      if (targetUser && targetUser.isActive === false) {
        throw new Error("Cannot reassign to a disabled user");
      }
    }
    if (target.id === oldRow.assigneeId) throw new Error("Already assigned to that person");

    await tx
      .update(schema.rfpAssignments)
      .set({ status: "reassigned" })
      .where(eq(schema.rfpAssignments.id, oldRow.id));

    const isWebOnly = oldRow.assignmentKind === "manual_review" || oldRow.status === "web_only";

    const [created] = await tx
      .insert(schema.rfpAssignments)
      .values({
        canonicalIdentity: oldRow.canonicalIdentity,
        rfpChangeId: oldRow.rfpChangeId,
        rfpRowId: oldRow.rfpRowId,
        schoolId: oldRow.schoolId,
        connectionId: oldRow.connectionId,
        assigneeId: target.id,
        assigneeName: target.name,
        tabName: target.tabName,
        assignedDateIst: dateKeyIst,
        dateHeader: headerText,
        schoolName: oldRow.schoolName,
        rfpNumber: oldRow.rfpNumber,
        rfpTitle: oldRow.rfpTitle,
        portalUrl: oldRow.rfpChangeId ? buildRfpPortalUrl(oldRow.rfpChangeId) : oldRow.portalUrl,
        assignmentKind: oldRow.assignmentKind,
        sheetStatusText: oldRow.sheetStatusText,
        status: isWebOnly ? "web_only" : "pending_write",
        assignedAt: now,
        reassignedFromId: oldRow.id,
        isTest: oldRow.isTest,
      })
      .returning();

    return created!;
  });
}

export interface FlushSheetResult {
  skipped: boolean;
  reason?: string;
  written: number;
  failed: number;
  positions: Array<{ id: number; tabName: string; rowNumber: number; index: number; dateHeader: string }>;
  errors: Array<{ tabName: string; error: string }>;
}

/**
 * Flushes pending_write (and optionally failed) assignment rows to Google Sheets
 * in assignment order, batching rows per tab and reading Column A before each tab write.
 * Serializes within the process and acquires a transaction-pinned PostgreSQL advisory lock
 * when a pool is available so concurrent workers, webhook drains, and API flushes cannot race.
 */
export async function flushPendingAssignmentsToSheet(options: {
  adapter?: AssignSheetAdapter;
  includeFailed?: boolean;
  ignoreEnabledFlag?: boolean;
} = {}): Promise<FlushSheetResult> {
  const prevInFlight = flushSheetInFlight;
  let releaseInFlight!: () => void;
  flushSheetInFlight = new Promise<void>((resolve) => {
    releaseInFlight = resolve;
  });
  await prevInFlight;

  let lockClient: import("pg").PoolClient | null = null;
  let hasTxLock = false;
  try {
    let getPoolFn: (() => import("pg").Pool) | undefined;
    try {
      const dbMod = dbNamespace as { getPool?: () => import("pg").Pool };
      if (typeof dbMod.getPool === "function") {
        getPoolFn = dbMod.getPool;
      }
    } catch {
      // Test mocks for "@/db" omit getPool
      getPoolFn = undefined;
    }

    if (getPoolFn) {
      try {
        lockClient = await getPoolFn().connect();
        await lockClient.query("BEGIN");
        await lockClient.query("SELECT pg_advisory_xact_lock(918273646)");
        hasTxLock = true;
      } catch (err) {
        if (lockClient) {
          await lockClient.query("ROLLBACK").catch(() => { });
          lockClient.release();
          lockClient = null;
        }
        return {
          skipped: true,
          reason: `Failed to acquire sheet write lock: ${err instanceof Error ? err.message : String(err)}`,
          written: 0,
          failed: 0,
          positions: [],
          errors: [],
        };
      }
    }

    try {
      return await flushPendingAssignmentsToSheetInner(options);
    } finally {
      if (lockClient) {
        if (hasTxLock) {
          await lockClient.query("COMMIT").catch(() => { });
        }
        lockClient.release();
      }
    }
  } finally {
    releaseInFlight();
  }
}

async function flushPendingAssignmentsToSheetInner(options: {
  adapter?: AssignSheetAdapter;
  includeFailed?: boolean;
  ignoreEnabledFlag?: boolean;
} = {}): Promise<FlushSheetResult> {
  const db = getDb();

  if (!options.ignoreEnabledFlag) {
    const enabled = await isSheetAssignWriteEnabled();
    if (!enabled) {
      return {
        skipped: true,
        reason: "SHEETS_ASSIGN_ENABLED is off",
        written: 0,
        failed: 0,
        positions: [],
        errors: [],
      };
    }
  }

  let adapter = options.adapter;
  if (!adapter) {
    const sheetId = (process.env.GOOGLE_ASSIGN_SHEET_ID ?? "").trim();
    const creds = loadGoogleServiceAccountCredentials();
    if (!sheetId || !creds) {
      const msg = "GOOGLE_ASSIGN_SHEET_ID or Google service account credentials not configured";
      return { skipped: true, reason: msg, written: 0, failed: 0, positions: [], errors: [] };
    }
    adapter = createGoogleAssignSheetAdapter(sheetId, creds.credentials);
  }

  const statusesToWrite = options.includeFailed ? ["pending_write", "failed"] : ["pending_write"];
  const pendingRows = await db
    .select()
    .from(schema.rfpAssignments)
    .where(and(inArray(schema.rfpAssignments.status, statusesToWrite), eq(schema.rfpAssignments.isTest, false)))
    .orderBy(asc(schema.rfpAssignments.assignedAt), asc(schema.rfpAssignments.id));

  if (pendingRows.length === 0) {
    return { skipped: false, written: 0, failed: 0, positions: [], errors: [] };
  }

  const byTab = new Map<string, Array<typeof schema.rfpAssignments.$inferSelect>>();
  for (const row of pendingRows) {
    const list = byTab.get(row.tabName) ?? [];
    list.push(row);
    byTab.set(row.tabName, list);
  }

  let sheetMap: Map<string, number>;
  try {
    sheetMap = await adapter.ensureTabs([...byTab.keys()]);
  } catch (err) {
    const msg = sanitizeSheetError(err);
    await db
      .update(schema.assignmentSettings)
      .set({ lastError: msg, lastErrorAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.assignmentSettings.id, 1));
    return {
      skipped: false,
      written: 0,
      failed: pendingRows.length,
      positions: [],
      errors: [{ tabName: "*", error: msg }],
    };
  }

  let written = 0;
  let failed = 0;
  const positions: FlushSheetResult["positions"] = [];
  const errors: FlushSheetResult["errors"] = [];
  const writtenAutoCandidates: Array<typeof schema.rfpAssignments.$inferSelect> = [];

  const [settingsRow] = await db
    .select({ sheetSchemaVersion: schema.assignmentSettings.sheetSchemaVersion })
    .from(schema.assignmentSettings)
    .where(eq(schema.assignmentSettings.id, 1))
    .limit(1);
  const useStatusColumn = (settingsRow?.sheetSchemaVersion ?? 2) >= 2;
  const lastColLetter = useStatusColumn ? "F" : "E";

  for (const [tabName, rows] of byTab.entries()) {
    try {
      const existingRows = await adapter.getRangeValues(formatTabRange(tabName, "A:Z"));
      const { state, hasDataWithoutHeader } = parseTabSheetRowsInternal(existingRows);
      let lastUsedRow = state.lastUsedRow;
      let currentHeader = state.currentHeader;
      let lastIndex = state.lastIndexInCurrentBlock;

      // Index existing Sheet entries on this tab by rfpChangeId (/rfp/<id>) and Column D URL
      // so interrupted DB updates, concurrent flushes, or restored assignments never write duplicate rows.
      const existingByChangeId = new Map<
        number,
        { rowNumber: number; index: number | null; portalUrl: string }
      >();
      const existingByPortalUrl = new Map<
        string,
        { rowNumber: number; index: number | null; portalUrl: string }
      >();
      for (let idx0 = 0; idx0 < existingRows.length; idx0++) {
        const rv = existingRows[idx0] ?? [];
        const colA = String(rv[0] ?? "").trim();
        const colD = String(rv[3] ?? "").trim();
        if (!colD || /^rfp\s*monitor\s*link$/i.test(colD)) continue;
        const parsedIdx = colA ? parseRowIndexNumber(colA) : null;
        const info = { rowNumber: idx0 + 1, index: parsedIdx, portalUrl: colD };
        const m = colD.match(/\/rfp\/(\d+)(?:[/?#].*)?$/i);
        if (m) {
          const cid = Number(m[1]);
          if (Number.isInteger(cid) && cid > 0 && !existingByChangeId.has(cid)) {
            existingByChangeId.set(cid, info);
          }
        }
        const urlKey = colD.toLowerCase();
        if (!existingByPortalUrl.has(urlKey)) {
          existingByPortalUrl.set(urlKey, info);
        }
      }

      const valueUpdates: Array<{ range: string; values: Array<Array<string | number>> }> = [];
      const headersToFormat: number[] = []; // 0-based row indices
      const planned: Array<{
        id: number;
        rowNumber: number;
        index: number;
        dateHeader: string;
        portalUrl: string;
      }> = [];
      const dedupedMatched: Array<{
        id: number;
        rowNumber: number;
        index: number | null;
        dateHeader: string;
        portalUrl: string;
      }> = [];
      const plannedByChangeId = new Map<
        number,
        { rowNumber: number; index: number; portalUrl: string }
      >();
      const plannedByPortalUrl = new Map<
        string,
        { rowNumber: number; index: number; portalUrl: string }
      >();

      // Group contiguous writes into blocks
      let batchStartRow = 0;
      let batchRows: Array<Array<string | number>> = [];
      const flushBatchBuffer = () => {
        if (batchRows.length > 0 && batchStartRow > 0) {
          const endRow = batchStartRow + batchRows.length - 1;
          valueUpdates.push({
            range: formatTabRange(tabName, `A${batchStartRow}:${lastColLetter}${endRow}`),
            values: batchRows,
          });
          batchStartRow = 0;
          batchRows = [];
        }
      };

      const liveBase = getPublicBaseUrl();
      for (const row of rows) {
        const effectivePortalUrl =
          row.rfpChangeId &&
          (!row.portalUrl || !isNonProductionPortalUrl(liveBase))
            ? buildRfpPortalUrl(row.rfpChangeId, liveBase)
            : row.portalUrl;
        const normalizedUrlKey = effectivePortalUrl.trim().toLowerCase();
        const existingMatch =
          (row.rfpChangeId != null ? existingByChangeId.get(row.rfpChangeId) : undefined) ??
          (normalizedUrlKey ? existingByPortalUrl.get(normalizedUrlKey) : undefined) ??
          (row.rfpChangeId != null ? plannedByChangeId.get(row.rfpChangeId) : undefined) ??
          (normalizedUrlKey ? plannedByPortalUrl.get(normalizedUrlKey) : undefined);

        if (existingMatch) {
          dedupedMatched.push({
            id: row.id,
            rowNumber: existingMatch.rowNumber,
            index: existingMatch.index,
            dateHeader: row.dateHeader,
            portalUrl: effectivePortalUrl || existingMatch.portalUrl,
          });
          continue;
        }

        if (!currentHeader || !headersRepresentSameBlock(currentHeader.text, row.dateHeader)) {
          // If we need a blank separator row before the new header, flush previous batch first
          if (lastUsedRow > 0) {
            flushBatchBuffer();
          }
          const headerRow1 =
            lastUsedRow === 0
              ? 1
              : !currentHeader && !hasDataWithoutHeader
                ? lastUsedRow + 1
                : lastUsedRow + 2;
          if (batchStartRow === 0) batchStartRow = headerRow1;
          batchRows.push(
            useStatusColumn
              ? [row.dateHeader, "", "", "", "", ""]
              : [row.dateHeader, "", "", "", ""]
          );
          headersToFormat.push(headerRow1 - 1);
          currentHeader = { row: headerRow1, text: row.dateHeader };
          lastUsedRow = headerRow1;
          lastIndex = 0;
        }

        const targetRow1 = lastUsedRow + 1;
        const nextIdx = lastIndex + 1;
        if (batchStartRow === 0) batchStartRow = targetRow1;
        batchRows.push(
          useStatusColumn
            ? [nextIdx, row.schoolName, row.rfpNumber, effectivePortalUrl, row.rfpTitle, row.sheetStatusText || "New"]
            : [nextIdx, row.schoolName, row.rfpNumber, effectivePortalUrl, row.rfpTitle]
        );
        const plannedEntry = {
          id: row.id,
          rowNumber: targetRow1,
          index: nextIdx,
          dateHeader: row.dateHeader,
          portalUrl: effectivePortalUrl,
        };
        planned.push(plannedEntry);
        if (row.rfpChangeId != null) {
          plannedByChangeId.set(row.rfpChangeId, {
            rowNumber: targetRow1,
            index: nextIdx,
            portalUrl: effectivePortalUrl,
          });
        }
        if (normalizedUrlKey) {
          plannedByPortalUrl.set(normalizedUrlKey, {
            rowNumber: targetRow1,
            index: nextIdx,
            portalUrl: effectivePortalUrl,
          });
        }
        lastUsedRow = targetRow1;
        lastIndex = nextIdx;
      }
      flushBatchBuffer();

      if (valueUpdates.length > 0) {
        await adapter.batchUpdateValues(valueUpdates);
      }

      // Persist "written" status immediately after Google Sheets accepts the row values
      // (before header styling) so styling failures never cause retry duplicates.
      const now = new Date();
      for (const p of planned) {
        await db
          .update(schema.rfpAssignments)
          .set({
            status: "written",
            sheetRowNumber: p.rowNumber,
            sheetIndex: p.index,
            portalUrl: p.portalUrl,
            writtenAt: now,
            lastError: "",
            writeAttempts: sql`${schema.rfpAssignments.writeAttempts} + 1`,
          })
          .where(eq(schema.rfpAssignments.id, p.id));
        positions.push({ id: p.id, tabName, rowNumber: p.rowNumber, index: p.index, dateHeader: p.dateHeader });
        written++;
      }

      for (const m of dedupedMatched) {
        await db
          .update(schema.rfpAssignments)
          .set({
            status: "written",
            sheetRowNumber: m.rowNumber,
            ...(m.index != null ? { sheetIndex: m.index } : {}),
            portalUrl: m.portalUrl,
            writtenAt: now,
            lastError: "",
          })
          .where(eq(schema.rfpAssignments.id, m.id));
      }

      if (headersToFormat.length > 0) {
        const tabSheetId = sheetMap.get(tabName);
        if (typeof tabSheetId === "number") {
          for (const rowIdx0 of headersToFormat) {
            try {
              await adapter.formatDateHeaderRow(tabSheetId, rowIdx0);
            } catch (fmtErr) {
              console.warn(
                `[sheets] Non-fatal header format failure on ${tabName} row ${rowIdx0 + 1}:`,
                fmtErr instanceof Error ? fmtErr.message : fmtErr
              );
            }
          }
        }
      }

      const writtenPlannedIds = new Set(planned.map((p) => p.id));
      const writtenAutoRows = rows.filter(
        (r) =>
          writtenPlannedIds.has(r.id) &&
          r.assignmentKind === "initial" &&
          r.reassignedFromId == null &&
          !manualClaimAssignmentIds.has(r.id)
      );
      if (writtenAutoRows.length > 0) {
        writtenAutoCandidates.push(...writtenAutoRows);
      }
    } catch (err) {
      const msg = sanitizeSheetError(err);
      errors.push({ tabName, error: msg });
      const ids = rows.map((r) => r.id);
      await db
        .update(schema.rfpAssignments)
        .set({
          status: "failed",
          lastError: msg,
          writeAttempts: sql`${schema.rfpAssignments.writeAttempts} + 1`,
        })
        .where(inArray(schema.rfpAssignments.id, ids));
      await db
        .update(schema.assignmentSettings)
        .set({ lastError: msg, lastErrorAt: new Date(), updatedAt: new Date() })
        .where(eq(schema.assignmentSettings.id, 1));
      failed += rows.length;
    }
  }

  if (writtenAutoCandidates.length > 0) {
    const manualChangeIds = new Set<number>();
    const changeIds = Array.from(
      new Set(
        writtenAutoCandidates
          .map((r) => r.rfpChangeId)
          .filter((id): id is number => id != null)
      )
    );
    if (changeIds.length > 0) {
      const changeRows = await Promise.resolve(
        db
          .select({
            id: schema.rfpChanges.id,
            adminCorrected: schema.rfpChanges.adminCorrected,
          })
          .from(schema.rfpChanges)
          .where(inArray(schema.rfpChanges.id, changeIds))
      ).catch(() => []);
      for (const cr of changeRows) {
        if ((cr as { id?: number; adminCorrected?: boolean }).adminCorrected && cr.id != null) {
          manualChangeIds.add(cr.id);
        }
      }
    }
    const eligibleWrittenAuto = writtenAutoCandidates
      .filter((r) => r.rfpChangeId == null || !manualChangeIds.has(r.rfpChangeId))
      .sort((a, b) => a.assignedAt.getTime() - b.assignedAt.getTime() || a.id - b.id);
    const lastWrittenAuto = eligibleWrittenAuto[eligibleWrittenAuto.length - 1];
    if (lastWrittenAuto) {
      await db
        .update(schema.assignmentSettings)
        .set({ lastAssignedAssigneeId: lastWrittenAuto.assigneeId, updatedAt: new Date() })
        .where(eq(schema.assignmentSettings.id, 1));
    }
  }

  if (errors.length === 0) {
    await db
      .update(schema.assignmentSettings)
      .set({ lastError: "", updatedAt: new Date() })
      .where(eq(schema.assignmentSettings.id, 1));
  }

  const liveBaseForAutoHeal = getPublicBaseUrl();
  if (
    written > 0 &&
    !isNonProductionPortalUrl(liveBaseForAutoHeal) &&
    lastAutoStaleRewriteHost !== liveBaseForAutoHeal
  ) {
    lastAutoStaleRewriteHost = liveBaseForAutoHeal;
    await rewriteWrittenAssignmentLinksInSheet({
      baseUrl: liveBaseForAutoHeal,
      onlyStale: true,
      adapter,
    }).catch(() => null);
  }

  return { skipped: false, written, failed, positions, errors };
}

/**
 * Selects eligible un-assigned new_rfp rows (default view, not test data, not hidden, not past due)
 * ordered newest by detectedAt first, and assigns up to `limit` of them round-robin.
 */
export async function findLatestEligibleNewRfps(options: {
  limit?: number;
  since?: Date;
} = {}): Promise<
  Array<{
    id: number;
    schoolName: string;
    rfpId: string;
    rfpTitle: string;
    dueDate: string;
    detectedAt: Date;
    canonicalIdentity: string;
  }>
> {
  const db = getDb();
  const todayIst = getTodayIstIso();
  const conditions = [
    eq(schema.rfpChanges.changeType, "new_rfp"),
    eq(schema.rfpChanges.needsReview, false),
    or(eq(schema.schools.isTest, false), isNull(schema.schools.id)),
    or(
      isNull(schema.rfpChanges.dueDateParsed),
      eq(schema.rfpChanges.dueDateParsed, ""),
      sql`${schema.rfpChanges.dueDateParsed} >= ${todayIst}`
    ),
  ];
  if (options.since) {
    conditions.push(sql`${schema.rfpChanges.detectedAt} >= ${options.since}`);
  }

  const rows = await db
    .select({
      change: schema.rfpChanges,
      school: schema.schools,
      rfp: schema.rfps,
    })
    .from(schema.rfpChanges)
    .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
    .where(and(...conditions))
    .orderBy(desc(schema.rfpChanges.detectedAt), desc(schema.rfpChanges.id))
    .limit((options.limit ?? 50) * 4);

  const existingAssignments = await db
    .select({ canonicalIdentity: schema.rfpAssignments.canonicalIdentity })
    .from(schema.rfpAssignments)
    .where(ne(schema.rfpAssignments.status, "reassigned"));
  const assignedSet = new Set(existingAssignments.map((a) => a.canonicalIdentity));

  const seenInBatch = new Set<string>();
  const eligible: Array<{
    id: number;
    schoolName: string;
    rfpId: string;
    rfpTitle: string;
    dueDate: string;
    detectedAt: Date;
    canonicalIdentity: string;
  }> = [];

  for (const r of rows) {
    const schoolName = r.school?.name ?? (r.change.agencyName || "Unknown School");
    const canonicalIdentity = computeAssignmentCanonicalIdentity({
      rfpCanonicalKey: r.rfp?.canonicalKey,
      agencyId: r.change.agencyId ?? r.rfp?.agencyId ?? r.school?.agencyId ?? null,
      schoolName,
      rfpNumber: r.change.rfpId,
      rfpTitle: r.change.rfpTitle,
      dueDate: r.change.dueDate,
    });
    if (assignedSet.has(canonicalIdentity) || seenInBatch.has(canonicalIdentity)) continue;
    seenInBatch.add(canonicalIdentity);
    eligible.push({
      id: r.change.id,
      schoolName,
      rfpId: r.change.rfpId,
      rfpTitle: r.change.rfpTitle || r.change.summary,
      dueDate: r.change.dueDate,
      detectedAt: r.change.detectedAt,
      canonicalIdentity,
    });
    if (options.limit && eligible.length >= options.limit) break;
  }

  return eligible;
}

export async function rewriteWrittenAssignmentLinksInSheet(options: {
  baseUrl?: string;
  onlyStale?: boolean;
  adapter?: AssignSheetAdapter;
} = {}): Promise<{ rewritten: number; totalWritten: number; baseUrl: string }> {
  const resolvedBaseUrl = getPublicBaseUrl(options.baseUrl);
  let adapter = options.adapter;
  if (!adapter) {
    const sheetId = (process.env.GOOGLE_ASSIGN_SHEET_ID ?? "").trim();
    const creds = loadGoogleServiceAccountCredentials();
    if (!sheetId || !creds) {
      throw new Error(
        creds === null && sheetId
          ? "Google service account credentials are not configured."
          : "GOOGLE_ASSIGN_SHEET_ID and Google service account credentials are required."
      );
    }
    adapter = createGoogleAssignSheetAdapter(sheetId, creds.credentials);
  }

  const db = getDb();
  const [rows, assignees] = await Promise.all([
    db
      .select()
      .from(schema.rfpAssignments)
      .where(
        and(
          eq(schema.rfpAssignments.status, "written"),
          eq(schema.rfpAssignments.isTest, false),
          isNotNull(schema.rfpAssignments.rfpChangeId)
        )
      )
      .orderBy(asc(schema.rfpAssignments.tabName), asc(schema.rfpAssignments.sheetRowNumber)),
    db
      .select({ tabName: schema.assignmentAssignees.tabName })
      .from(schema.assignmentAssignees),
  ]);

  const tabSet = new Set<string>();
  for (const a of assignees) {
    if (a.tabName) tabSet.add(a.tabName);
  }
  for (const r of rows) {
    if (r.tabName) tabSet.add(r.tabName);
  }

  const updatesByCellKey = new Map<
    string,
    { range: string; values: Array<Array<string | number>> }
  >();
  const sheetRowsByTab = new Map<string, string[][]>();

  for (const tabName of tabSet) {
    try {
      const sheetRows = await adapter.getRangeValues(formatTabRange(tabName, "A:E"));
      sheetRowsByTab.set(tabName, sheetRows);

      // Scan every Column D cell directly so even shifted rows (e.g. after adding SR. NO.)
      // or old localhost/ngrok URLs get rewritten in-place to the current host.
      for (let idx0 = 0; idx0 < sheetRows.length; idx0++) {
        const rowVals = sheetRows[idx0] ?? [];
        const cellD = String(rowVals[3] ?? "").trim();
        const match = cellD.match(/\/rfp\/(\d+)(?:[/?#].*)?$/i);
        if (!match) continue;
        const changeId = Number(match[1]);
        if (!Number.isInteger(changeId) || changeId <= 0) continue;
        const nextUrl = buildRfpPortalUrl(changeId, resolvedBaseUrl);
        if (options.onlyStale && cellD === nextUrl) continue;
        if (cellD !== nextUrl) {
          const row1 = idx0 + 1;
          updatesByCellKey.set(`${tabName}!D${row1}`, {
            range: formatTabRange(tabName, `D${row1}`),
            values: [[nextUrl]],
          });
        }
      }
    } catch {
      // Tab may not exist yet in Google Sheets; skip gracefully
    }
  }

  const dbSyncTargets: Array<{ id: number; portalUrl: string; sheetRowNumber?: number }> = [];
  for (const r of rows) {
    if (!r.rfpChangeId) continue;
    const nextUrl = buildRfpPortalUrl(r.rfpChangeId, resolvedBaseUrl);
    const sheetRows = sheetRowsByTab.get(r.tabName);
    let matchedRow1 = r.sheetRowNumber ?? null;

    if (sheetRows) {
      const rowMatchesDb = (rowVals: string[] | undefined): boolean => {
        if (!rowVals) return false;
        const colB = String(rowVals[1] ?? "").trim();
        const colD = String(rowVals[3] ?? "").trim();
        const colE = String(rowVals[4] ?? "").trim();
        if (new RegExp(`/rfp/${r.rfpChangeId}(?:[/?#]|$)`, "i").test(colD)) return true;
        return Boolean(
          r.schoolName && colB === r.schoolName && (!r.rfpTitle || colE === r.rfpTitle)
        );
      };

      if (!matchedRow1 || !rowMatchesDb(sheetRows[matchedRow1 - 1])) {
        const foundIdx0 = sheetRows.findIndex((rv) => rowMatchesDb(rv));
        matchedRow1 = foundIdx0 >= 0 ? foundIdx0 + 1 : null;
      }

      if (matchedRow1) {
        const existingCellD = String(sheetRows[matchedRow1 - 1]?.[3] ?? "").trim();
        if (existingCellD !== nextUrl || !options.onlyStale) {
          updatesByCellKey.set(`${r.tabName}!D${matchedRow1}`, {
            range: formatTabRange(r.tabName, `D${matchedRow1}`),
            values: [[nextUrl]],
          });
        }
      }
    } else if (matchedRow1 && (!options.onlyStale || r.portalUrl !== nextUrl)) {
      updatesByCellKey.set(`${r.tabName}!D${matchedRow1}`, {
        range: formatTabRange(r.tabName, `D${matchedRow1}`),
        values: [[nextUrl]],
      });
    }

    if (r.portalUrl !== nextUrl || (matchedRow1 && matchedRow1 !== r.sheetRowNumber)) {
      dbSyncTargets.push({
        id: r.id,
        portalUrl: nextUrl,
        ...(matchedRow1 && matchedRow1 !== r.sheetRowNumber ? { sheetRowNumber: matchedRow1 } : {}),
      });
    }
  }

  const updates = Array.from(updatesByCellKey.values());
  if (updates.length > 0) {
    await adapter.batchUpdateValues(updates);
  }

  for (const t of dbSyncTargets) {
    await db
      .update(schema.rfpAssignments)
      .set({
        portalUrl: t.portalUrl,
        ...(t.sheetRowNumber ? { sheetRowNumber: t.sheetRowNumber } : {}),
      })
      .where(eq(schema.rfpAssignments.id, t.id));
  }

  return { rewritten: updates.length, totalWritten: rows.length, baseUrl: resolvedBaseUrl };
}
