import "dotenv/config";
import { getDb, getPool, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";

async function main() {
  const db = getDb();
  const [conn] = await db.select().from(schema.pagecrawlConnections).limit(1);
  const apiKey = conn?.apiKeyEnc ? decryptSecret(conn.apiKeyEnc) : process.env.PAGECRAWL_API_KEY;
  const workspaceId = conn?.workspaceId || process.env.PAGECRAWL_WORKSPACE_ID;

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
  };
  const wsParam = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : "";

  await new Promise((r) => setTimeout(r, 3000));
  const res = await fetch(`https://pagecrawl.io/api/hooks${wsParam}`, { headers });
  console.log(`GET /api/hooks: HTTP ${res.status}`);
  const text = await res.text();
  try {
    const json = JSON.parse(text);
    const items = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : [json];
    console.log(`Hook count: ${items.length}`);
    for (const h of items) {
      if (!h || typeof h !== "object") continue;
      const safe: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
        if (/url/i.test(k) && typeof v === "string") {
          try {
            const u = new URL(v);
            safe[k] = `<${u.protocol}//${u.host}/[redacted]>`;
          } catch {
            safe[k] = "<redacted-non-url>";
          }
        } else if (/secret|token|key|auth/i.test(k)) {
          safe[k] = "<redacted>";
        } else {
          safe[k] = v;
        }
      }
      console.log("Hook object (sanitized):", JSON.stringify(safe, null, 2));
    }
  } catch {
    console.log("GET /api/hooks non-JSON len:", text.length);
  }

  await getPool().end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
