/**
 * Fixed-window, in-memory rate limiting for sign-in and password reset requests.
 * A single-process local app needs nothing more; the map survives dev hot reloads.
 */

type Bucket = { count: number; resetAt: number };
const g = globalThis as unknown as { __authRate?: Map<string, Bucket> };
const buckets = (g.__authRate ??= new Map());

export interface Limit {
  max: number;
  windowMs: number;
}

export const LIMITS = {
  login: { max: 10, windowMs: 15 * 60_000 },
  forgot: { max: 5, windowMs: 15 * 60_000 },
  reset: { max: 10, windowMs: 15 * 60_000 },
} satisfies Record<string, Limit>;

/** Counts one attempt. Returns seconds until the window resets if over the limit, else 0. */
export function hit(key: string, limit: Limit, now = Date.now()): number {
  if (buckets.size > 10_000) for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + limit.windowMs };
    buckets.set(key, b);
  }
  b.count++;
  return b.count > limit.max ? Math.ceil((b.resetAt - now) / 1000) : 0;
}

export function clear(key: string) {
  buckets.delete(key);
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}
