import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/db/client";

const t = schema.kvStore;
const MAX_KEY = 200;
const MAX_VALUE_BYTES = 256 * 1024;

export interface KvEntry {
  key: string;
  value: unknown;
  updatedAt: number;
  expiresAt: number | null;
}

const live = (now: number) => or(isNull(t.expiresAt), gt(t.expiresAt, now));

function checkKey(key: string) {
  const k = key.trim();
  if (!k) throw new Error("The key is empty.");
  if (k.length > MAX_KEY) throw new Error(`Keys can be at most ${MAX_KEY} characters.`);
  return k;
}

function checkValue(value: unknown) {
  const size = Buffer.byteLength(JSON.stringify(value ?? null));
  if (size > MAX_VALUE_BYTES) throw new Error(`The value is ${Math.round(size / 1024)} KB; the limit is ${MAX_VALUE_BYTES / 1024} KB.`);
}

const expiry = (ttlSeconds?: number) => (ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null);

/** Delete expired rows now and then, so the table doesn't grow forever. */
let lastSweep = 0;
function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  db.delete(t).where(lte(t.expiresAt, now)).run();
}

export function kvGet(scope: string, key: string): KvEntry | undefined {
  const now = Date.now();
  sweep(now);
  const row = db.select().from(t).where(and(eq(t.scope, scope), eq(t.key, checkKey(key)), live(now))).get();
  return row ? { key: row.key, value: row.value, updatedAt: row.updatedAt, expiresAt: row.expiresAt } : undefined;
}

export function kvSet(scope: string, key: string, value: unknown, ttlSeconds?: number): KvEntry {
  checkValue(value);
  const k = checkKey(key);
  const row = { scope, key: k, value: value ?? null, updatedAt: Date.now(), expiresAt: expiry(ttlSeconds) };
  db.insert(t).values(row).onConflictDoUpdate({ target: [t.scope, t.key], set: { value: row.value, updatedAt: row.updatedAt, expiresAt: row.expiresAt } }).run();
  return { key: k, value: row.value, updatedAt: row.updatedAt, expiresAt: row.expiresAt };
}

export function kvDelete(scope: string, key: string): boolean {
  return db.delete(t).where(and(eq(t.scope, scope), eq(t.key, checkKey(key)))).run().changes > 0;
}

/** Add `by` to a number (a missing or non-numeric value counts as 0). Atomic: better-sqlite3 transactions are synchronous. */
export function kvIncrement(scope: string, key: string, by = 1, ttlSeconds?: number): number {
  const k = checkKey(key);
  const now = Date.now();
  return db.transaction((tx) => {
    const row = tx.select().from(t).where(and(eq(t.scope, scope), eq(t.key, k), live(now))).get();
    const next = (typeof row?.value === "number" ? row.value : Number(row?.value) || 0) + by;
    const expiresAt = ttlSeconds ? expiry(ttlSeconds) : (row?.expiresAt ?? null);
    tx.insert(t).values({ scope, key: k, value: next, updatedAt: now, expiresAt }).onConflictDoUpdate({ target: [t.scope, t.key], set: { value: next, updatedAt: now, expiresAt } }).run();
    return next;
  });
}

/**
 * De-duplication in one step: records the key and returns false the first time, true afterwards
 * (until it expires).
 */
export function kvSeen(scope: string, key: string, ttlSeconds?: number): boolean {
  const k = checkKey(key);
  const now = Date.now();
  return db.transaction((tx) => {
    const row = tx.select({ key: t.key }).from(t).where(and(eq(t.scope, scope), eq(t.key, k), live(now))).get();
    if (row) return true;
    tx.insert(t).values({ scope, key: k, value: true, updatedAt: now, expiresAt: expiry(ttlSeconds) }).onConflictDoUpdate({ target: [t.scope, t.key], set: { value: true, updatedAt: now, expiresAt: expiry(ttlSeconds) } }).run();
    return false;
  });
}

export function kvList(scope: string, prefix = "", limit = 100): KvEntry[] {
  const now = Date.now();
  const esc = prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
  return db
    .select()
    .from(t)
    .where(and(eq(t.scope, scope), live(now), prefix ? sql`${t.key} LIKE ${`${esc}%`} ESCAPE '\\'` : undefined))
    .orderBy(asc(t.key))
    .limit(Math.min(1000, Math.max(1, limit)))
    .all()
    .map((r) => ({ key: r.key, value: r.value, updatedAt: r.updatedAt, expiresAt: r.expiresAt }));
}

export function kvClear(scope: string): number {
  return db.delete(t).where(eq(t.scope, scope)).run().changes;
}

export const agentScope = (agentId: string) => `agent:${agentId}`;
export const workflowScope = (workflowId: string) => `workflow:${workflowId}`;
