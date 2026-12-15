import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireScrollLock } from "@/lib/scrollLock";

describe("acquireScrollLock", () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  let htmlStyle: { overflow: string };
  let bodyStyle: { overflow: string; paddingRight: string };

  beforeEach(() => {
    htmlStyle = { overflow: "" };
    bodyStyle = { overflow: "auto", paddingRight: "4px" };

    (globalThis as unknown as { document: unknown }).document = {
      documentElement: { style: htmlStyle, clientWidth: 1000 },
      body: { style: bodyStyle },
    };
    (globalThis as unknown as { window: unknown }).window = {
      innerWidth: 1015,
      getComputedStyle: () => ({ paddingRight: "4px" }),
    };
  });

  afterEach(() => {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
    (globalThis as unknown as { window: unknown }).window = originalWindow;
    vi.restoreAllMocks();
  });

  it("locks html and body scroll, compensates scrollbar gutter, and restores on final release", () => {
    const releaseFirst = acquireScrollLock();
    expect(htmlStyle.overflow).toBe("hidden");
    expect(bodyStyle.overflow).toBe("hidden");
    expect(bodyStyle.paddingRight).toBe("19px");

    const releaseSecond = acquireScrollLock();
    expect(htmlStyle.overflow).toBe("hidden");
    expect(bodyStyle.overflow).toBe("hidden");

    // Releasing one overlay keeps scroll locked while another is still active
    releaseFirst();
    // Double release is idempotent and must not decrement twice
    releaseFirst();
    expect(htmlStyle.overflow).toBe("hidden");
    expect(bodyStyle.overflow).toBe("hidden");

    // Final release restores original styles cleanly
    releaseSecond();
    expect(htmlStyle.overflow).toBe("");
    expect(bodyStyle.overflow).toBe("auto");
    expect(bodyStyle.paddingRight).toBe("4px");
  });
});
