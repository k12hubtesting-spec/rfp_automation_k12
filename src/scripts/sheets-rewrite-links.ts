import "dotenv/config";
import { rewriteWrittenAssignmentLinksInSheet } from "@/lib/sheets/assign";

async function main() {
  const res = await rewriteWrittenAssignmentLinksInSheet({ onlyStale: false });
  if (res.rewritten === 0) {
    console.log("[sheets:rewrite-links] No written assignments found to rewrite.");
    return;
  }
  console.log(
    `[sheets:rewrite-links] Rewrote column D for ${res.rewritten} written assignment row(s) (${res.baseUrl}).`
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[sheets:rewrite-links] Failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
