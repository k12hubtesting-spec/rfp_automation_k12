import "dotenv/config";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { buildRfpPortalUrl } from "@/lib/sheets/assign";
import { createGoogleAssignSheetAdapter, formatTabRange } from "@/lib/sheets/assignAdapter";
import { loadGoogleServiceAccountCredentials } from "@/lib/sheets/credentials";

async function main() {
  const sheetId = (process.env.GOOGLE_ASSIGN_SHEET_ID ?? "").trim();
  const creds = loadGoogleServiceAccountCredentials();
  if (!sheetId || !creds) {
    throw new Error("GOOGLE_ASSIGN_SHEET_ID and Google service account credentials are required.");
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(schema.rfpAssignments)
    .where(
      and(
        eq(schema.rfpAssignments.status, "written"),
        eq(schema.rfpAssignments.isTest, false),
        isNotNull(schema.rfpAssignments.sheetRowNumber),
        isNotNull(schema.rfpAssignments.rfpChangeId)
      )
    )
    .orderBy(asc(schema.rfpAssignments.tabName), asc(schema.rfpAssignments.sheetRowNumber));

  if (rows.length === 0) {
    console.log("[sheets:rewrite-links] No written assignments found to rewrite.");
    return;
  }

  const adapter = createGoogleAssignSheetAdapter(sheetId, creds.credentials);
  const updates: Array<{ range: string; values: Array<Array<string | number>> }> = [];

  for (const r of rows) {
    if (!r.rfpChangeId || !r.sheetRowNumber) continue;
    const nextUrl = buildRfpPortalUrl(r.rfpChangeId);
    updates.push({
      range: formatTabRange(r.tabName, `D${r.sheetRowNumber}`),
      values: [[nextUrl]],
    });
    await db
      .update(schema.rfpAssignments)
      .set({ portalUrl: nextUrl })
      .where(eq(schema.rfpAssignments.id, r.id));
  }

  await adapter.batchUpdateValues(updates);
  console.log(`[sheets:rewrite-links] Rewrote column D for ${updates.length} written assignment row(s).`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[sheets:rewrite-links] Failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
