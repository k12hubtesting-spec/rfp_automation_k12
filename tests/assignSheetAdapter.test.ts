import { beforeEach, describe, expect, it, vi } from "vitest";

const sheetMockState = vi.hoisted(() => ({
  sheets: [] as Array<{ properties: { title: string; sheetId: number } }>,
  valuesByRange: new Map<string, string[][]>(),
  batchUpdateCalls: [] as Array<Record<string, unknown>>,
  valuesBatchUpdateCalls: [] as Array<Record<string, unknown>>,
  failCopyPaste: false,
  nextSheetId: 100,
}));

vi.mock("googleapis", () => {
  return {
    google: {
      auth: {
        GoogleAuth: class MockGoogleAuth {},
      },
      sheets: () => ({
        spreadsheets: {
          get: async () => ({
            data: {
              sheets: sheetMockState.sheets,
            },
          }),
          values: {
            get: async ({ range }: { range: string }) => ({
              data: {
                values: sheetMockState.valuesByRange.get(range) ?? [],
              },
            }),
            append: async () => ({ data: {} }),
            batchUpdate: async ({ requestBody }: { requestBody: Record<string, unknown> }) => {
              sheetMockState.valuesBatchUpdateCalls.push(requestBody);
              const data = (requestBody.data as Array<{ range: string; values: string[][] }>) ?? [];
              for (const item of data) {
                sheetMockState.valuesByRange.set(item.range, item.values);
              }
              return { data: {} };
            },
          },
          batchUpdate: async ({ requestBody }: { requestBody: Record<string, unknown> }) => {
            const requests = (requestBody.requests as Array<Record<string, unknown>>) ?? [];
            if (sheetMockState.failCopyPaste && requests.some((r) => "copyPaste" in r)) {
              throw new Error("Simulated copyPaste dimension failure");
            }
            sheetMockState.batchUpdateCalls.push(requestBody);
            for (const req of requests) {
              if ("addSheet" in req) {
                const title = String(
                  ((req.addSheet as { properties?: { title?: string } }).properties?.title ?? "")
                );
                sheetMockState.sheets.push({
                  properties: { title, sheetId: sheetMockState.nextSheetId++ },
                });
              }
            }
            return { data: {} };
          },
        },
      }),
    },
  };
});

import {
  createGoogleAssignSheetAdapter,
  DEFAULT_ASSIGN_SHEET_HEADERS,
  isAssignHeaderRow,
} from "@/lib/sheets/assignAdapter";

