import { describe, it, expect, vi, afterEach } from "vitest";
import { PageCrawlClient } from "@/lib/pagecrawl/client";

describe("PageCrawlClient", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("retries on HTTP 429 honoring Retry-After header", async () => {
    let calls = 0;
    global.fetch = vi.fn().mockImplementation(async () => {
      calls++;
      if (calls === 1) {
        return new Response("Rate limited", {
          status: 429,
          headers: { "Retry-After": "0" },
        });
      }
      return new Response(
        JSON.stringify([{ id: "123", name: "Test School", url: "https://test.edu", status: "ok" }]),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      );
    }) as typeof fetch;

    const client = new PageCrawlClient({ apiKey: "test-key", workspaceId: "ws-1" });
    const pages = await client.listPages();

    expect(calls).toBe(2);
    expect(pages).toHaveLength(1);
    expect(pages[0].name).toBe("Test School");
  });
});
