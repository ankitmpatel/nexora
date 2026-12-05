import crypto from "node:crypto";

/**
 * Password hashing with scrypt from node:crypto (no native addon needed).
 * Stored format: `scrypt$N$r$p$<salt b64>$<hash b64>`, so parameters can be raised later
 * without breaking existing hashes.
 */

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;
/** Long inputs make scrypt slow; nobody needs a password longer than this. */
export const MAX_PASSWORD_LENGTH = 256;

function scrypt(password: string, salt: Buffer, n: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password.normalize("NFKC"), salt, keylen, { N: n, r, p, maxmem: 128 * n * r * 2 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (password.length > MAX_PASSWORD_LENGTH) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), Number(n), Number(r), Number(p), expected.length);
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

/** Spend the same time as a real check, so a missing account can't be told apart by response time. */
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"));
export async function verifyAgainstDummy(password: string): Promise<false> {
  await verifyPassword(password, await DUMMY_HASH);
  return false;
}

/** Returns an error message, or null if the password is acceptable. */
export function checkPasswordPolicy(password: string, minLength: number): string | null {
  if (password.length < minLength) return `Password must be at least ${minLength} characters.`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  if (!password.trim()) return "Password can't be only spaces.";
  return null;
}

/** A random URL-safe token and the SHA-256 we store in its place. */
export function newToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
