import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/api-auth";
import { syncPageCrawlWorkspaces } from "@/lib/workspace/syncWorkspaces";

export const maxDuration = 60;

export async function POST() {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  try {
    const summary = await syncPageCrawlWorkspaces({ importPages: true });
    return NextResponse.json(summary);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to sync PageCrawl workspaces" },
      { status: 500 }
    );
  }
}
