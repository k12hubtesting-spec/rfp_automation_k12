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

function parseArgs() {
  let sinceStr = "";
  let dryRun = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg.startsWith("--since=")) sinceStr = arg.slice("--since=".length).trim();
  }
  if (!sinceStr) {
    throw new Error("Usage: npm run sheets:assign-backfill -- --since=YYYY-MM-DD [--dry-run]");
  }
  const since = new Date(`${sinceStr}T00:00:00.000Z`);
  if (Number.isNaN(since.getTime())) {
    throw new Error(`Invalid --since date: ${sinceStr}`);
  }
  return { since, sinceStr, dryRun };
}

async function main() {
  const { since, sinceStr, dryRun } = parseArgs();
  await ensureAssignmentDefaults();
  const db = getDb();

  const eligibleDesc = await findLatestEligibleNewRfps({ limit: 500, since });
  // Process chronological oldest-first for backfill
  const eligible = [...eligibleDesc].sort((a, b) => {
    const dt = a.detectedAt.getTime() - b.detectedAt.getTime();
    return dt !== 0 ? dt : a.id - b.id;
  });

  if (dryRun) {
    console.log(`[sheets:assign-backfill] DRY RUN since ${sinceStr}: ${eligible.length} eligible unassigned new RFPs.`);
    for (const item of eligible.slice(0, 25)) {
      console.log(`  #${item.id} | ${item.schoolName} | ${item.rfpId || "—"} | ${item.rfpTitle.slice(0, 60)}`);
    }
    return;
  }

  let assigned = 0;
  for (const item of eligible) {
    const res = await assignRfpChangeIfEligible({
      rfpChangeId: item.id,
      respectStartFrom: false,
    });
    if (res.assigned) assigned++;
  }
  console.log(`[sheets:assign-backfill] Assigned ${assigned} of ${eligible.length} eligible RFPs since ${sinceStr}.`);

  const enabled = await isSheetAssignWriteEnabled();
  if (enabled) {
    const flush = await flushPendingAssignmentsToSheet({ includeFailed: false });
    console.log(`[sheets:assign-backfill] Sheet flush: written=${flush.written}, failed=${flush.failed}`);
  } else {
    console.log("[sheets:assign-backfill] SHEETS_ASSIGN_ENABLED is off; assignments saved as pending_write.");
  }

  const activeAssignees = await db
    .select({ name: schema.assignmentAssignees.name })
    .from(schema.assignmentAssignees)
    .where(eq(schema.assignmentAssignees.isActive, true))
    .orderBy(asc(schema.assignmentAssignees.sortOrder));
  console.log(`[sheets:assign-backfill] Active assignees: ${activeAssignees.map((a) => a.name).join(", ")}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[sheets:assign-backfill] Failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
