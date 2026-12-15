import { isSafeHttpUrl } from "@/lib/scraper/fetchSchoolPage";

export const MIN_HOST_DELAY_MS = 2000;

export interface PoliteHttpOptions {
  minDelayMs?: number;
  maxRequests?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  userAgentContact?: string;
}

export function buildCrawlerUserAgent(contact?: string): string {
  const email = (contact ?? process.env.USER_AGENT_CONTACT ?? "").trim();
  return email
    ? `RFPMonitor/1.0 (+mailto:${email})`
    : "RFPMonitor/1.0 (+contact-not-configured)";
}

export function parseRobotsTxt(robotsContent: string, userAgent = "*"): string[] {
  const disallowed: string[] = [];
  let inMatchingBlock = false;
  const uaLower = userAgent.toLowerCase();

  for (const rawLine of robotsContent.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) {
      inMatchingBlock = false;
      continue;
    }
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const directive = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (directive === "user-agent") {
      const target = value.toLowerCase();
      inMatchingBlock = target === "*" || uaLower.includes(target);
    } else if (inMatchingBlock && directive === "disallow" && value) {
      disallowed.push(value);
    }
  }
  return disallowed;
}

export function isPathAllowedByRules(pathWithQuery: string, disallowedPaths: string[]): boolean {
  for (const rule of disallowedPaths) {
    if (rule === "/") return false;
    if (rule.includes("*")) {
      const escaped = rule
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*");
      const re = new RegExp(`^${escaped}`);
      if (re.test(pathWithQuery)) return false;
    } else if (pathWithQuery.startsWith(rule)) {
      return false;
    }
  }
  return true;
}

export class PoliteCrawlerClient {
  private readonly minDelayMs: number;
  private readonly maxRequests: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly userAgent: string;
  private readonly lastRequestByHost = new Map<string, number>();
  private readonly robotsCache = new Map<string, string[]>();
  private requestCount = 0;

  constructor(opts: PoliteHttpOptions = {}) {
    this.minDelayMs = Math.max(MIN_HOST_DELAY_MS, opts.minDelayMs ?? MIN_HOST_DELAY_MS);
    this.maxRequests = opts.maxRequests ?? 30;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleepImpl =
      opts.sleepImpl ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.userAgent = buildCrawlerUserAgent(opts.userAgentContact);
  }

  get totalRequests(): number {
    return this.requestCount;
  }

  hasBudget(): boolean {
    return this.requestCount < this.maxRequests;
  }

  private async waitForHost(host: string): Promise<void> {
    const last = this.lastRequestByHost.get(host) ?? 0;
    const elapsed = Date.now() - last;
    if (last > 0 && elapsed < this.minDelayMs) {
      await this.sleepImpl(this.minDelayMs - elapsed);
    }
    this.lastRequestByHost.set(host, Date.now());
  }

  private async getDisallowedPaths(origin: string, host: string): Promise<string[]> {
    const cached = this.robotsCache.get(origin);
    if (cached) return cached;

    await this.waitForHost(host);
    try {
      const res = await this.fetchImpl(`${origin}/robots.txt`, {
        method: "GET",
        headers: { "User-Agent": this.userAgent },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.robotsCache.set(origin, []);
        return [];
      }
      const text = await res.text();
      const rules = parseRobotsTxt(text);
      this.robotsCache.set(origin, rules);
      return rules;
    } catch {
      this.robotsCache.set(origin, []);
      return [];
    }
  }

  async request(url: string, init: RequestInit = {}): Promise<Response> {
    if (!(await isSafeHttpUrl(url))) {
      throw new Error(`Refused unsafe or private URL: ${url}`);
    }
    if (!this.hasBudget()) {
      throw new Error(`Hard request cap (${this.maxRequests}) reached for this run`);
    }

    const parsed = new URL(url);
    const rules = await this.getDisallowedPaths(parsed.origin, parsed.host);
    const pathWithQuery = `${parsed.pathname}${parsed.search}`;
    if (!isPathAllowedByRules(pathWithQuery, rules)) {
      throw new Error(`Blocked by robots.txt (${parsed.origin}): ${pathWithQuery}`);
    }

    await this.waitForHost(parsed.host);
    this.requestCount++;

    const headers = new Headers(init.headers);
    headers.set("User-Agent", this.userAgent);

    return this.fetchImpl(url, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(20_000),
    });
  }
}
