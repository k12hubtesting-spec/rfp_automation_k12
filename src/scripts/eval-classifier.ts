import "dotenv/config";
import fs from "fs";
import path from "path";
import { NormalizedDiff } from "@/lib/pagecrawl/types";
import { filterNoise } from "@/lib/pipeline/noiseFilter";
import { classifyDiff, ClassifierRateLimitError, clearClassifierCache } from "@/lib/pipeline/classifier";
import { assertCliGeminiBudget, getValidatedGeminiRpd, getValidatedGeminiRpm } from "@/lib/pipeline/geminiLimiter";
import { extractRfpCandidates } from "@/lib/scraper/extractRfpCandidates";

interface EvalCase {
  name: string;
  expected_relevant: boolean;
  expected_type: string;
  diff: NormalizedDiff;
}

async function classifyStrictWithRetry(diff: NormalizedDiff, lines: string[]) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await classifyDiff(diff, lines, undefined, { callerType: "eval" });
      if (!res.fallbackReason) return res;
      if (/503|429|UNAVAILABLE/i.test(res.fallbackReason) && attempt < 2) {
        clearClassifierCache();
        await new Promise((r) => setTimeout(r, 6000));
        continue;
      }
      return res;
    } catch (err) {
      if (err instanceof ClassifierRateLimitError && attempt < 2) {
        const waitMs = Math.min(30_000, Math.max(5_000, err.retryAfterSeconds * 500));
        console.warn(`[eval:classifier] ${err.message}; retrying in ${waitMs / 1000}s...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      return {
        fallbackReason: err instanceof Error ? err.message : String(err),
        items: [],
      };
    }
  }
  return { fallbackReason: "Retries exhausted", items: [] };
}

async function main() {
  getValidatedGeminiRpm();
  getValidatedGeminiRpd();
  const allowGemini = process.argv.includes("--allow-gemini");
  const maxCallsRaw = process.argv.find((a) => a.startsWith("--max-calls="))?.split("=")[1];
  const maxCalls = maxCallsRaw ? Number(maxCallsRaw) : null;
  await assertCliGeminiBudget({ allowGemini, maxCalls, scriptName: "eval:classifier" });

  const fixturePath = path.resolve(process.cwd(), "tests/fixtures/eval-diffs.json");
  const allCases = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as EvalCase[];
  const cases = allCases.slice(0, maxCalls!);

  let relevantTotal = 0;
  let relevantExactPass = 0;
  let irrelevantTotal = 0;
  let irrelevantExactPass = 0;

  console.log("=== STRICT CLASSIFIER EVALUATION (exact change_type match, no fallback allowed) ===");
  console.log(
    " # | Name                                            | Expected          | Actual            | Conf | Net | OK"
  );
  console.log("-".repeat(114));

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const noise = filterNoise(c.diff);

    let actualType = "filtered_noise";
    let conf = 1.0;
    let safetyNet = false;
    let isFallback = false;

    if (!noise.isNoise) {
      const res = await classifyStrictWithRetry(c.diff, noise.survivingLines);
      const first = res.items[0];
      actualType = first?.change_type ?? "not_relevant";
      conf = first?.confidence ?? 0;
      safetyNet = Boolean(res.safetyNetTriggered);
      isFallback = Boolean(res.fallbackReason) || conf === 0;
    }

    const exactPass = !isFallback && actualType === c.expected_type;

    if (c.expected_relevant) {
      relevantTotal++;
      if (exactPass) relevantExactPass++;
    } else {
      irrelevantTotal++;
      if (exactPass) irrelevantExactPass++;
    }

    console.log(
      `${String(i + 1).padStart(2)} | ${c.name.slice(0, 47).padEnd(47)} | ${c.expected_type.padEnd(17)} | ${actualType.padEnd(17)} | ${conf.toFixed(2)} | ${safetyNet ? "YES" : "no "} | ${exactPass ? "PASS" : "FAIL"}`
    );
  }

  console.log("-".repeat(114));
  console.log(
    `Strict Exact-Type Pass — Real RFPs: ${relevantExactPass}/${relevantTotal} | Irrelevant/Noise: ${irrelevantExactPass}/${irrelevantTotal}`
  );

  // HTML Extraction Evaluation
  console.log("\n=== HTML EXTRACTION EVALUATION ===");
  const htmlChecks = [
    {
      file: "lakewood-bids-bug.html",
      url: "https://www.lakewoodpiners.org/departments/bids-rfps",
      expectedRfps: 2,
      expectedDocs: 3,
    },
    {
      file: "kent-isd-current-rfps.html",
      url: "https://www.kentisd.org/purchasing/rfps",
      expectedRfps: 2,
      expectedDocs: 0,
    },
    {
      file: "east-noble-erate-docs.html",
      url: "https://www.eastnoble.net/documents/legal-notices/request-for-proposals/287886",
      expectedRfps: 2,
      expectedDocs: 2,
    },
    {
      file: "demandstar-openbids.html",
      url: "https://www.demandstar.com/agency",
      expectedRfps: 1,
      expectedDocs: 0,
    },
    {
      file: "sigma-vss-listing.html",
      url: "https://sigma.michigan.gov/vss",
      expectedRfps: 1,
      expectedDocs: 2,
    },
  ];

  let foundRfps = 0;
  let totalExpectedRfps = 0;
  let foundDocs = 0;
  let totalExpectedDocs = 0;

  for (const hc of htmlChecks) {
    const html = fs.readFileSync(path.resolve(process.cwd(), "tests/fixtures/html", hc.file), "utf-8");
    const res = extractRfpCandidates(html, hc.url);
    const docsCount = res.candidates.reduce((acc, c) => acc + c.documents.length, 0);
    foundRfps += res.candidates.length;
    totalExpectedRfps += hc.expectedRfps;
    foundDocs += docsCount;
    totalExpectedDocs += hc.expectedDocs;
    console.log(
      `${hc.file.padEnd(30)} | RFPs: ${res.candidates.length}/${hc.expectedRfps} | Docs: ${docsCount}/${hc.expectedDocs}`
    );
  }
  console.log(
    `HTML Summary: RFPs found=${foundRfps}/${totalExpectedRfps}, Document links found=${foundDocs}/${totalExpectedDocs}`
  );
}

main().catch((err) => {
  console.error("[eval:classifier] Failed:", err);
  process.exit(1);
});
