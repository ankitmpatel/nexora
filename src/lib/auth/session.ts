import { and, eq, gt, lt, ne } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { AuthSession, User } from "@/db/schema";
import { getAuthConfig } from "./config";
import { SESSION_COOKIE } from "./constants";
import { hashToken, newToken } from "./password";

/**
 * Database-backed sessions. The cookie holds a random token; the table stores its SHA-256.
 * Sessions slide: each use (at most once a minute) pushes expiry to now + the configured length.
 *
 * This module works on plain Request objects (no next/headers), so route handlers, the proxy-free
 * stream route, and tests can all use it.
 */

const DAY = 86_400_000;
const TOUCH_EVERY = 60_000;

export interface SessionUser {
  user: User;
  session: AuthSession;
  /** Expiry moved forward on this request; the cookie should be re-sent with the new date. */
  renewed?: boolean;
}

export function createSession(userId: string, userAgent = ""): { token: string; expiresAt: number } {
  const { token, hash } = newToken();
  const now = Date.now();
  const expiresAt = now + getAuthConfig().sessionDays * DAY;
  db.insert(schema.authSessions).values({ id: hash, userId, userAgent: userAgent.slice(0, 300), expiresAt, lastSeenAt: now, createdAt: now }).run();
  db.update(schema.users).set({ lastLoginAt: now }).where(eq(schema.users.id, userId)).run();
  // Housekeeping: drop expired sessions now and then.
  if (Math.random() < 0.05) db.delete(schema.authSessions).where(lt(schema.authSessions.expiresAt, now)).run();
  return { token, expiresAt };
}

export function validateSessionToken(token: string | undefined | null): SessionUser | null {
  if (!token || token.length > 200) return null;
  const now = Date.now();
  const row = db
    .select({ session: schema.authSessions, user: schema.users })
    .from(schema.authSessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.authSessions.userId))
    .where(and(eq(schema.authSessions.id, hashToken(token)), gt(schema.authSessions.expiresAt, now)))
    .get();
  if (!row) return null;
  if (now - row.session.lastSeenAt > TOUCH_EVERY) {
    const expiresAt = now + getAuthConfig().sessionDays * DAY;
    db.update(schema.authSessions).set({ lastSeenAt: now, expiresAt }).where(eq(schema.authSessions.id, row.session.id)).run();
    return { ...row, session: { ...row.session, lastSeenAt: now, expiresAt }, renewed: true };
  }
  return row;
}

export function deleteSessionToken(token: string | undefined | null) {
  if (token) db.delete(schema.authSessions).where(eq(schema.authSessions.id, hashToken(token))).run();
}

export function listUserSessions(userId: string) {
  return db
    .select()
    .from(schema.authSessions)
    .where(and(eq(schema.authSessions.userId, userId), gt(schema.authSessions.expiresAt, Date.now())))
    .orderBy(schema.authSessions.lastSeenAt)
    .all()
    .reverse();
}

/** Signs a user out of every session except `keepSessionId`. */
export function revokeOtherSessions(userId: string, keepSessionId: string) {
  return db
    .delete(schema.authSessions)
    .where(and(eq(schema.authSessions.userId, userId), ne(schema.authSessions.id, keepSessionId)))
    .run().changes;
}

// ---- Request / cookie helpers ----

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export const readSessionToken = (req: Request) => readCookie(req, SESSION_COOKIE);

/** Sessions per request object, so several checks in one request hit the database once. */
const perRequest = new WeakMap<Request, SessionUser | null>();

export function getRequestSession(req: Request): SessionUser | null {
  if (perRequest.has(req)) return perRequest.get(req)!;
  const s = validateSessionToken(readSessionToken(req));
  perRequest.set(req, s);
  return s;
}

function isHttps(req: Request) {
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return (proto ?? new URL(req.url).protocol.replace(":", "")) === "https";
}

/** Options for the session cookie. `Secure` is set when the app is served over HTTPS. */
export function sessionCookie(req: Request, token: string, expiresAt: number) {
  return {
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isHttps(req),
    path: "/",
    expires: new Date(expiresAt),
  };
}

export function clearedSessionCookie(req: Request) {
  return { ...sessionCookie(req, "", 0), maxAge: 0 };
}

/**
 * Rejects cross-origin state-changing requests. SameSite=Lax covers other sites, but not other
 * apps on the same host (http://localhost:8080 is "same-site" with http://localhost:3000).
 */
export function isCrossOrigin(req: Request): boolean {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return false;
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "cross-site";
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return true;
  }
  const hosts = [req.headers.get("x-forwarded-host"), req.headers.get("host"), new URL(req.url).host].filter(Boolean).map((h) => h!.split(",")[0].trim());
  return !hosts.includes(originHost);
}
