import "dotenv/config";
import fs from "fs";
import path from "path";
import { DatasetEvalItem, evaluateDatasetDeterministic } from "@/lib/dataset/labelledDataset";
import { classifyDiff } from "@/lib/pipeline/classifier";
import { assertCliGeminiBudget, getValidatedGeminiRpd, getValidatedGeminiRpm } from "@/lib/pipeline/geminiLimiter";

async function main() {
  const isLive = process.argv.includes("--live");
  const fixturePath = path.resolve(process.cwd(), "tests/fixtures/labelled-dataset.json");
  const items = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as DatasetEvalItem[];

  const det = evaluateDatasetDeterministic(items);
  console.log("=== DETERMINISTIC DATASET EVAL ===");
  console.log(
    `Total: ${det.total} | RFP Recall: ${det.rfpRecalled}/${det.rfpPositives} (${det.recallPct}%) | Precision: ${det.precisionPct}% | Exact Type: ${det.exactTypeCorrect}/${det.total} (${det.exactTypePct}%)`
  );
  if (det.wrongLabels.length > 0) {
    console.log("Wrong labels (up to 15):", det.wrongLabels.slice(0, 15));
  }

  if (isLive) {
    getValidatedGeminiRpm();
    getValidatedGeminiRpd();
    const allowGemini = process.argv.includes("--allow-gemini");
    const maxCallsRaw = process.argv.find((a) => a.startsWith("--max-calls="))?.split("=")[1];
    const maxCalls = maxCallsRaw ? Number(maxCallsRaw) : null;
    await assertCliGeminiBudget({ allowGemini, maxCalls, scriptName: "eval:dataset --live" });

    const sample = items.slice(0, Math.min(40, maxCalls!));
    let livePos = 0;
    let liveRecalled = 0;
    for (const it of sample) {
      const surviving = [
        ...(it.diff.added_lines ?? []),
        ...(it.diff.removed_lines ?? []),
        ...(it.diff.edited_lines ?? []).map((e) => `${e.old} -> ${e.new}`),
      ];
      const res = await classifyDiff(it.diff, surviving, undefined, { callerType: "eval" });
      const gotRfp = res.items.some((x) => x.is_rfp_change && x.change_type !== "not_relevant");
      if (it.expected.is_rfp_change) {
        livePos++;
        if (gotRfp) liveRecalled++;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    console.log(
      `Live sample (${sample.length} items) RFP Recall: ${liveRecalled}/${livePos} (${livePos ? Math.round((liveRecalled / livePos) * 100) : 100}%)`
    );
  }

  if (det.recallPct < 100) {
    console.error("FAIL: Deterministic RFP recall dropped below 100%!");
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
