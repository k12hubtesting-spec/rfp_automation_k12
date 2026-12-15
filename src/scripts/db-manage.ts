import { execFileSync, spawnSync } from "child_process";
import fs from "fs";
import path from "path";

const PG_BIN = path.resolve(process.cwd(), "tools", "postgres", "pgsql", "bin");
const PG_DATA = path.resolve(process.cwd(), ".pgdata");
const PG_LOG = path.join(PG_DATA, "postgres.log");
const PG_PORT = process.env.PGPORT || "5433";
const PG_USER = "postgres";

function binPath(exe: string): string {
  return path.join(PG_BIN, process.platform === "win32" ? `${exe}.exe` : exe);
}

function ensureBinaries() {
  if (!fs.existsSync(binPath("pg_ctl"))) {
    console.error(`[db] Portable PostgreSQL binaries not found at ${PG_BIN}`);
    process.exit(1);
  }
}

function ensureInitialized() {
  if (fs.existsSync(path.join(PG_DATA, "PG_VERSION"))) {
    return;
  }
  console.log(`[db] Initializing PostgreSQL cluster in ${PG_DATA}...`);
  fs.mkdirSync(PG_DATA, { recursive: true });
  execFileSync(
    binPath("initdb"),
    ["-D", PG_DATA, "-U", PG_USER, "--auth=trust", "--encoding=UTF8", "--no-locale"],
    { stdio: "inherit" }
  );
}

function isRunning(): boolean {
  if (!fs.existsSync(path.join(PG_DATA, "PG_VERSION"))) return false;
  const res = spawnSync(binPath("pg_ctl"), ["-D", PG_DATA, "status"], { encoding: "utf-8" });
  return res.status === 0;
}

function start() {
  ensureBinaries();
  ensureInitialized();
  if (isRunning()) {
    console.log(`[db] PostgreSQL is already running on localhost:${PG_PORT}.`);
    return;
  }
  console.log(`[db] Starting PostgreSQL on localhost:${PG_PORT}...`);
  execFileSync(
    binPath("pg_ctl"),
    ["-D", PG_DATA, "-l", PG_LOG, "-o", `-p ${PG_PORT} -h 127.0.0.1`, "start"],
    { stdio: "inherit" }
  );
  console.log(`[db] PostgreSQL started on localhost:${PG_PORT}.`);
}

function stop() {
  ensureBinaries();
  if (!isRunning()) {
    console.log("[db] PostgreSQL is not running.");
    return;
  }
  console.log("[db] Stopping PostgreSQL...");
  execFileSync(binPath("pg_ctl"), ["-D", PG_DATA, "-m", "fast", "stop"], { stdio: "inherit" });
  console.log("[db] PostgreSQL stopped.");
}

function setup() {
  start();
  const check = spawnSync(
    binPath("psql"),
    ["-h", "127.0.0.1", "-p", PG_PORT, "-U", PG_USER, "-d", "postgres", "-tAc", "SELECT 1 FROM pg_database WHERE datname='rfp_monitor'"],
    { encoding: "utf-8" }
  );
  if (check.status !== 0) {
    console.error("[db:setup] Failed to query PostgreSQL:", check.stderr);
    process.exit(1);
  }
  if (check.stdout.trim() === "1") {
    console.log("[db:setup] Database 'rfp_monitor' already exists.");
  } else {
    console.log("[db:setup] Creating database 'rfp_monitor'...");
    execFileSync(
      binPath("psql"),
      ["-h", "127.0.0.1", "-p", PG_PORT, "-U", PG_USER, "-d", "postgres", "-c", "CREATE DATABASE rfp_monitor;"],
      { stdio: "inherit" }
    );
    console.log("[db:setup] Database 'rfp_monitor' created.");
  }
}

const cmd = process.argv[2];
if (cmd === "start") start();
else if (cmd === "stop") stop();
else if (cmd === "setup") setup();
else {
  console.error("Usage: tsx src/scripts/db-manage.ts <start|stop|setup>");
  process.exit(1);
}
