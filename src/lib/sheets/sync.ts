import { google } from "googleapis";
import { and, eq, inArray, isNull, or, gt } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { warnOnce } from "@/lib/env";
import { loadGoogleServiceAccountCredentials } from "./credentials";
import { DEFAULT_VISIBLE_CHANGE_TYPES } from "@/config/classifier";
import { getDisplayStatusLabel } from "@/lib/pipeline/updateLabels";

export interface SheetsApiAdapter {
  ensureTabs(tabNames: string[]): Promise<void>;
  getColumnValues(range: string): Promise<string[][]>;
  appendRows(range: string, rows: string[][]): Promise<void>;
  updateRows(data: Array<{ range: string; values: string[][] }>): Promise<void>;
}

const TABS = {
  RFP_CHANGES: "RFP Changes",
  NEEDS_REVIEW: "Needs Review",
  ERRORS: "Errors",
} as const;

const CHANGE_HEADERS = [
  "Change Key",
  "Owner",
  "Detected At (UTC)",
  "School Name",
  "School URL",
  "PageCrawl Link",
  "Change Type",
  "RFP Title",
  "RFP ID",
  "Due Date",
  "Old Value",
  "New Value",
  "Summary",
  "Confidence",
  "Review Status",
  "Notes",
];

const NEEDS_REVIEW_HEADERS = [...CHANGE_HEADERS, "Changed Lines"];
const ERROR_HEADERS = ["Owner", "School Name", "School URL", "Status", "Error Message", "First Seen", "Last Seen"];

function formatChangedLinesForSheet(rawDiff: Record<string, unknown> | null | undefined): string {
  const rd = (rawDiff ?? {}) as { added_lines?: unknown; removed_lines?: unknown; edited_lines?: unknown };
  const lines: string[] = [];
  if (Array.isArray(rd.added_lines)) {
    for (const l of rd.added_lines) {
      const t = String(l ?? "").trim();
      if (t) lines.push(`+ ${t.slice(0, 140)}`);
    }
  }
  if (Array.isArray(rd.edited_lines)) {
    for (const e of rd.edited_lines as Array<{ old?: string; new?: string }>) {
      const t = `${String(e?.old ?? "").trim()} -> ${String(e?.new ?? "").trim()}`.trim();
      if (t && t !== "->") lines.push(`~ ${t.slice(0, 140)}`);
    }
  }
  if (Array.isArray(rd.removed_lines)) {
    for (const l of rd.removed_lines) {
      const t = String(l ?? "").trim();
      if (t) lines.push(`- ${t.slice(0, 140)}`);
    }
  }
  return lines.slice(0, 5).join("\n");
}

function loadCredentials(): Record<string, unknown> | null {
  return loadGoogleServiceAccountCredentials()?.credentials ?? null;
}

function createGoogleSheetsAdapter(sheetId: string, credentials: Record<string, unknown>): SheetsApiAdapter {
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const sheets = google.sheets({ version: "v4", auth });

  return {
    async ensureTabs(tabNames: string[]) {
      const meta = await sheets.spreadsheets.get({ spreadsheetId: sheetId });
      const existing = new Set(
        (meta.data.sheets ?? []).map((s) => s.properties?.title).filter(Boolean) as string[]
      );
      const requests = tabNames
        .filter((t) => !existing.has(t))
        .map((title) => ({ addSheet: { properties: { title } } }));
      if (requests.length > 0) {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId: sheetId,
          requestBody: { requests },
        });
      }
    },
    async getColumnValues(range: string) {
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId: sheetId,
        range,
      });
      return (res.data.values as string[][] | undefined) ?? [];
    },
    async appendRows(range: string, rows: string[][]) {
      if (rows.length === 0) return;
      await sheets.spreadsheets.values.append({
        spreadsheetId: sheetId,
        range,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: rows },
      });
    },
    async updateRows(data: Array<{ range: string; values: string[][] }>) {
      if (data.length === 0) return;
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: sheetId,
        requestBody: {
          valueInputOption: "USER_ENTERED",
          data,
        },
      });
    },
  };
}

export interface SheetSyncSummary {
  skipped?: boolean;
  changesSynced: number;
  needsReviewSynced: number;
  errorsSynced: number;
}

