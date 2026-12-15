import "dotenv/config";
import fs from "fs";
import path from "path";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { CURRENT_PIPELINE_VERSION } from "@/config/classifier";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import {
  DatasetEvalItem,
  recordLabelledExample,
  sanitizeDiffForDataset,
} from "@/lib/dataset/labelledDataset";

async function main() {
  const db = getDb();
  const items: DatasetEvalItem[] = [];
  const seen = new Set<string>();

  const pushItem = async (item: DatasetEvalItem) => {
    const clean = sanitizeDiffForDataset(item.diff);
    const hasLines =
      clean.added_lines.length > 0 || clean.removed_lines.length > 0 || clean.edited_lines.length > 0;
    if (!hasLines) return;
    const key = JSON.stringify({
      s: item.school_name,
      a: clean.added_lines.slice(0, 5),
      r: clean.removed_lines.slice(0, 5),
      e: clean.edited_lines.slice(0, 3),
    });
    if (seen.has(key)) return;
    seen.add(key);

    const normalized: DatasetEvalItem = { ...item, diff: clean };
    items.push(normalized);
    await recordLabelledExample({
      source: item.source,
      schoolName: item.school_name,
      diff: clean,
      isRfpChange: item.expected.is_rfp_change,
      changeType: item.expected.change_type,
      rfpTitle: item.expected.rfp_title,
      rfpNumber: item.expected.rfp_number,
      dueDate: item.expected.due_date,
    });
  };

  // 1. Admin type_corrections
  const corrRows = await db
    .select({
      tc: schema.typeCorrections,
      rc: schema.rfpChanges,
      schoolName: schema.schools.name,
    })
    .from(schema.typeCorrections)
    .innerJoin(schema.rfpChanges, eq(schema.typeCorrections.changeId, schema.rfpChanges.id))
    .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id));

  for (const row of corrRows) {
    const isRfp = row.tc.correctedType !== "not_relevant" && row.tc.correctedType !== "filtered_noise";
    await pushItem({
      source: "admin_correction",
      school_name: row.schoolName ?? row.rc.agencyName,
      diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
      expected: {
        is_rfp_change: isRfp,
        change_type: row.tc.correctedType,
        rfp_title: row.rc.rfpTitle,
        rfp_number: row.rc.rfpId,
        due_date: row.rc.dueDate,
      },
    });
  }

  // 2. Admin-reviewed or admin-corrected rows
  const reviewedRows = await db
    .select({ rc: schema.rfpChanges, schoolName: schema.schools.name })
    .from(schema.rfpChanges)
    .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(
      and(
        eq(schema.schools.isTest, false),
        sql`(${schema.rfpChanges.adminCorrected} = true OR ${schema.rfpChanges.reviewStatus} != 'new')`
      )
    )
    .orderBy(desc(schema.rfpChanges.updatedAt))
    .limit(100);

  for (const row of reviewedRows) {
    const isRfp = row.rc.changeType !== "not_relevant" && row.rc.changeType !== "filtered_noise";
    await pushItem({
      source: row.rc.adminCorrected ? "admin_corrected" : "admin_reviewed",
      school_name: row.schoolName,
      diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
      expected: {
        is_rfp_change: isRfp,
        change_type: row.rc.changeType,
        rfp_title: row.rc.rfpTitle,
        rfp_number: row.rc.rfpId,
        due_date: row.rc.dueDate,
      },
    });
  }

  // 3. Verified v3 positive rows (grounded title or ID)
  const verifiedPos = await db
    .select({ rc: schema.rfpChanges, schoolName: schema.schools.name })
    .from(schema.rfpChanges)
    .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(
      and(
        eq(schema.schools.isTest, false),
        eq(schema.rfpChanges.sourceKey, "pagecrawl"),
        eq(schema.rfpChanges.pipelineVersion, CURRENT_PIPELINE_VERSION),
        inArray(schema.rfpChanges.changeType, ["new_rfp", "due_date_changed", "addendum", "removed", "closed_or_awarded"]),
        sql`(${schema.rfpChanges.rfpTitle} != '' OR ${schema.rfpChanges.rfpId} != '')`
      )
    )
    .orderBy(desc(schema.rfpChanges.detectedAt))
    .limit(60);

  for (const row of verifiedPos) {
    await pushItem({
      source: "verified_v3",
      school_name: row.schoolName,
      diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
      expected: {
        is_rfp_change: true,
        change_type: row.rc.changeType,
        rfp_title: row.rc.rfpTitle,
        rfp_number: row.rc.rfpId,
        due_date: row.rc.dueDate,
      },
    });
  }

  // 4. Verified negative examples (filtered_noise / not_relevant)
  const verifiedNeg = await db
    .select({ rc: schema.rfpChanges, schoolName: schema.schools.name })
    .from(schema.rfpChanges)
    .innerJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .where(
      and(
        eq(schema.schools.isTest, false),
        inArray(schema.rfpChanges.changeType, ["not_relevant", "filtered_noise"])
      )
    )
    .orderBy(desc(schema.rfpChanges.detectedAt))
    .limit(30);

  for (const row of verifiedNeg) {
    await pushItem({
      source: "verified_hidden",
      school_name: row.schoolName,
      diff: (row.rc.rawDiff ?? {}) as unknown as NormalizedDiff,
      expected: {
        is_rfp_change: false,
        change_type: row.rc.changeType,
        rfp_title: "",
        rfp_number: "",
        due_date: "",
      },
    });
  }

  const outPath = path.resolve(process.cwd(), "tests/fixtures/labelled-dataset.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(items, null, 2));

  const byOutcome: Record<string, number> = {};
  for (const it of items) {
    byOutcome[it.expected.change_type] = (byOutcome[it.expected.change_type] ?? 0) + 1;
  }
  console.log(`Exported ${items.length} labelled items to ${outPath}`);
  console.log("Counts per outcome:", byOutcome);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
