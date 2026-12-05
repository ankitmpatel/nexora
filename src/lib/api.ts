import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { SESSION_COOKIE } from "@/lib/auth/constants";
import { getRequestSession, isCrossOrigin, readSessionToken, sessionCookie, type SessionUser } from "@/lib/auth/session";
import { AuthError } from "@/lib/auth/users";
import { keyAllowsWorkflow, readBearer, validateApiKey, type ApiKeyAuth } from "@/lib/auth/apiKeys";
import type { RunActor } from "@/db/schema";

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export const notFound = (what = "Not found") => new HttpError(404, what);

interface RouteOptions {
  /** Require a signed-in user (default true). */
  auth?: boolean;
  /** Reject cross-origin POST/PUT/PATCH/DELETE (default true). Off for webhooks, which servers call. */
  sameOrigin?: boolean;
  /** Also accept an API key (`Authorization: Bearer af_…`). Only the workflow run endpoints do. */
  apiKey?: boolean;
}

const keysPerRequest = new WeakMap<Request, ApiKeyAuth>();

/**
 * Checks the request's credentials. Returns an error response, or null when the request may go on.
 * An API key, when sent, takes precedence over the session cookie, and is refused on endpoints that
 * don't accept keys rather than silently ignored.
 */
export function authenticate(req: Request, opts: { apiKey?: boolean } = {}): Response | null {
  const bearer = readBearer(req);
  if (bearer !== undefined || req.headers.has("authorization")) {
    if (!opts.apiKey) return NextResponse.json({ error: "API keys can only be used with the workflow run endpoints", code: "api_key_not_allowed" }, { status: 403 });
    const auth = validateApiKey(bearer);
    if (!auth) return NextResponse.json({ error: "Invalid, expired or revoked API key", code: "invalid_api_key" }, { status: 401 });
    keysPerRequest.set(req, auth);
    return null;
  }
  if (!getRequestSession(req)) return NextResponse.json({ error: "Not signed in", code: "unauthenticated" }, { status: 401 });
  return null;
}

/** The API key a request was authenticated with, if it used one. */
export const requestApiKey = (req: Request): ApiKeyAuth | undefined => keysPerRequest.get(req);

/** For endpoints that accept API keys: refuses keys limited to other workflows. Sessions may use any workflow. */
export function assertWorkflowAccess(req: Request, workflowId: string) {
  const auth = requestApiKey(req);
  if (auth && !keyAllowsWorkflow(auth.key, workflowId)) throw new HttpError(403, "This API key can't access this workflow");
}

function wrap<A extends unknown[]>(fn: (...args: A) => Promise<Response | unknown>, opts: RouteOptions) {
  return async (...args: A): Promise<Response> => {
    try {
      const req = args[0] instanceof Request ? args[0] : undefined;
      let session: SessionUser | null = null;
      if (req && opts.sameOrigin !== false && isCrossOrigin(req)) throw new HttpError(403, "Cross-origin request blocked");
      if (opts.auth !== false) {
        if (!req) return NextResponse.json({ error: "Not signed in", code: "unauthenticated" }, { status: 401 });
        const denied = authenticate(req, opts);
        if (denied) return denied;
        session = requestApiKey(req) ? null : getRequestSession(req);
      }
      const res = await fn(...args);
      const out = res instanceof Response ? res : NextResponse.json(res ?? { ok: true });
      // Sliding sessions: send the cookie again with the later expiry.
      if (session?.renewed && req && out instanceof NextResponse && !out.cookies.get(SESSION_COOKIE)) {
        const token = readSessionToken(req);
        if (token) out.cookies.set(sessionCookie(req, token, session.session.expiresAt));
      }
      return out;
    } catch (err) {
      if (err instanceof HttpError || err instanceof AuthError) {
        return NextResponse.json({ error: err.message, details: err instanceof HttpError ? err.details : undefined }, { status: err.status });
      }
      if (err instanceof ZodError) return NextResponse.json({ error: "Invalid request", details: err.issues }, { status: 400 });
      console.error(err);
      return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
    }
  };
}

/** Wrap a route handler: requires a signed-in user; JSON errors for thrown HttpError / ZodError / anything else. */
export function route<A extends unknown[]>(fn: (...args: A) => Promise<Response | unknown>) {
  return wrap(fn, {});
}

/**
 * Like `route`, but scripts may also call it with an API key. Handlers must call
 * `assertWorkflowAccess(req, workflowId)` for whatever workflow they touch.
 */
export function keyRoute<A extends unknown[]>(fn: (...args: A) => Promise<Response | unknown>) {
  return wrap(fn, { apiKey: true });
}

/** Like `route`, for handlers anyone may call (sign-in, password reset, webhooks). */
export function publicRoute<A extends unknown[]>(fn: (...args: A) => Promise<Response | unknown>, opts: Omit<RouteOptions, "auth"> = {}) {
  return wrap(fn, { ...opts, auth: false });
}

/** The signed-in user for a request inside `route()`. */
export function currentSession(req: Request): SessionUser {
  const s = getRequestSession(req);
  if (!s) throw new HttpError(401, "Not signed in");
  return s;
}

/** The signed-in user, who must be an admin. */
export function requireAdmin(req: Request): SessionUser {
  const s = currentSession(req);
  if (s.user.role !== "admin") throw new HttpError(403, "Only admins can do this");
  return s;
}

/** The client's address as the proxy in front of the app reports it; empty when there's no proxy. */
export function clientIp(req: Request): string | undefined {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || req.headers.get("x-real-ip") || undefined;
}

/** Who is making a request, for run records and audit logs. Call inside route() / keyRoute(). */
export function requestActor(req: Request): RunActor {
  const ip = clientIp(req);
  const userAgent = req.headers.get("user-agent")?.slice(0, 300) || undefined;
  const key = requestApiKey(req);
  if (key) return { type: "api_key", id: key.key.id, label: `${key.key.name} (${key.key.prefix}…)`, userId: key.user.id, ip, userAgent };
  const s = getRequestSession(req);
  if (s) return { type: "user", id: s.user.id, label: s.user.email, ip, userAgent };
  return { type: "webhook", ip, userAgent };
}

export async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Body must be valid JSON");
  }
}

/** Run a loader; turn a 404 HttpError into Next's notFound(). */
export async function loadOr404<T>(fn: () => T): Promise<T> {
  try {
    return fn();
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) {
      const { notFound } = await import("next/navigation");
      notFound();
    }
    throw e;
  }
}
