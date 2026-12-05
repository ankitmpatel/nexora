import { z } from "zod";
import { HttpError, currentSession, readJson, route } from "@/lib/api";
import { getAuthConfig } from "@/lib/auth/config";
import { checkPasswordPolicy, verifyPassword } from "@/lib/auth/password";
import { LIMITS } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/lib/auth/respond";
import { setPassword } from "@/lib/auth/users";

const Body = z.object({ currentPassword: z.string().max(1000), newPassword: z.string() });

/** Changes your password and signs out your other sessions (this one stays signed in). */
export const POST = route(async (req: Request) => {
  const { user, session } = currentSession(req);
  rateLimit(req, "password", LIMITS.login, user.id);
  const { currentPassword, newPassword } = Body.parse(await readJson(req));
  if (!(await verifyPassword(currentPassword, user.passwordHash))) throw new HttpError(400, "Your current password is incorrect.");
  const problem = checkPasswordPolicy(newPassword, getAuthConfig().passwordMinLength);
  if (problem) throw new HttpError(400, problem);
  await setPassword(user.id, newPassword, session.id);
  return { ok: true };
});
