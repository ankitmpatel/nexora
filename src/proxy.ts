import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, hasBearer, isPublicApi, isPublicPage } from "@/lib/auth/constants";

/**
 * Optimistic auth gate: only checks that a session cookie (or, for the API, an API key) is present;
 * no database access here. The credential itself is verified by `route()` in API handlers and
 * `requireUser()` in pages.
 */
export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (req.cookies.has(SESSION_COOKIE)) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    if (isPublicApi(pathname) || hasBearer(req.headers.get("authorization"))) return NextResponse.next();
    return NextResponse.json({ error: "Not signed in", code: "unauthenticated" }, { status: 401 });
  }

  if (isPublicPage(pathname)) return NextResponse.next();

  const login = new URL("/login", req.url);
  if (pathname !== "/") login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except Next internals and static files in /public.
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)"],
};
