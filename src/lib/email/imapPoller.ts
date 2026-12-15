import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { decryptSecret } from "@/lib/crypto";
import { ingestSourceListings } from "@/lib/sources/ingest";
import { parseAlertEmail } from "./parseAlertEmail";
import { checkSpfDkimHeaders, extractEmailAddress, matchAllowedSender } from "./sanitize";

export interface ImapConfigInput {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  folder: string;
  senderRules: Record<string, string[]>;
}

export async function testImapConnection(
  cfg: ImapConfigInput
): Promise<{ reachable: boolean; totalMessages: number; matchingSenders: number; error?: string }> {
  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.username, pass: cfg.password },
    logger: false,
  });

  try {
    await client.connect();
    const lock = await client.getMailboxLock(cfg.folder || "INBOX", { readOnly: true });
    try {
      const mailbox = client.mailbox;
      const totalMessages = mailbox && typeof mailbox === "object" ? mailbox.exists ?? 0 : 0;

      const allSenders = Object.values(cfg.senderRules).flat().filter(Boolean);
      let matchingSenders = 0;

      if (totalMessages > 0 && allSenders.length > 0) {
        const startSeq = Math.max(1, totalMessages - 49);
        for await (const msg of client.fetch(`${startSeq}:*`, { envelope: true })) {
          const fromAddr = msg.envelope?.from?.[0]?.address ?? "";
          if (matchAllowedSender(fromAddr, cfg.senderRules)) {
            matchingSenders++;
          }
        }
      }

      return { reachable: true, totalMessages, matchingSenders };
    } finally {
      lock.release();
      await client.logout();
    }
  } catch (err) {
    return {
      reachable: false,
      totalMessages: 0,
      matchingSenders: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function pollEmailSource(
  emailSourceId: number
): Promise<{ processed: number; ingested: number; ignored: number; failedAuth: number }> {
  const db = getDb();
  const [src] = await db
    .select()
    .from(schema.emailSources)
    .where(eq(schema.emailSources.id, emailSourceId))
    .limit(1);

  if (!src || !src.isActive) {
    return { processed: 0, ingested: 0, ignored: 0, failedAuth: 0 };
  }

  const password = decryptSecret(src.passwordEnc);
  const client = new ImapFlow({
    host: src.imapHost,
    port: src.imapPort,
    secure: src.imapTls,
    auth: { user: src.username, pass: password },
    logger: false,
  });

  let processed = 0;
  let ingested = 0;
  let ignored = 0;
  let failedAuth = 0;
  let maxUid = src.lastUid;

  try {
    await client.connect();
    const lock = await client.getMailboxLock(src.folder || "INBOX", { readOnly: true });
    try {
      const uidRange = `${src.lastUid + 1}:*`;
      for await (const msg of client.fetch(uidRange, { uid: true, source: true })) {
        if (!msg.uid || msg.uid <= src.lastUid || !msg.source) continue;
        if (msg.uid > maxUid) maxUid = msg.uid;

        const parsed = await simpleParser(msg.source);
        const rawFrom = parsed.from?.text ?? "";
        const fromAddress = extractEmailAddress(rawFrom);
        const headersObj: Record<string, unknown> = {};
        parsed.headers.forEach((val, key) => {
          headersObj[key] = typeof val === "string" ? val : JSON.stringify(val);
        });

        const spfDkim = checkSpfDkimHeaders(headersObj);
        const matchedSource = matchAllowedSender(rawFrom, src.senderRules ?? {});

        let processStatus = "pending";
        if (!matchedSource) processStatus = "ignored_sender";
        else if (spfDkim === "fail") processStatus = "failed_auth";

        const [stored] = await db
          .insert(schema.rawEmails)
          .values({
            emailSourceId: src.id,
            connectionId: src.connectionId,
            uid: msg.uid,
            messageId: parsed.messageId ?? "",
            fromAddress,
            subject: parsed.subject ?? "",
            receivedAt: parsed.date ?? new Date(),
            headers: headersObj,
            spfDkimStatus: spfDkim,
            textBody: parsed.text ?? "",
            htmlBody: typeof parsed.html === "string" ? parsed.html : "",
            processStatus,
          })
          .onConflictDoNothing()
          .returning({ id: schema.rawEmails.id });

        if (!stored) continue; // Already processed this UID

        processed++;
        if (processStatus === "ignored_sender") {
          ignored++;
          continue;
        }
        if (processStatus === "failed_auth") {
          failedAuth++;
          continue;
        }

        const listings = parseAlertEmail({
          sourceKey: matchedSource!,
          subject: parsed.subject ?? "",
          textBody: parsed.text ?? "",
          htmlBody: typeof parsed.html === "string" ? parsed.html : "",
          receivedAt: parsed.date ?? new Date(),
        });

        const res = await ingestSourceListings(matchedSource!, listings, {
          connectionId: src.connectionId,
        });
        ingested += res.newCount + res.updatedCount;

        await db
          .update(schema.rawEmails)
          .set({ processStatus: "processed" })
          .where(eq(schema.rawEmails.id, stored.id));
      }
    } finally {
      lock.release();
      await client.logout();
    }

    await db
      .update(schema.emailSources)
      .set({
        lastUid: maxUid,
        lastPollAt: new Date(),
        emailsProcessed: src.emailsProcessed + processed,
        lastError: "",
      })
      .where(eq(schema.emailSources.id, src.id));

    return { processed, ingested, ignored, failedAuth };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await db
      .update(schema.emailSources)
      .set({
        lastPollAt: new Date(),
        lastError: errMsg,
      })
      .where(eq(schema.emailSources.id, src.id));
    return { processed, ingested, ignored, failedAuth };
  }
}

export async function pollAllActiveEmailSources(): Promise<{ sourcesPolled: number; totalIngested: number }> {
  const db = getDb();
  const active = await db
    .select({ id: schema.emailSources.id })
    .from(schema.emailSources)
    .where(eq(schema.emailSources.isActive, true));

  let totalIngested = 0;
  for (const row of active) {
    const res = await pollEmailSource(row.id);
    totalIngested += res.ingested;
  }
  return { sourcesPolled: active.length, totalIngested };
}
