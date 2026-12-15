import "dotenv/config";
import net from "net";
import { spawn } from "child_process";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

const mode = process.argv[2] === "start" ? "start" : "dev";
const portRaw = process.env.APP_PORT || process.env.PORT || "3000";
const port = Number(portRaw);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`[web] Invalid APP_PORT: "${portRaw}"`);
  process.exit(1);
}

function checkPortFree(p: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => {
      srv.close(() => resolve(true));
    });
    srv.listen(p, "0.0.0.0");
  });
}

async function main() {
  const free = await checkPortFree(port);
  if (!free) {
    console.error(
      `[web] ERROR: Port ${port} is already in use. Stop the existing process or set APP_PORT to another port.`
    );
    process.exit(1);
  }

  console.log(`[web] Starting Next.js (${mode}) on configured port ${port}...`);
  const nextBin = require.resolve("next/dist/bin/next");
  const child = spawn(process.execPath, [nextBin, mode, "-p", String(port)], {
    stdio: "inherit",
    env: { ...process.env, PORT: String(port) },
  });

  child.on("exit", (code) => {
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error("[web] Startup failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
