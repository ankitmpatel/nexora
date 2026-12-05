import { NextResponse } from "next/server";
import type { User } from "@/db/schema";
import { HttpError } from "@/lib/api";
import { clientIp, hit, type Limit } from "./rateLimit";
import { createSession, sessionCookie } from "./session";
import { toPublicUser } from "./users";

/** Starts a session for `user` and returns a response that sets its cookie. */
export function signedIn(req: Request, user: User, body: Record<string, unknown> = {}) {
  const { token, expiresAt } = createSession(user.id, req.headers.get("user-agent") ?? "");
  const res = NextResponse.json({ user: { ...toPublicUser(user), lastLoginAt: Date.now() }, ...body });
  res.cookies.set(sessionCookie(req, token, expiresAt));
  return res;
}

/** Throws 429 when `key` (scoped to the client IP) is over its limit. */
export function rateLimit(req: Request, action: string, limit: Limit, extra = "") {
  const wait = hit(`${action}:${clientIp(req)}:${extra}`, limit);
  if (wait) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? "s" : ""}.`);
}
