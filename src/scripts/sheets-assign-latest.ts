import "dotenv/config";
import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import {
  assignRfpChangeIfEligible,
  ensureAssignmentDefaults,
  findLatestEligibleNewRfps,
  flushPendingAssignmentsToSheet,
  isSheetAssignWriteEnabled,
} from "@/lib/sheets/assign";
import {
  checkAssignSheetStartup,
  createGoogleAssignSheetAdapter,
  formatTabRange,
} from "@/lib/sheets/assignAdapter";
import { loadGoogleServiceAccountCredentials } from "@/lib/sheets/credentials";

function parseArgs() {
  let count = 6;
  let dryRun = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg.startsWith("--count=")) {
      const n = Number(arg.slice("--count=".length));
      if (Number.isInteger(n) && n > 0) count = n;
    }
  }
  return { count, dryRun };
}

function redactPortalUrlForLog(rawUrl: string): string {
  const m = rawUrl.match(/\/rfp\/(\d+)/);
  return m ? `[portal:/rfp/${m[1]}]` : rawUrl ? "[link]" : "";
}

async function main() {
  const { count, dryRun } = parseArgs();
  await ensureAssignmentDefaults();
  const db = getDb();

  const [settings] = await db
    .select()
    .from(schema.assignmentSettings)
    .where(eq(schema.assignmentSettings.id, 1))
    .limit(1);

  const activeAssignees = await db
    .select()
    .from(schema.assignmentAssignees)
    .where(eq(schema.assignmentAssignees.isActive, true))
    .orderBy(asc(schema.assignmentAssignees.sortOrder), asc(schema.assignmentAssignees.id));

  if (activeAssignees.length === 0) {
    throw new Error("No active assignees configured.");
  }

  const eligible = await findLatestEligibleNewRfps({ limit: count });
  // Assign newest 6 in chronological order (oldest of the 6 first, or newest first;
  // prompt says: items 1 and 4 to daksh, 2 and 5 to vansh, 3 and 6 to priyansh).
  let startIdx = 0;
  if (settings?.lastAssignedAssigneeId) {
    const idx = activeAssignees.findIndex((a) => a.id === settings.lastAssignedAssigneeId);
    if (idx >= 0) startIdx = (idx + 1) % activeAssignees.length;
  }

  if (dryRun) {
    console.log(`=== DRY RUN: Latest ${eligible.length} eligible new RFPs (requested ${count}) ===`);
    const preview = eligible.map((item, i) => {
      const person = activeAssignees[(startIdx + i) % activeAssignees.length]!;
      return {
        item: i + 1,
        changeId: item.id,
        school: item.schoolName,
        rfpNumber: item.rfpId || "—",
        title: item.rfpTitle.slice(0, 70),
        dueDate: item.dueDate || "—",
        assignee: person.name,
      };
    });
    console.table(preview);
    return;
  }

  const writesEnabled = await isSheetAssignWriteEnabled();
  if (writesEnabled) {
    const startup = await checkAssignSheetStartup(activeAssignees.map((a) => a.tabName));
    console.log(`[sheets:assign-latest] ${startup.message}`);
    if (!startup.ok) {
      throw new Error(startup.message);
    }
  } else {
    console.log("[sheets:assign-latest] SHEETS_ASSIGN_ENABLED is off: recording in DB as pending_write without Google Sheet writes.");
  }

  const assignedIds: number[] = [];
  const tableRows: Array<Record<string, unknown>> = [];
  for (const item of eligible) {
    const res = await assignRfpChangeIfEligible({
      rfpChangeId: item.id,
      respectStartFrom: false,
    });
    if (res.assigned && res.assignment) {
      assignedIds.push(res.assignment.id);
      tableRows.push({
        assignmentId: res.assignment.id,
        changeId: item.id,
        school: item.schoolName,
        rfpNumber: item.rfpId || "—",
        title: item.rfpTitle.slice(0, 60),
        dueDate: item.dueDate || "—",
        assignee: res.assignment.assigneeName,
      });
    }
  }

  console.log(`[sheets:assign-latest] Assigned ${assignedIds.length} new RFP(s) in DB.`);
  if (tableRows.length > 0) console.table(tableRows);

  if (writesEnabled) {
    const flush = await flushPendingAssignmentsToSheet({ includeFailed: false });
    console.log(`[sheets:assign-latest] Sheet flush: written=${flush.written}, failed=${flush.failed}`);
    for (const pos of flush.positions) {
      console.log(`  -> tab="${pos.tabName}" row=${pos.rowNumber} index=${pos.index} header="${pos.dateHeader}"`);
    }
    if (flush.errors.length > 0) {
      console.error("[sheets:assign-latest] Errors:", flush.errors);
    }

    // Read back the three tabs via API to verify layout
    const sheetId = (process.env.GOOGLE_ASSIGN_SHEET_ID ?? "").trim();
    const creds = loadGoogleServiceAccountCredentials();
    if (sheetId && creds) {
      const adapter = createGoogleAssignSheetAdapter(sheetId, creds.credentials);
      console.log("\n=== READ-BACK VERIFICATION ===");
      for (const a of activeAssignees) {
        const vals = await adapter.getRangeValues(formatTabRange(a.tabName, "A:E"));
        console.log(`\nTab "${a.tabName}" (${vals.length} rows):`);
        for (let i = 0; i < vals.length; i++) {
          const r = vals[i] ?? [];
          const colA = r[0] ?? "";
          const colB = r[1] ?? "";
          const colC = r[2] ?? "";
          const colD = redactPortalUrlForLog(String(r[3] ?? ""));
          const colE = r[4] ?? "";
          console.log(`  Row ${i + 1}: [${colA}] | ${colB} | ${colC} | ${colD} | ${colE}`);
        }
      }
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[sheets:assign-latest] Failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
