import "dotenv/config";
import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
  buildRfpPortalUrl,
  ensureAssignmentDefaults,
  parseTabSheetRows,
} from "@/lib/sheets/assign";
import {
  checkAssignSheetStartup,
  createGoogleAssignSheetAdapter,
  formatTabRange,
} from "@/lib/sheets/assignAdapter";
import { loadGoogleServiceAccountCredentials } from "@/lib/sheets/credentials";

const TEST_BLOCK_HEADER = "TEST 12/11/2026";

async function main() {
  const isClean = process.argv.includes("--clean");
  const sheetId = (process.env.GOOGLE_ASSIGN_SHEET_ID ?? "").trim();
  const creds = loadGoogleServiceAccountCredentials();
  if (!sheetId || !creds) {
    throw new Error("GOOGLE_ASSIGN_SHEET_ID and Google service account credentials are required.");
  }

  await ensureAssignmentDefaults();
  const db = getDb();
  const assignees = await db
    .select()
    .from(schema.assignmentAssignees)
    .where(eq(schema.assignmentAssignees.isActive, true))
    .orderBy(asc(schema.assignmentAssignees.sortOrder), asc(schema.assignmentAssignees.id));

  const tabNames = assignees.length > 0 ? assignees.map((a) => a.tabName) : ["daksh", "vansh", "priyansh"];
  const startup = await checkAssignSheetStartup(tabNames);
  console.log(`[sheets:assign-test] ${startup.message}`);
  if (!startup.ok) {
    process.exit(1);
  }

  const adapter = createGoogleAssignSheetAdapter(sheetId, creds.credentials);
  const sheetMap = await adapter.ensureTabs(tabNames);

  if (isClean) {
    for (const tabName of tabNames) {
      const tabSheetId = sheetMap.get(tabName);
      if (typeof tabSheetId !== "number") continue;
      const rows = await adapter.getRangeValues(formatTabRange(tabName, "A:E"));
      let startIdx0 = -1;
      let endIdx0 = -1;
      for (let i = 0; i < rows.length; i++) {
        const colA = String(rows[i]?.[0] ?? "").trim();
        if (colA === TEST_BLOCK_HEADER) {
          startIdx0 = i;
          endIdx0 = i + 1;
          // Include following test rows until blank or next header
          for (let j = i + 1; j < rows.length; j++) {
            const nextA = String(rows[j]?.[0] ?? "").trim();
            if (!nextA || !/^\d+$/.test(nextA)) break;
            endIdx0 = j + 1;
          }
          // Also remove preceding blank separator row if present
          if (startIdx0 > 0 && String(rows[startIdx0 - 1]?.[0] ?? "").trim() === "") {
            startIdx0 = startIdx0 - 1;
          }
          break;
        }
      }
      if (startIdx0 >= 0 && endIdx0 > startIdx0) {
        await adapter.deleteRows(tabSheetId, startIdx0, endIdx0);
        console.log(`[sheets:assign-test-clean] Removed TEST block from tab "${tabName}" (rows ${startIdx0 + 1}..${endIdx0}).`);
      } else {
        console.log(`[sheets:assign-test-clean] No TEST block found in tab "${tabName}".`);
      }
    }
    return;
  }

  for (const tabName of tabNames) {
    const rows = await adapter.getRangeValues(formatTabRange(tabName, "A:Z"));
    const state = parseTabSheetRows(tabName, rows);
    const headerRow1 =
      state.lastUsedRow === 0 ? 1 : !state.currentHeader ? state.lastUsedRow + 1 : state.lastUsedRow + 2;
    const dataRow1 = headerRow1 + 1;

    await adapter.batchUpdateValues([
      {
        range: formatTabRange(tabName, `A${headerRow1}:E${dataRow1}`),
        values: [
          [TEST_BLOCK_HEADER, "", "", "", ""],
          [1, "TEST Unified School District", `TEST-${tabName.toUpperCase()}-001`, buildRfpPortalUrl(0), `TEST Assignment Row (${tabName})`],
        ],
      },
    ]);

    const tabSheetId = sheetMap.get(tabName);
    if (typeof tabSheetId === "number") {
      await adapter.formatDateHeaderRow(tabSheetId, headerRow1 - 1);
    }

    console.log(`[sheets:assign-test] Wrote TEST block to "${tabName}" rows ${headerRow1}..${dataRow1}.`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[sheets:assign-test] Failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
