import { z } from "zod";
import { HttpError, currentSession, readJson, route } from "@/lib/api";
import { verifyPassword } from "@/lib/auth/password";
import { normalizeEmail, toPublicUser, updateUser } from "@/lib/auth/users";

export const GET = route(async (req: Request) => ({ user: toPublicUser(currentSession(req).user) }));

const Body = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100).optional(),
  email: z.email("Enter a valid email").max(254).optional(),
  /** Needed to change the email address. */
  currentPassword: z.string().max(1000).optional(),
});

export const PATCH = route(async (req: Request) => {
  const { user } = currentSession(req);
  const body = Body.parse(await readJson(req));
  if (body.email !== undefined && normalizeEmail(body.email) !== user.email) {
    if (!body.currentPassword || !(await verifyPassword(body.currentPassword, user.passwordHash))) {
      throw new HttpError(400, "Enter your current password to change your email.");
    }
  }
  return { user: toPublicUser(updateUser(user.id, { name: body.name, email: body.email })) };
});