describe("createGoogleAssignSheetAdapter header initialization", () => {
  beforeEach(() => {
    sheetMockState.sheets = [
      { properties: { title: "daksh", sheetId: 0 } },
      { properties: { title: "vansh", sheetId: 1500051679 } },
    ];
    sheetMockState.valuesByRange = new Map([
      ["'daksh'!A1:F1", [DEFAULT_ASSIGN_SHEET_HEADERS]],
      ["'vansh'!A1:F1", [DEFAULT_ASSIGN_SHEET_HEADERS]],
    ]);
    sheetMockState.batchUpdateCalls = [];
    sheetMockState.valuesBatchUpdateCalls = [];
    sheetMockState.failCopyPaste = false;
    sheetMockState.nextSheetId = 200;
  });

  it("uses bounded 1-row ranges for PASTE_NORMAL and PASTE_COLUMN_WIDTHS and freezes Row 1", async () => {
    const adapter = createGoogleAssignSheetAdapter("sheet-123", {});
    const res = await adapter.ensureTabWithHeader!("agrata");

    expect(res.created).toBe(true);
    expect(res.copiedFromTemplate).toBe(true);
    expect(res.insertedHeaderRow).toBe(false);

    const allRequests = sheetMockState.batchUpdateCalls.flatMap(
      (c) => (c.requests as Array<Record<string, unknown>>) ?? []
    );
    const pasteNormal = allRequests.find(
      (r) => "copyPaste" in r && (r.copyPaste as { pasteType?: string }).pasteType === "PASTE_NORMAL"
    )?.copyPaste as { source: Record<string, unknown>; destination: Record<string, unknown> } | undefined;
    const pasteWidths = allRequests.find(
      (r) =>
        "copyPaste" in r && (r.copyPaste as { pasteType?: string }).pasteType === "PASTE_COLUMN_WIDTHS"
    )?.copyPaste as { source: Record<string, unknown>; destination: Record<string, unknown> } | undefined;
    const freezeReq = allRequests.find((r) => "updateSheetProperties" in r)
      ?.updateSheetProperties as { properties?: { gridProperties?: { frozenRowCount?: number } } } | undefined;

    expect(pasteNormal?.source).toMatchObject({ startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 6 });
    expect(pasteNormal?.destination).toMatchObject({ startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 6 });
    expect(pasteWidths?.source).toMatchObject({ startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 6 });
    expect(pasteWidths?.destination).toMatchObject({ startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 6 });
    expect(freezeReq?.properties?.gridProperties?.frozenRowCount).toBe(1);
  });

  it("falls back to writing DEFAULT_ASSIGN_SHEET_HEADERS with blue styling if copyPaste fails", async () => {
    sheetMockState.failCopyPaste = true;
    const adapter = createGoogleAssignSheetAdapter("sheet-123", {});
    const res = await adapter.ensureTabWithHeader!("agrata");

    expect(res.created).toBe(true);
    expect(res.copiedFromTemplate).toBe(false);
    expect(sheetMockState.valuesByRange.get("'agrata'!A1:F1")).toEqual([DEFAULT_ASSIGN_SHEET_HEADERS]);

    const allRequests = sheetMockState.batchUpdateCalls.flatMap(
      (c) => (c.requests as Array<Record<string, unknown>>) ?? []
    );
    expect(allRequests.some((r) => "repeatCell" in r)).toBe(true);
    expect(allRequests.some((r) => "updateDimensionProperties" in r)).toBe(true);
  });

  it("inserts Row 1 above existing date/data rows when insertIfMissingHeader is enabled", async () => {
    sheetMockState.sheets.push({ properties: { title: "agrata", sheetId: 1051933141 } });
    sheetMockState.valuesByRange.set("'agrata'!A1:F1", [["Friday 12/18/2026"]]);

    const adapter = createGoogleAssignSheetAdapter("sheet-123", {});
    const res = await adapter.ensureTabWithHeader!("agrata", undefined, {
      insertIfMissingHeader: true,
    });

    expect(res.created).toBe(false);
    expect(res.copiedFromTemplate).toBe(true);
    expect(res.insertedHeaderRow).toBe(true);

    const allRequests = sheetMockState.batchUpdateCalls.flatMap(
      (c) => (c.requests as Array<Record<string, unknown>>) ?? []
    );
    const insertReq = allRequests.find((r) => "insertDimension" in r)?.insertDimension as
      | { range?: { sheetId?: number; dimension?: string; startIndex?: number; endIndex?: number } }
      | undefined;
    expect(insertReq?.range).toEqual({
      sheetId: 1051933141,
      dimension: "ROWS",
      startIndex: 0,
      endIndex: 1,
    });
  });

  it("initializes Row 1 header via ensureTabs even if the tab already existed empty", async () => {
    sheetMockState.sheets.push({ properties: { title: "agrata", sheetId: 1051933141 } });
    sheetMockState.failCopyPaste = true;

    const adapter = createGoogleAssignSheetAdapter("sheet-123", {});
    await adapter.ensureTabs(["agrata"]);

    expect(sheetMockState.valuesByRange.get("'agrata'!A1:F1")).toEqual([DEFAULT_ASSIGN_SHEET_HEADERS]);
  });

  it("detects valid assignment column header rows accurately", () => {
    expect(isAssignHeaderRow(["SR. NO.", "SCHOOL NANE", "RFP ID"])).toBe(true);
    expect(isAssignHeaderRow(["SR. NO.", "SCHOOL NAME", "RFP ID"])).toBe(true);
    expect(isAssignHeaderRow(["Friday 12/18/2026"])).toBe(false);
    expect(isAssignHeaderRow([])).toBe(false);
  });
});
