import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig } from "@/auth.config";

const { auth } = NextAuth(authConfig);

export default auth((req) => {
  const { pathname } = req.nextUrl;

  if (
    pathname === "/login" ||
    pathname.startsWith("/api/auth") ||
    pathname === "/api/webhooks/pagecrawl" ||
    pathname.startsWith("/api/webhooks/pagecrawl/") ||
    pathname.startsWith("/api/cron/") ||
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/icon.png" ||
    pathname === "/apple-icon.png" ||
    pathname === "/brand-icon.png"
  ) {
    return NextResponse.next();
  }

  const isLoggedIn = Boolean(req.auth?.user);
  const role = (req.auth?.user as { role?: string } | undefined)?.role;

  if (!isLoggedIn || (role !== "admin" && role !== "member")) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", req.nextUrl.origin);
    loginUrl.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Admin-only routes (duplicates & hidden APIs are shared with members via route-level requireMemberOrAdminApi)
  const isSharedFilteredApi =
    pathname === "/api/admin/hidden" ||
    pathname.startsWith("/api/admin/hidden/") ||
    pathname === "/api/admin/duplicates" ||
    pathname.startsWith("/api/admin/duplicates/");

  if (
    (pathname.startsWith("/admin") ||
      pathname.startsWith("/settings") ||
      pathname.startsWith("/api/admin")) &&
    !isSharedFilteredApi
  ) {
    if (role !== "admin") {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      return NextResponse.redirect(new URL("/", req.nextUrl.origin));
    }
  }

  return NextResponse.next();
});

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|brand-icon.png).*)"],
};
