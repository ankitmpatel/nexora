import { and, eq, gt, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { appBaseUrl, getAuthConfig } from "./config";
import { passwordResetEmail, sendMail, type MailResult } from "./mail";
import { checkPasswordPolicy, hashToken, newToken } from "./password";
import { AuthError, findUserByEmail, findUserById, setPassword } from "./users";

export const RESET_MINUTES = 60;

/** Creates a one-time reset link for a user, replacing any earlier unused links. */
export function createResetLink(userId: string): { link: string; expiresAt: number } {
  const { token, hash } = newToken();
  const expiresAt = Date.now() + RESET_MINUTES * 60_000;
  db.transaction((tx) => {
    tx.delete(schema.passwordResets).where(eq(schema.passwordResets.userId, userId)).run();
    tx.insert(schema.passwordResets).values({ id: hash, userId, expiresAt }).run();
  });
  return { link: `${appBaseUrl()}/reset-password?token=${encodeURIComponent(token)}`, expiresAt };
}

/**
 * Handles "forgot password". Always behaves the same whether or not the email has an account,
 * so the form can't be used to find out who has one.
 */
export async function requestPasswordReset(email: string): Promise<MailResult> {
  const user = findUserByEmail(email);
  const delivered = Boolean(getAuthConfig().smtp);
  if (!user) return { delivered };
  const { link } = createResetLink(user.id);
  // Send in the background: waiting on SMTP would make known emails measurably slower to answer,
  // and a failure must not be shown to the requester either (both would confirm the account).
  void sendMail({ to: user.email, ...passwordResetEmail(user.name, link, RESET_MINUTES) }).catch((e) =>
    console.error(`[auth] Sending the password reset email to ${user.email} failed:`, e),
  );
  return { delivered };
}

function findValidReset(token: string) {
  if (!token || token.length > 200) return undefined;
  return db
    .select()
    .from(schema.passwordResets)
    .where(and(eq(schema.passwordResets.id, hashToken(token)), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, Date.now())))
    .get();
}

/** The email a reset token belongs to, or null if the token is invalid, used or expired. */
export function inspectResetToken(token: string): { email: string } | null {
  const reset = findValidReset(token);
  const user = reset && findUserById(reset.userId);
  return user ? { email: user.email } : null;
}

/** Sets the new password, burns the token, and signs the user out everywhere. */
export async function completePasswordReset(token: string, password: string) {
  const reset = findValidReset(token);
  if (!reset) throw new AuthError(400, "This reset link is invalid or has expired. Ask for a new one.");
  const problem = checkPasswordPolicy(password, getAuthConfig().passwordMinLength);
  if (problem) throw new AuthError(400, problem);
  // Claim the token first, so a link can't be used twice even by concurrent requests.
  const claimed = db
    .update(schema.passwordResets)
    .set({ usedAt: Date.now() })
    .where(and(eq(schema.passwordResets.id, reset.id), isNull(schema.passwordResets.usedAt)))
    .run().changes;
  if (!claimed) throw new AuthError(400, "This reset link has already been used.");
  await setPassword(reset.userId, password);
  return findUserById(reset.userId)!;
}
