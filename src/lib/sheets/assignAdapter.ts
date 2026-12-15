import { google } from "googleapis";
import { loadGoogleServiceAccountCredentials } from "./credentials";

export interface AssignSheetAdapter {
  getSheetMap(): Promise<Map<string, number>>;
  ensureTabs(tabNames: string[]): Promise<Map<string, number>>;
  getRangeValues(range: string): Promise<string[][]>;
  appendRange(range: string, rows: Array<Array<string | number>>): Promise<void>;
  batchUpdateValues(data: Array<{ range: string; values: Array<Array<string | number>> }>): Promise<void>;
  formatDateHeaderRow(sheetId: number, rowIndex0: number): Promise<void>;
  deleteRows(sheetId: number, startRowIndex0: number, endRowIndex0: number): Promise<void>;
}

function quoteSheetName(tabName: string): string {
  return `'${tabName.replace(/'/g, "''")}'`;
}

export function formatTabRange(tabName: string, a1Range: string): string {
  return `${quoteSheetName(tabName)}!${a1Range}`;
}

export function createGoogleAssignSheetAdapter(
  sheetId: string,
  credentials: Record<string, unknown>
): AssignSheetAdapter {
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const sheets = google.sheets({ version: "v4", auth });

  async function getSheetMap(): Promise<Map<string, number>> {
    const meta = await sheets.spreadsheets.get({ spreadsheetId: sheetId });
    const map = new Map<string, number>();
    for (const s of meta.data.sheets ?? []) {
      const title = s.properties?.title;
      const sid = s.properties?.sheetId;
      if (title && typeof sid === "number") {
        map.set(title, sid);
      }
    }
    return map;
  }

  return {
    getSheetMap,
    async ensureTabs(tabNames: string[]) {
      let map = await getSheetMap();
      const missing = tabNames.filter((t) => !map.has(t));
      if (missing.length > 0) {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId: sheetId,
          requestBody: {
            requests: missing.map((title) => ({ addSheet: { properties: { title } } })),
          },
        });
        map = await getSheetMap();
      }
      return map;
    },
    async getRangeValues(range: string) {
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId: sheetId,
        range,
      });
      return (res.data.values as string[][] | undefined) ?? [];
    },
    async appendRange(range: string, rows: Array<Array<string | number>>) {
      if (rows.length === 0) return;
      await sheets.spreadsheets.values.append({
        spreadsheetId: sheetId,
        range,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: rows },
      });
    },
    async batchUpdateValues(data: Array<{ range: string; values: Array<Array<string | number>> }>) {
      if (data.length === 0) return;
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: sheetId,
        requestBody: {
          valueInputOption: "USER_ENTERED",
          data,
        },
      });
    },
    async formatDateHeaderRow(tabSheetId: number, rowIndex0: number) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: sheetId,
        requestBody: {
          requests: [
            {
              mergeCells: {
                range: {
                  sheetId: tabSheetId,
                  startRowIndex: rowIndex0,
                  endRowIndex: rowIndex0 + 1,
                  startColumnIndex: 0,
                  endColumnIndex: 5,
                },
                mergeType: "MERGE_ALL",
              },
            },
            {
              repeatCell: {
                range: {
                  sheetId: tabSheetId,
                  startRowIndex: rowIndex0,
                  endRowIndex: rowIndex0 + 1,
                  startColumnIndex: 0,
                  endColumnIndex: 5,
                },
                cell: {
                  userEnteredFormat: {
                    backgroundColor: { red: 1, green: 0.949, blue: 0.4 },
                    horizontalAlignment: "CENTER",
                    textFormat: { bold: true },
                  },
                },
                fields: "userEnteredFormat(backgroundColor,horizontalAlignment,textFormat.bold)",
              },
            },
          ],
        },
      });
    },
    async deleteRows(tabSheetId: number, startRowIndex0: number, endRowIndex0: number) {
      if (endRowIndex0 <= startRowIndex0) return;
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: sheetId,
        requestBody: {
          requests: [
            {
              deleteDimension: {
                range: {
                  sheetId: tabSheetId,
                  dimension: "ROWS",
                  startIndex: startRowIndex0,
                  endIndex: endRowIndex0,
                },
              },
            },
          ],
        },
      });
    },
  };
}

export interface AssignSheetStartupResult {
  ok: boolean;
  configured: boolean;
  clientEmail?: string;
  tabsPresent?: string[];
  tabsMissing?: string[];
  message: string;
}

/**
 * Checks that service account credentials are readable and valid, and that the
 * service account can open GOOGLE_ASSIGN_SHEET_ID and see the required tabs.
 * Never prints or logs secrets, key contents, key file paths, or URLs.
 */
export async function checkAssignSheetStartup(
  expectedTabs: string[] = ["daksh", "vansh", "priyansh"]
): Promise<AssignSheetStartupResult> {
  const sheetId = (process.env.GOOGLE_ASSIGN_SHEET_ID ?? "").trim();
  const enabled = process.env.SHEETS_ASSIGN_ENABLED === "true";

  let loaded: ReturnType<typeof loadGoogleServiceAccountCredentials> = null;
  try {
    loaded = loadGoogleServiceAccountCredentials();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid Google service account configuration";
    return { ok: false, configured: false, message: msg };
  }

  if (!loaded || !sheetId) {
    const missing: string[] = [];
    if (!loaded) missing.push("GOOGLE_SERVICE_ACCOUNT_FILE or GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!sheetId) missing.push("GOOGLE_ASSIGN_SHEET_ID");
    const msg = `Assignment sheet not configured (missing: ${missing.join(", ")}).`;
    return {
      ok: !enabled,
      configured: false,
      clientEmail: loaded?.clientEmail,
      message: msg,
    };
  }

  try {
    const adapter = createGoogleAssignSheetAdapter(sheetId, loaded.credentials);
    const map = await adapter.getSheetMap();
    const tabsPresent = expectedTabs.filter((t) => map.has(t));
    const tabsMissing = expectedTabs.filter((t) => !map.has(t));
    return {
      ok: true,
      configured: true,
      clientEmail: loaded.clientEmail,
      tabsPresent,
      tabsMissing,
      message:
        tabsMissing.length === 0
          ? `Assignment sheet accessible (service account: ${loaded.clientEmail}; tabs present: ${tabsPresent.join(", ")})`
          : `Assignment sheet accessible (service account: ${loaded.clientEmail}; tabs present: ${tabsPresent.join(", ") || "none"}; missing tabs will be created on write: ${tabsMissing.join(", ")})`,
    };
  } catch (err) {
    const status = (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
    const rawMsg = err instanceof Error ? err.message : "Unknown Google Sheets error";
    const hint =
      status === 403 || status === 404 || /permission|not found|forbidden/i.test(rawMsg)
        ? `Share the assignment spreadsheet with service account email ${loaded.clientEmail} as Editor.`
        : rawMsg;
    return {
      ok: false,
      configured: true,
      clientEmail: loaded.clientEmail,
      message: `Cannot open GOOGLE_ASSIGN_SHEET_ID (service account: ${loaded.clientEmail}): ${hint}`,
    };
  }
}
