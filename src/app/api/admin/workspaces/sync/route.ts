import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/api-auth";
import { syncPageCrawlWorkspaces } from "@/lib/workspace/syncWorkspaces";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const body = (await req.json().catch(() => ({}))) as { importPages?: boolean } | null;
  const importPages = body?.importPages ?? true;

  try {
    const summary = await syncPageCrawlWorkspaces({ importPages });
    return NextResponse.json(summary);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to sync PageCrawl workspaces" },
      { status: 500 }
    );
  }
}
