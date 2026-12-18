import { warnOnce } from "@/lib/env";
import { PageCrawlCheck, PageCrawlPage } from "./types";

const BASE_URL = "https://pagecrawl.io/api";

export interface PageCrawlClientOptions {
  apiKey?: string;
  workspaceId?: string;
}

export class PageCrawlClient {
  private apiKey: string;
  private workspaceId: string;

  constructor(opts: PageCrawlClientOptions = {}) {
    this.apiKey = opts.apiKey ?? process.env.PAGECRAWL_API_KEY ?? "";
    this.workspaceId = opts.workspaceId ?? process.env.PAGECRAWL_WORKSPACE_ID ?? "";
  }

  get isConfigured(): boolean {
    if (!this.apiKey) {
      warnOnce("PAGECRAWL_API_KEY", "PAGECRAWL_API_KEY is missing; skipping PageCrawl API request.");
      return false;
    }
    return true;
  }

  private async request<T>(path: string, retries = 3, init: RequestInit = {}): Promise<T> {
    if (!this.isConfigured) {
      throw new Error("PAGECRAWL_API_KEY is not configured");
    }

    const url = new URL(`${BASE_URL}${path}`);
    if (this.workspaceId && !url.searchParams.has("workspace_id")) {
      url.searchParams.set("workspace_id", this.workspaceId);
    }

    for (let attempt = 0; attempt <= retries; attempt++) {
      const res = await fetch(url.toString(), {
        ...init,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
          ...(init.headers ?? {}),
        },
      });

      if (res.status === 429 && attempt < retries) {
        const retryAfter = Number(res.headers.get("Retry-After") ?? "5");
        const waitMs = Math.max(1, Number.isFinite(retryAfter) ? retryAfter : 5) * 1000;
        console.warn(`[pagecrawl] Rate limited (429). Waiting ${waitMs}ms before retry...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`PageCrawl API ${res.status} on ${path}: ${text.slice(0, 300)}`);
      }

      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        return (await res.json()) as T;
      }
      return (await res.text()) as unknown as T;
    }

    throw new Error(`PageCrawl API failed after ${retries} retries on ${path}`);
  }

  async listWorkspaces(): Promise<Array<{ id: string; name: string }>> {
    if (!this.isConfigured) return [];
    const data = await this.request<unknown>("/workspaces");
    const arr = Array.isArray(data)
      ? data
      : data && typeof data === "object" && Array.isArray((data as { data?: unknown }).data)
        ? (data as { data: unknown[] }).data
        : [];
    return arr.map((w) => {
      const obj = w as Record<string, unknown>;
      return { id: String(obj.id ?? ""), name: String(obj.name ?? "") };
    });
  }

  async listPages(): Promise<PageCrawlPage[]> {
    if (!this.isConfigured) return [];
    try {
      const data = await this.request<unknown>("/pages?simple=1&folder=*");
      const arr = Array.isArray(data)
        ? data
        : data && typeof data === "object" && Array.isArray((data as { data?: unknown }).data)
          ? (data as { data: unknown[] }).data
          : [];
      return arr.map((raw) => normalizeApiPage(raw as Record<string, unknown>));
    } catch (simpleErr) {
      const msg = simpleErr instanceof Error ? simpleErr.message : String(simpleErr);
      if (!/PageCrawl API (?:5\d\d|429)\b|timeout|aborted|fetch failed/i.test(msg)) {
        throw simpleErr;
      }
      console.warn(
        `[pagecrawl] /pages?simple=1&folder=* failed (${msg.slice(0, 120)}); falling back to paginated /pages...`
      );
      return this.listPagesPaginated();
    }
  }

  async listPagesPaginated(maxPagesToFetch = 100): Promise<PageCrawlPage[]> {
    if (!this.isConfigured) return [];
    const results: PageCrawlPage[] = [];
    const seenIds = new Set<string>();

    const parsePagePayload = (data: unknown) => {
      const obj = data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null;
      const arr = Array.isArray(data)
        ? data
        : obj && Array.isArray(obj.data)
          ? obj.data
          : [];
      for (const raw of arr) {
        const normalized = normalizeApiPage(raw as Record<string, unknown>);
        if (normalized.id && !seenIds.has(normalized.id)) {
          seenIds.add(normalized.id);
          results.push(normalized);
        }
      }
      return { obj, count: arr.length };
    };

    const firstData = await this.request<unknown>("/pages?page=1");
    const { obj: firstObj, count: firstCount } = parsePagePayload(firstData);
    if (firstCount === 0) return results;

    if (firstObj && typeof firstObj.last_page === "number" && firstObj.last_page > 1) {
      const targetLast = Math.min(firstObj.last_page, maxPagesToFetch);
      const CONCURRENCY = 4;
      for (let p = 2; p <= targetLast; p += CONCURRENCY) {
        const batchNums: number[] = [];
        for (let k = p; k < p + CONCURRENCY && k <= targetLast; k++) {
          batchNums.push(k);
        }
        const batchPayloads = await Promise.all(
          batchNums.map((num) => this.request<unknown>(`/pages?page=${num}`))
        );
        for (const payload of batchPayloads) {
          parsePagePayload(payload);
        }
      }
      return results;
    }

    let page = 2;
    let hasMore = Boolean(firstObj && firstObj.next_page_url);
    while (hasMore && page <= maxPagesToFetch) {
      const data = await this.request<unknown>(`/pages?page=${page}`);
      const { obj, count } = parsePagePayload(data);
      if (count === 0) break;
      hasMore = Boolean(obj && obj.next_page_url);
      page++;
    }

    return results;
  }

  async getPageHistory(pageId: string, take = 20): Promise<PageCrawlCheck[]> {
    if (!this.isConfigured) return [];
    const data = await this.request<unknown>(`/pages/${encodeURIComponent(pageId)}/history?simple=1&take=${take}`);
    const arr = Array.isArray(data)
      ? data
      : data && typeof data === "object" && Array.isArray((data as { checks?: unknown }).checks)
        ? (data as { checks: unknown[] }).checks
        : data && typeof data === "object" && Array.isArray((data as { data?: unknown }).data)
          ? (data as { data: unknown[] }).data
          : [];

    return arr.map((raw) => {
      const obj = raw as Record<string, unknown>;
      return {
        id: String(obj.id ?? ""),
        changed_at: String(obj.changed_at ?? obj.created_at ?? ""),
        status: String(obj.status ?? "ok"),
        markdown_difference: typeof obj.markdown_difference === "string" ? obj.markdown_difference : undefined,
        human_difference: typeof obj.human_difference === "string" ? obj.human_difference : undefined,
        short_summary: typeof obj.short_summary === "string" ? obj.short_summary : undefined,
        ai_summary: typeof obj.ai_summary === "string" ? obj.ai_summary : undefined,
        ai_priority_score:
          typeof obj.ai_priority_score === "number"
            ? obj.ai_priority_score
            : typeof obj.priority_score === "number"
              ? obj.priority_score
              : undefined,
      };
    });
  }

  async getCheckDiffMarkdown(pageId: string, checkId: string): Promise<string> {
    if (!this.isConfigured) return "";
    return this.request<string>(
      `/pages/${encodeURIComponent(pageId)}/checks/${encodeURIComponent(checkId)}/diff.markdown`
    );
  }

  async getPageHistoryWithLatest(
    pageId: string,
    take = 30
  ): Promise<{ latestContents: string; latestChangedAt: string; checks: PageCrawlCheck[] }> {
    if (!this.isConfigured) {
      return { latestContents: "", latestChangedAt: "", checks: [] };
    }
    const data = await this.request<Record<string, unknown>>(
      `/pages/${encodeURIComponent(pageId)}/history?take=${take}`
    );
    const latest = data?.latest && typeof data.latest === "object" ? (data.latest as Record<string, unknown>) : null;
    const latestContents = typeof latest?.contents === "string" ? latest.contents : "";
    const latestChangedAt = typeof latest?.changed_at === "string" ? latest.changed_at : "";
    const rawChecks = Array.isArray(data?.checks) ? (data.checks as Array<Record<string, unknown>>) : [];
    const checks: PageCrawlCheck[] = rawChecks.map((obj) => ({
      id: String(obj.id ?? ""),
      changed_at: String(obj.changed_at ?? obj.created_at ?? ""),
      status: String(obj.status ?? "ok"),
      markdown_difference: typeof obj.markdown_difference === "string" ? obj.markdown_difference : undefined,
      human_difference: typeof obj.human_difference === "string" ? obj.human_difference : undefined,
      short_summary: typeof obj.short_summary === "string" ? obj.short_summary : undefined,
      ai_summary: typeof obj.ai_summary === "string" ? obj.ai_summary : undefined,
      ai_priority_score: typeof obj.priority_score === "number" ? obj.priority_score : undefined,
    }));
    return { latestContents, latestChangedAt, checks };
  }

  async listHooks(): Promise<PageCrawlHook[]> {
    if (!this.isConfigured) return [];
    const data = await this.request<unknown>("/hooks");
    const arr = Array.isArray(data)
      ? data
      : data && typeof data === "object" && Array.isArray((data as { data?: unknown }).data)
        ? (data as { data: unknown[] }).data
        : [];
    return arr.map((raw) => normalizeApiHook(raw as Record<string, unknown>));
  }

  async updateHook(
    hookId: string,
    payload: { target_url: string; is_active?: boolean; events?: string[] }
  ): Promise<PageCrawlHook> {
    const data = await this.request<unknown>(`/hooks/${encodeURIComponent(hookId)}`, 3, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const obj =
      data && typeof data === "object" && "data" in data && (data as { data?: unknown }).data
        ? ((data as { data: Record<string, unknown> }).data)
        : (data as Record<string, unknown>);
    return normalizeApiHook(obj ?? {});
  }

  async testHook(hookId: string): Promise<{ ok: boolean; message: string }> {
    try {
      const data = await this.request<unknown>(`/hooks/${encodeURIComponent(hookId)}/test`, 2, {
        method: "PUT",
      });
      const msg =
        data && typeof data === "object" && "message" in data
          ? String((data as { message?: unknown }).message ?? "ok")
          : "ok";
      return { ok: true, message: msg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes(" 405 ")) {
        const data = await this.request<unknown>(`/hooks/${encodeURIComponent(hookId)}/test`, 2, {
          method: "POST",
        });
        const m2 =
          data && typeof data === "object" && "message" in data
            ? String((data as { message?: unknown }).message ?? "ok")
            : "ok";
        return { ok: true, message: m2 };
      }
      return { ok: false, message: msg };
    }
  }

  async deleteHook(hookId: string): Promise<void> {
    await this.request<unknown>(`/hooks/${encodeURIComponent(hookId)}`, 2, {
      method: "DELETE",
    });
  }
}

export interface PageCrawlHook {
  id: string;
  target_url: string;
  is_active: boolean;
  events: string[];
  hook_state: string;
  failures_count: number | null;
  disabled_reason: string;
}

function normalizeApiHook(obj: Record<string, unknown>): PageCrawlHook {
  const targetUrl = String(obj.target_url ?? obj.url ?? "");
  const isActive =
    typeof obj.is_active === "boolean"
      ? obj.is_active
      : typeof obj.active === "boolean"
        ? obj.active
        : obj.status
          ? String(obj.status).toLowerCase() === "active"
          : true;
  const rawEvents = Array.isArray(obj.events)
    ? obj.events.map((e) => String(e))
    : typeof obj.events === "string"
      ? obj.events.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const failuresCount =
    typeof obj.failures_count === "number"
      ? obj.failures_count
      : typeof obj.failure_count === "number"
        ? obj.failure_count
        : null;
  const disabledReason = String(obj.disabled_reason ?? obj.last_error ?? "");
  const hookState = String(
    obj.last_status ??
      obj.status ??
      (failuresCount !== null && failuresCount > 0 ? `failures:${failuresCount}` : isActive ? "active" : "inactive")
  );
  return {
    id: String(obj.id ?? ""),
    target_url: targetUrl,
    is_active: isActive,
    events: rawEvents,
    hook_state: hookState,
    failures_count: failuresCount,
    disabled_reason: disabledReason,
  };
}

function normalizeApiPage(obj: Record<string, unknown>): PageCrawlPage {
  const id = String(obj.id ?? "");
  const slug = typeof obj.slug === "string" ? obj.slug : "";
  const rawTags = Array.isArray(obj.tags) ? obj.tags : Array.isArray(obj.labels) ? obj.labels : [];
  const labels = rawTags
    .map((t) => (typeof t === "string" ? t : t && typeof t === "object" && "name" in t ? String((t as { name: unknown }).name) : ""))
    .filter(Boolean);

  const latest =
    obj.latest && typeof obj.latest === "object" ? (obj.latest as Record<string, unknown>) : null;
  const rawChangedAt =
    typeof obj.last_changed_at === "string"
      ? obj.last_changed_at
      : typeof latest?.changed_at === "string"
        ? latest.changed_at
        : undefined;
  const lastChangedAt = rawChangedAt
    ? rawChangedAt.includes("T")
      ? rawChangedAt
      : `${rawChangedAt.replace(" ", "T")}Z`
    : undefined;

  return {
    id,
    name: String(obj.name ?? obj.title ?? obj.url ?? "Unnamed Page"),
    url: String(obj.url ?? ""),
    link: String(
      obj.link ??
        (slug
          ? `https://pagecrawl.io/app/pages/${slug}`
          : id
            ? `https://pagecrawl.io/monitor/${id}`
            : "")
    ),
    status: String(obj.status ?? "ok").toLowerCase(),
    labels,
    last_checked_at: typeof obj.last_checked_at === "string" ? obj.last_checked_at : undefined,
    last_changed_at: lastChangedAt,
    latest_check_id: obj.latest_check_id ? String(obj.latest_check_id) : undefined,
  };
}
