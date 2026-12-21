import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as logoutPost } from "@/app/api/auth/logout/route";

describe("Fast lightweight /api/auth/logout endpoint", () => {
  it("clears all NextAuth and preview cookies immediately without DB dependencies", async () => {
    const req = new NextRequest("https://example.com/api/auth/logout", {
      method: "POST",
      headers: {
        cookie:
          "authjs.session-token=tok; __Secure-authjs.session-token=sec; authjs.session-token.0=chunk0; rfp_preview_member=1; unrelated_pref=keep",
      },
    });

    const t0 = performance.now();
    const res = await logoutPost(req);
    const elapsedMs = performance.now() - t0;

    expect(res.status).toBe(200);
    expect(elapsedMs).toBeLessThan(200);
    const body = (await res.json()) as { ok: boolean; url: string };
    expect(body).toEqual({ ok: true, url: "/login" });

    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("authjs.session-token=;") && c.includes("Max-Age=0"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("__Secure-authjs.session-token=;") && c.includes("Max-Age=0"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("authjs.session-token.0=;") && c.includes("Max-Age=0"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("rfp_preview_member=;") && c.includes("Max-Age=0"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("unrelated_pref="))).toBe(false);
  });
});
