export function extractEmailAddress(rawFrom: string): string {
  const angleMatch = rawFrom.match(/<([^>]+)>/);
  const candidate = (angleMatch?.[1] ?? rawFrom).trim().toLowerCase();
  const emailMatch = candidate.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  return emailMatch ? emailMatch[0].toLowerCase() : "";
}

export function matchAllowedSender(
  rawFrom: string,
  senderRules: Record<string, string[]>
): "demandstar" | "bidnet" | null {
  const sender = extractEmailAddress(rawFrom);
  if (!sender) return null;

  for (const sourceKey of ["demandstar", "bidnet"] as const) {
    const allowed = senderRules[sourceKey] ?? [];
    for (const rule of allowed) {
      const normalized = rule.trim().toLowerCase();
      if (!normalized) continue;
      if (normalized.startsWith("@") && sender.endsWith(normalized)) {
        return sourceKey;
      }
      if (sender === normalized) {
        return sourceKey;
      }
    }
  }
  return null;
}

export function checkSpfDkimHeaders(headers: Record<string, unknown>): "pass" | "fail" | "unknown" {
  const authResults = String(headers["authentication-results"] ?? headers["Authentication-Results"] ?? "").toLowerCase();
  const receivedSpf = String(headers["received-spf"] ?? headers["Received-SPF"] ?? "").toLowerCase();

  if (authResults.includes("dkim=fail") || authResults.includes("spf=fail") || receivedSpf.startsWith("fail")) {
    return "fail";
  }
  if (authResults.includes("dkim=pass") || authResults.includes("spf=pass") || receivedSpf.startsWith("pass")) {
    return "pass";
  }
  return "unknown";
}

export function sanitizeEmailHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object[\s\S]*?<\/object>/gi, "")
    .replace(/<embed[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "blocked:");
}

export function htmlToPlainText(html: string): string {
  const safe = sanitizeEmailHtml(html);
  return safe
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractSafeEmailLinks(html: string, text: string): Array<{ url: string; label: string }> {
  const results: Array<{ url: string; label: string }> = [];
  const seen = new Set<string>();
  const safeHtml = sanitizeEmailHtml(html);

  const anchorRe = /<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of safeHtml.matchAll(anchorRe)) {
    const url = m[1].trim();
    const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!seen.has(url)) {
      seen.add(url);
      results.push({ url, label });
    }
  }

  const urlRe = /https?:\/\/[^\s<>"')]+/gi;
  for (const m of text.matchAll(urlRe)) {
    const url = m[0].replace(/[.,;!?]+$/, "");
    if (!seen.has(url)) {
      seen.add(url);
      results.push({ url, label: "" });
    }
  }

  return results;
}
