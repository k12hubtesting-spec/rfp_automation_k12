import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/api-auth";
import { runServerlessWorkerSweep } from "@/lib/queue/serverlessWorker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function isAuthorizedCronOrAdmin(req: NextRequest): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  const authHeader = req.headers.get("authorization") ?? "";
  const querySecret = req.nextUrl.searchParams.get("secret") ?? "";

  if (secret && (authHeader === `Bearer ${secret}` || querySecret === secret)) {
    return { ok: true };
  }

  const adminCheck = await requireAdminApi();
  if (adminCheck.ok) {
    return { ok: true };
  }

  return { ok: false, response: adminCheck.response };
}

async function handleCron(req: NextRequest) {
  const auth = await isAuthorizedCronOrAdmin(req);
  if (!auth.ok) return auth.response;

  const includeSync = req.nextUrl.searchParams.get("sync") !== "false";
  const taskParam = req.nextUrl.searchParams.get("task");
  const task =
    taskParam === "sources" || taskParam === "webhooks" || taskParam === "all"
      ? taskParam
      : includeSync
        ? "all"
        : "webhooks";
  const maxEventsParam = Number(req.nextUrl.searchParams.get("maxEvents") || "10");
  const maxEvents = Number.isInteger(maxEventsParam) && maxEventsParam > 0
    ? Math.min(50, maxEventsParam)
    : 10;

  try {
    const result = await runServerlessWorkerSweep({ maxEvents, includeSync, task });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Cron sweep failed" },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleCron(req);
}

export async function POST(req: NextRequest) {
  return handleCron(req);
}
