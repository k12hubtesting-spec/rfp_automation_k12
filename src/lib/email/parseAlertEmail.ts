/**
 * PROVISIONAL EMAIL ALERT PARSER
 * Status: Built generically from standard DemandStar/BidNet alert structures.
 * Finalize against real saved alert email samples in tests/fixtures/emails/
 * once provided by the user.
 *
 * SECURITY: Treats all email content as untrusted text. Never fetches links,
 * never executes scripts, and stores detail_url as-is with source_notice.
 */
import crypto from "crypto";
import type { NormalizedSourceListing } from "@/lib/sources/types";
import { extractSafeEmailLinks, htmlToPlainText } from "./sanitize";

export const EMAIL_SOURCE_NOTICE = "opens the source site; login may be required";

export interface EmailParseInput {
  sourceKey: "demandstar" | "bidnet";
  subject: string;
  textBody: string;
  htmlBody: string;
  receivedAt?: Date | null;
}

function extractField(text: string, labels: string[]): string {
  for (const label of labels) {
    const re = new RegExp(`^\\s*${label}\\s*[:\\-]\\s*(.+)$`, "im");
    const m = text.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return "";
}

function extractExternalIdFromUrl(url: string): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    const idParam =
      u.searchParams.get("bidId") ??
      u.searchParams.get("id") ??
      u.searchParams.get("solicitationId");
    if (idParam) return idParam.trim();
    const seg = u.pathname.split("/").filter(Boolean).pop() ?? "";
    if (/^[A-Za-z0-9_-]{4,}$/.test(seg)) return seg;
  } catch {
    // ignore malformed URL
  }
  return "";
}

export function parseAlertEmail(input: EmailParseInput): NormalizedSourceListing[] {
  const plainText = input.textBody.trim() || htmlToPlainText(input.htmlBody);
  const links = extractSafeEmailLinks(input.htmlBody, plainText);

  const preferredLink =
    links.find((l) => /bid|solicitation|detail|view|demandstar|bidnet/i.test(`${l.url} ${l.label}`))?.url ??
    links[0]?.url ??
    "";

  const title =
    extractField(plainText, ["Title", "Bid Title", "Solicitation Title", "Project", "Subject"]) ||
    input.subject.replace(/^(Re|Fwd):\s*/i, "").trim() ||
    `${input.sourceKey} Alert`;

  const rfpNumber =
    extractField(plainText, ["Bid Number", "Bid #", "Bid ID", "Solicitation Number", "RFP Number", "Reference"]) ||
    plainText.match(/\b(?:RFP|RFQ|ITB|IFB|BID)[\s#:.-]*([A-Z0-9-]{3,})\b/i)?.[0]?.trim() ||
    "";

  const agency = extractField(plainText, ["Agency", "Buyer", "Organization", "Issuer", "School District"]);
  const dueDate = extractField(plainText, ["Due Date", "Closing Date", "Bid Due", "Deadline", "Closes"]);
  const postedDate =
    extractField(plainText, ["Posted Date", "Published"]) ||
    (input.receivedAt ? input.receivedAt.toISOString().slice(0, 10) : "");

  const externalId =
    rfpNumber ||
    extractExternalIdFromUrl(preferredLink) ||
    crypto
      .createHash("sha256")
      .update(`${input.sourceKey}:${title}:${agency}:${dueDate}`)
      .digest("hex")
      .slice(0, 16);

  return [
    {
      source_key: input.sourceKey,
      external_id: externalId,
      title,
      rfp_number: rfpNumber,
      agency,
      state: "",
      posted_date: postedDate,
      due_date: dueDate,
      status: "Open",
      description: plainText.slice(0, 1500),
      detail_url: preferredLink,
      documents: [],
      source_notice: EMAIL_SOURCE_NOTICE,
      raw: {
        provisional: true,
        subject: input.subject,
        linksCount: links.length,
      },
    },
  ];
}
