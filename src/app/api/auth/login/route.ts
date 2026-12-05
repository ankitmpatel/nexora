import { z } from "zod";
import { HttpError, publicRoute, readJson } from "@/lib/api";
import { verifyAgainstDummy, verifyPassword } from "@/lib/auth/password";
import { LIMITS, clear, clientIp } from "@/lib/auth/rateLimit";
import { rateLimit, signedIn } from "@/lib/auth/respond";
import { findUserByEmail, normalizeEmail } from "@/lib/auth/users";

const Body = z.object({ email: z.string().max(254), password: z.string().max(1000) });

export const POST = publicRoute(async (req: Request) => {
  const { email, password } = Body.parse(await readJson(req));
  const key = normalizeEmail(email);
  rateLimit(req, "login", LIMITS.login, key);
  const user = findUserByEmail(key);
  const ok = user ? await verifyPassword(password, user.passwordHash) : await verifyAgainstDummy(password);
  if (!user || !ok) throw new HttpError(400, "Incorrect email or password.");
  clear(`login:${clientIp(req)}:${key}`);
  return signedIn(req, user);
});
