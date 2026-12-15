import "dotenv/config";
import fs from "fs";
import path from "path";
import { getPool } from "./index";

async function migrate() {
  const pool = getPool();
  const drizzleDir = path.resolve(process.cwd(), "drizzle");
  const files = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sqlPath = path.join(drizzleDir, file);
    const sql = fs.readFileSync(sqlPath, "utf-8");
    console.log(`[db:migrate] Applying drizzle/${file}...`);
    await pool.query(sql);
  }

  console.log("[db:migrate] Migration complete.");
  await pool.end();
}

migrate().catch((err) => {
  console.error("[db:migrate] Failed:", err);
  process.exit(1);
});
