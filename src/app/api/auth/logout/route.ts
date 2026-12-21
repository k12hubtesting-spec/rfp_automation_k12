import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const EXPLICIT_AUTH_COOKIES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
  "authjs.csrf-token",
  "__Host-authjs.csrf-token",
  "authjs.callback-url",
  "__Secure-authjs.callback-url",
  "next-auth.session-token",
  "__Secure-next-auth.session-token",
  "next-auth.csrf-token",
  "__Host-next-auth.csrf-token",
  "next-auth.callback-url",
  "__Secure-next-auth.callback-url",
  "rfp_preview_member",
];

function isAuthCookieName(name: string): boolean {
  return (
    name === "rfp_preview_member" ||
    name.startsWith("authjs.") ||
    name.startsWith("__Secure-authjs.") ||
    name.startsWith("__Host-authjs.") ||
    name.startsWith("next-auth.") ||
    name.startsWith("__Secure-next-auth.") ||
    name.startsWith("__Host-next-auth.")
  );
}

/**
 * Lightweight cookie-clearing logout endpoint with zero DB / bcrypt imports so
 * serverless cold-starts and persistent runtimes sign out immediately.
 */
export async function POST(req: NextRequest) {
  const res = NextResponse.json({ ok: true, url: "/login" });
  const cookieNames = new Set<string>(EXPLICIT_AUTH_COOKIES);

  for (const c of req.cookies.getAll()) {
    if (isAuthCookieName(c.name)) {
      cookieNames.add(c.name);
    }
  }

  for (const name of cookieNames) {
    const isSecurePrefix = name.startsWith("__Secure-") || name.startsWith("__Host-");
    res.cookies.set(name, "", {
      path: "/",
      maxAge: 0,
      expires: new Date(0),
      httpOnly: true,
      sameSite: "lax",
      secure: isSecurePrefix || req.nextUrl.protocol === "https:",
    });
  }

  return res;
}