export async function runSheetSync(injectedAdapter?: SheetsApiAdapter): Promise<SheetSyncSummary> {
  const sheetId = process.env.GOOGLE_SHEET_ID ?? "";
  let adapter = injectedAdapter;

  if (!adapter) {
    const creds = loadCredentials();
    if (!creds || !sheetId) {
      warnOnce(
        "GOOGLE_SHEETS",
        "GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SHEET_ID is not set; skipping Google Sheet sync."
      );
      return { skipped: true, changesSynced: 0, needsReviewSynced: 0, errorsSynced: 0 };
    }
    adapter = createGoogleSheetsAdapter(sheetId, creds);
  }

  const db = getDb();
  const [run] = await db
    .insert(schema.jobRuns)
    .values({ jobType: "sheet_sync", status: "running", summary: {} })
    .returning();

  try {
    await adapter.ensureTabs([TABS.RFP_CHANGES, TABS.NEEDS_REVIEW, TABS.ERRORS]);

    // Ensure headers exist on each tab
    await ensureHeaderRow(adapter, TABS.RFP_CHANGES, CHANGE_HEADERS);
    await ensureHeaderRow(adapter, TABS.NEEDS_REVIEW, NEEDS_REVIEW_HEADERS);
    await ensureHeaderRow(adapter, TABS.ERRORS, ERROR_HEADERS);

    // Fetch unsynced or updated rfp_changes joined with schools + connection owner
    const pendingChanges = await db
      .select({
        change: schema.rfpChanges,
        school: schema.schools,
        ownerEmail: schema.users.email,
      })
      .from(schema.rfpChanges)
      .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .leftJoin(
        schema.pagecrawlConnections,
        eq(schema.rfpChanges.connectionId, schema.pagecrawlConnections.id)
      )
      .leftJoin(schema.users, eq(schema.pagecrawlConnections.ownerUserId, schema.users.id))
      .where(
        and(
          eq(schema.schools.isTest, false),
          or(
            inArray(schema.rfpChanges.changeType, [...DEFAULT_VISIBLE_CHANGE_TYPES]),
            eq(schema.rfpChanges.needsReview, true)
          ),
          or(
            isNull(schema.rfpChanges.sheetSyncedAt),
            gt(schema.rfpChanges.updatedAt, schema.rfpChanges.sheetSyncedAt)
          )
        )
      )
      .limit(500);

    const regularRows = pendingChanges.filter((r) => !r.change.needsReview);
    const reviewRows = pendingChanges.filter((r) => r.change.needsReview);

    const changesSynced = await syncChangeTab(
      adapter,
      TABS.RFP_CHANGES,
      regularRows.map(({ change, school, ownerEmail }) => [
        change.changeKey,
        ownerEmail ?? "",
        change.detectedAt.toISOString(),
        school.name,
        school.pageUrl,
        school.pagecrawlLink,
        getDisplayStatusLabel(change.changeType, change.needsReview),
        change.rfpTitle,
        change.rfpId,
        change.dueDate,
        change.oldValue,
        change.newValue,
        change.summary,
        String(change.confidence),
        change.reviewStatus,
        change.notes,
      ])
    );

    const needsReviewSynced = await syncChangeTab(
      adapter,
      TABS.NEEDS_REVIEW,
      reviewRows.map(({ change, school, ownerEmail }) => [
        change.changeKey,
        ownerEmail ?? "",
        change.detectedAt.toISOString(),
        school.name,
        school.pageUrl,
        school.pagecrawlLink,
        change.changeType === "new_rfp" ? "New RFP" : "Needs review",
        change.rfpTitle,
        change.rfpId,
        change.dueDate,
        change.oldValue,
        change.newValue,
        change.summary,
        String(change.confidence),
        change.reviewStatus,
        change.notes,
        formatChangedLinesForSheet(change.rawDiff),
      ])
    );

    if (pendingChanges.length > 0) {
      const ids = pendingChanges.map((r) => r.change.id);
      await db
        .update(schema.rfpChanges)
        .set({ sheetSyncedAt: new Date() })
        .where(inArray(schema.rfpChanges.id, ids));
    }

    // Sync pages needing attention (content-derived state, never PageCrawl status)
    const pendingAttention = await db
      .select({
        school: schema.schools,
        ownerEmail: schema.users.email,
      })
      .from(schema.schools)
      .leftJoin(
        schema.pagecrawlConnections,
        eq(schema.schools.connectionId, schema.pagecrawlConnections.id)
      )
      .leftJoin(schema.users, eq(schema.pagecrawlConnections.ownerUserId, schema.users.id))
      .where(
        and(
          eq(schema.schools.isTest, false),
          inArray(schema.schools.contentState, ["unreadable", "stale", "no_data"])
        )
      )
      .limit(500);

    const errorsSynced = await syncChangeTab(
      adapter,
      TABS.ERRORS,
      pendingAttention.map(({ school, ownerEmail }) => [
        ownerEmail ?? "",
        school.name,
        school.pageUrl,
        school.contentState,
        school.contentStateReason,
        school.createdAt.toISOString(),
        (school.lastContentSeenAt ?? school.updatedAt).toISOString(),
      ]),
      2 // Key by School URL (column C, index 2)
    );

    const summary = { changesSynced, needsReviewSynced, errorsSynced };
    await db
      .update(schema.jobRuns)
      .set({ status: "completed", summary, finishedAt: new Date() })
      .where(eq(schema.jobRuns.id, run.id));

    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(schema.jobRuns)
      .set({ status: "failed", summary: { error: message }, finishedAt: new Date() })
      .where(eq(schema.jobRuns.id, run.id));
    throw err;
  }
}

async function ensureHeaderRow(
  adapter: SheetsApiAdapter,
  tab: string,
  headers: string[]
): Promise<void> {
  const existing = await adapter.getColumnValues(`'${tab}'!A1:Z1`);
  if (existing.length === 0 || existing[0].length === 0) {
    await adapter.appendRows(`'${tab}'!A1`, [headers]);
  }
}

async function syncChangeTab(
  adapter: SheetsApiAdapter,
  tab: string,
  rows: string[][],
  keyColIndex = 0
): Promise<number> {
  if (rows.length === 0) return 0;

  const colLetter = String.fromCharCode(65 + keyColIndex);
  const existingKeys = await adapter.getColumnValues(`'${tab}'!${colLetter}:${colLetter}`);
  const rowIndexByKey = new Map<string, number>();
  existingKeys.forEach((row, idx) => {
    if (idx > 0 && row[0]) {
      rowIndexByKey.set(row[0], idx + 1); // 1-based Sheets row
    }
  });

  const toAppend: string[][] = [];
  const toUpdate: Array<{ range: string; values: string[][] }> = [];

  for (const row of rows) {
    const key = row[keyColIndex];
    const existingRowNum = rowIndexByKey.get(key);
    if (existingRowNum) {
      toUpdate.push({
        range: `'${tab}'!A${existingRowNum}`,
        values: [row],
      });
    } else {
      toAppend.push(row);
    }
  }

  if (toUpdate.length > 0) {
    await adapter.updateRows(toUpdate);
  }
  if (toAppend.length > 0) {
    await adapter.appendRows(`'${tab}'!A1`, toAppend);
  }

  return rows.length;
}
