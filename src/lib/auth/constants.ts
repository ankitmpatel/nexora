/**
 * Auth constants shared by the proxy (which must stay free of database imports) and the server.
 */

export const SESSION_COOKIE = "af_session";

/** API keys start with this, so they're easy to spot (and to scan for in leaked code). */
export const API_KEY_PREFIX = "af_";

/** Optimistic check for the proxy: does the request carry an API key? */
export const hasBearer = (authorization: string | null) => Boolean(authorization && /^Bearer\s+\S/i.test(authorization));

/** Pages anyone can open. */
export const PUBLIC_PAGES = ["/login", "/setup", "/forgot-password", "/reset-password"];
/** …and pages under these: an emailed approval link carries its own one-time token. */
const PUBLIC_PAGE_PREFIXES = ["/approve/"];

/** API routes anyone can call. Everything else under /api needs a session. */
export const PUBLIC_API = [
  /^\/api\/auth\/(login|logout|setup|forgot|reset)$/,
  // Webhook triggers authenticate with their own optional secret.
  /^\/api\/hooks\/[^/]+$/,
  // Emailed approval links carry a one-time token.
  /^\/api\/approve\/[^/]+$/,
];

export const isPublicPage = (path: string) => PUBLIC_PAGES.includes(path) || PUBLIC_PAGE_PREFIXES.some((p) => path.startsWith(p) && path.length > p.length);
export const isPublicApi = (path: string) => PUBLIC_API.some((re) => re.test(path));

/** A post-login redirect target: only same-origin paths, never `//host` or `/\host`. */
export function safeNext(next: string | null | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  if (isPublicPage(next.split(/[?#]/)[0])) return fallback;
  return next;
}
