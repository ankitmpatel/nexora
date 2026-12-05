import crypto from "node:crypto";
import { and, count, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import type { ApiKey, User } from "@/db/schema";
import { API_KEY_PREFIX } from "./constants";
import { hashToken } from "./password";
import { AuthError } from "./users";

/**
 * API keys for scripts. Format: `af_` + 43 URL-safe characters (256 random bits). Only the SHA-256 is
 * stored, so keys can't be recovered later, only revoked. A key acts as its owner, works only on the run
 * endpoints, and can be limited to some workflows.
 */

export const MAX_KEYS_PER_USER = 50;
const TOUCH_EVERY = 60_000;

export interface PublicApiKey {
  id: string;
  name: string;
  prefix: string;
  workflowIds: string[] | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
  createdAt: number;
}

export const toPublicApiKey = (k: ApiKey): PublicApiKey => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  workflowIds: k.workflowIds ?? null,
  expiresAt: k.expiresAt,
  lastUsedAt: k.lastUsedAt,
  createdAt: k.createdAt,
});

export function listApiKeys(userId: string): PublicApiKey[] {
  return db.select().from(schema.apiKeys).where(eq(schema.apiKeys.userId, userId)).orderBy(schema.apiKeys.createdAt).all().map(toPublicApiKey);
}

/** Creates a key. The returned `key` is the only time the full value exists outside the caller. */
export function createApiKey(userId: string, input: { name: string; workflowIds?: string[] | null; expiresInDays?: number | null }): { key: string; apiKey: PublicApiKey } {
  const n = db.select({ n: count() }).from(schema.apiKeys).where(eq(schema.apiKeys.userId, userId)).get()!.n;
  if (n >= MAX_KEYS_PER_USER) throw new AuthError(400, `You can have at most ${MAX_KEYS_PER_USER} API keys. Revoke one first.`);

  let workflowIds: string[] | null = null;
  if (input.workflowIds) {
    workflowIds = [...new Set(input.workflowIds)];
    if (!workflowIds.length) throw new AuthError(400, "Pick at least one workflow, or allow all workflows.");
    const found = db.select({ id: schema.workflows.id }).from(schema.workflows).where(inArray(schema.workflows.id, workflowIds)).all();
    if (found.length !== workflowIds.length) throw new AuthError(400, "One of the selected workflows no longer exists.");
  }

  const key = API_KEY_PREFIX + crypto.randomBytes(32).toString("base64url");
  const row = {
    id: nanoid(),
    userId,
    name: input.name.trim(),
    prefix: key.slice(0, API_KEY_PREFIX.length + 6),
    hash: hashToken(key),
    workflowIds,
    expiresAt: input.expiresInDays ? Date.now() + input.expiresInDays * 86_400_000 : null,
  };
  db.insert(schema.apiKeys).values(row).run();
  return { key, apiKey: toPublicApiKey(db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, row.id)).get()!) };
}

export function revokeApiKey(userId: string, id: string) {
  const { changes } = db
    .delete(schema.apiKeys)
    .where(and(eq(schema.apiKeys.id, id), eq(schema.apiKeys.userId, userId)))
    .run();
  if (!changes) throw new AuthError(404, "API key not found");
}

export interface ApiKeyAuth {
  key: ApiKey;
  user: User;
}

/** Looks up a key; null if unknown or expired. Records when it was last used (at most once a minute). */
export function validateApiKey(key: string | null | undefined): ApiKeyAuth | null {
  if (!key || !key.startsWith(API_KEY_PREFIX) || key.length > 100) return null;
  const row = db
    .select({ key: schema.apiKeys, user: schema.users })
    .from(schema.apiKeys)
    .innerJoin(schema.users, eq(schema.users.id, schema.apiKeys.userId))
    .where(eq(schema.apiKeys.hash, hashToken(key)))
    .get();
  if (!row) return null;
  const now = Date.now();
  if (row.key.expiresAt && row.key.expiresAt <= now) return null;
  if (!row.key.lastUsedAt || now - row.key.lastUsedAt > TOUCH_EVERY) {
    db.update(schema.apiKeys).set({ lastUsedAt: now }).where(eq(schema.apiKeys.id, row.key.id)).run();
    row.key = { ...row.key, lastUsedAt: now };
  }
  return row;
}

export const keyAllowsWorkflow = (key: ApiKey, workflowId: string) => !key.workflowIds || key.workflowIds.includes(workflowId);

/** The bearer token from `Authorization: Bearer …`, if any. */
export function readBearer(req: Request): string | undefined {
  const h = req.headers.get("authorization");
  const m = h && /^Bearer\s+(\S+)\s*$/i.exec(h);
  return m ? m[1] : undefined;
}
