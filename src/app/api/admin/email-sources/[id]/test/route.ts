import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAdminApi } from "@/lib/api-auth";
import { decryptSecret } from "@/lib/crypto";
import { pollEmailSource, testImapConnection } from "@/lib/email/imapPoller";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireAdminApi();
  if (!authCheck.ok) return authCheck.response;

  const { id } = await context.params;
  const emailSourceId = Number(id);
  if (!Number.isInteger(emailSourceId) || emailSourceId <= 0) {
    return NextResponse.json({ error: "Invalid email source ID" }, { status: 400 });
  }

  const action = req.nextUrl.searchParams.get("action") ?? "test";
  const db = getDb();
  const [src] = await db
    .select()
    .from(schema.emailSources)
    .where(eq(schema.emailSources.id, emailSourceId))
    .limit(1);

  if (!src) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (action === "poll") {
    const res = await pollEmailSource(src.id);
    return NextResponse.json({ ok: true, ...res });
  }

  const password = decryptSecret(src.passwordEnc);
  const testRes = await testImapConnection({
    host: src.imapHost,
    port: src.imapPort,
    secure: src.imapTls,
    username: src.username,
    password,
    folder: src.folder,
    senderRules: src.senderRules ?? {},
  });

  return NextResponse.json(testRes);
}
