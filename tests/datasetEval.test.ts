import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  evaluateDatasetDeterministic,
  type DatasetEvalItem,
} from "../src/lib/dataset/labelledDataset";

describe("Labelled dataset recall gate", () => {
  it("achieves 100% RFP recall deterministically across all labelled dataset items", () => {
    const fixturePath = path.join(
      process.cwd(),
      "tests",
      "fixtures",
      "labelled-dataset.json"
    );
    const items = JSON.parse(
      fs.readFileSync(fixturePath, "utf8")
    ) as DatasetEvalItem[];

    expect(items.length).toBeGreaterThanOrEqual(50);

    const summary = evaluateDatasetDeterministic(items);
    expect(summary.total).toBe(items.length);
    expect(summary.rfpRecalled).toBe(summary.rfpPositives);
    expect(summary.recallPct).toBe(100);
  });
});
