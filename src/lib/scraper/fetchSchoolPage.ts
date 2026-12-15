import dns from "dns/promises";
import net from "net";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DOMAIN_MIN_INTERVAL_MS = 1500;
const lastFetchByDomain = new Map<string, number>();

export function isPrivateOrLocalIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, "").toLowerCase();
  if (normalized === "::1" || normalized === "::") return true;
  if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split(".").map(Number);
    const [a, b] = parts;
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  }
  return false;
}

export async function validateSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Disallowed URL protocol: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error(`Refusing local/private hostname: ${host}`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrLocalIp(host)) {
      throw new Error(`Refusing private IP address: ${host}`);
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (records.length === 0) {
    throw new Error(`DNS resolution returned no records for ${host}`);
  }
  for (const rec of records) {
    if (isPrivateOrLocalIp(rec.address)) {
      throw new Error(`Refusing private resolved IP (${rec.address}) for ${host}`);
    }
  }

  return parsed;
}

export async function isSafeHttpUrl(rawUrl: string): Promise<boolean> {
  try {
    await validateSafePublicUrl(rawUrl);
    return true;
  } catch {
    return false;
  }
}

async function politeDelay(hostname: string): Promise<void> {
  const last = lastFetchByDomain.get(hostname) ?? 0;
  const elapsed = Date.now() - last;
  if (last > 0 && elapsed < DOMAIN_MIN_INTERVAL_MS) {
    await new Promise((r) => setTimeout(r, DOMAIN_MIN_INTERVAL_MS - elapsed));
  }
  lastFetchByDomain.set(hostname, Date.now());
}

export interface FetchSchoolPageResult {
  ok: boolean;
  finalUrl: string;
  html: string;
  statusCode?: number;
  reason?: string;
}

export async function fetchSchoolPage(
  schoolPageUrl: string,
  timeoutMs = 12000
): Promise<FetchSchoolPageResult> {
  try {
    const safeUrl = await validateSafePublicUrl(schoolPageUrl);
    await politeDelay(safeUrl.hostname);

    const res = await fetch(safeUrl.toString(), {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });

    if (!res.ok) {
      return {
        ok: false,
        finalUrl: res.url || safeUrl.toString(),
        html: "",
        statusCode: res.status,
        reason: `HTTP ${res.status}`,
      };
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (contentType && !contentType.includes("html") && !contentType.includes("text")) {
      return {
        ok: false,
        finalUrl: res.url || safeUrl.toString(),
        html: "",
        statusCode: res.status,
        reason: `Non-HTML content-type: ${contentType}`,
      };
    }

    const html = await res.text();
    return {
      ok: true,
      finalUrl: res.url || safeUrl.toString(),
      html,
      statusCode: res.status,
    };
  } catch (err) {
    return {
      ok: false,
      finalUrl: schoolPageUrl,
      html: "",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
