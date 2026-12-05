import { and, count, eq, ne } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import type { User } from "@/db/schema";
import { hashPassword } from "./password";

export type Role = User["role"];

/** What the browser may see about a user. */
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  lastLoginAt: number | null;
  createdAt: number;
}

export const toPublicUser = (u: User): PublicUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  lastLoginAt: u.lastLoginAt,
  createdAt: u.createdAt,
});

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export class AuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const countUsers = () => db.select({ n: count() }).from(schema.users).get()!.n;

export const findUserByEmail = (email: string) => db.select().from(schema.users).where(eq(schema.users.email, normalizeEmail(email))).get();

export const findUserById = (id: string) => db.select().from(schema.users).where(eq(schema.users.id, id)).get();

export const listUsers = () => db.select().from(schema.users).orderBy(schema.users.createdAt).all().map(toPublicUser);

/**
 * Creates a user. With `onlyIfNone`, the count check and insert run in one transaction, so two
 * people racing through /setup can't both become the first admin.
 */
export async function createUser(input: { email: string; name: string; password: string; role: Role }, opts: { onlyIfNone?: boolean } = {}): Promise<User> {
  const passwordHash = await hashPassword(input.password);
  const email = normalizeEmail(input.email);
  const row = { id: nanoid(), email, name: input.name.trim(), passwordHash, role: input.role };
  db.transaction((tx) => {
    if (opts.onlyIfNone && tx.select({ n: count() }).from(schema.users).get()!.n > 0) throw new AuthError(409, "Setup is already complete. Sign in instead.");
    if (tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).get()) throw new AuthError(409, "A user with that email already exists.");
    tx.insert(schema.users).values(row).run();
  });
  return findUserById(row.id)!;
}

const otherAdmins = (id: string) =>
  db
    .select({ n: count() })
    .from(schema.users)
    .where(and(eq(schema.users.role, "admin"), ne(schema.users.id, id)))
    .get()!.n;

export function updateUser(id: string, patch: { email?: string; name?: string; role?: Role }): User {
  const user = findUserById(id);
  if (!user) throw new AuthError(404, "User not found");
  const set: Partial<User> = { updatedAt: Date.now() };
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.email !== undefined && normalizeEmail(patch.email) !== user.email) {
    const email = normalizeEmail(patch.email);
    if (findUserByEmail(email)) throw new AuthError(409, "A user with that email already exists.");
    set.email = email;
  }
  if (patch.role !== undefined && patch.role !== user.role) {
    if (user.role === "admin" && otherAdmins(id) === 0) throw new AuthError(400, "There must be at least one admin.");
    set.role = patch.role;
  }
  db.update(schema.users).set(set).where(eq(schema.users.id, id)).run();
  return findUserById(id)!;
}

/** Sets a new password and signs the user out everywhere (except `keepSessionId`, if given). */
export async function setPassword(id: string, password: string, keepSessionId?: string) {
  const passwordHash = await hashPassword(password);
  db.transaction((tx) => {
    tx.update(schema.users).set({ passwordHash, updatedAt: Date.now() }).where(eq(schema.users.id, id)).run();
    const where = keepSessionId ? and(eq(schema.authSessions.userId, id), ne(schema.authSessions.id, keepSessionId)) : eq(schema.authSessions.userId, id);
    tx.delete(schema.authSessions).where(where).run();
    tx.delete(schema.passwordResets).where(eq(schema.passwordResets.userId, id)).run();
  });
}

export function deleteUser(id: string) {
  const user = findUserById(id);
  if (!user) throw new AuthError(404, "User not found");
  if (user.role === "admin" && otherAdmins(id) === 0) throw new AuthError(400, "You can't delete the last admin.");
  db.delete(schema.users).where(eq(schema.users.id, id)).run();
}
