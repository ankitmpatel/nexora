import { z } from "zod";
import { HttpError, readJson, requireAdmin, route } from "@/lib/api";
import { getAuthConfig } from "@/lib/auth/config";
import { checkPasswordPolicy } from "@/lib/auth/password";
import { createUser, listUsers, toPublicUser } from "@/lib/auth/users";

export const GET = route(async (req: Request) => {
  requireAdmin(req);
  return { users: listUsers() };
});

const Body = z.object({
  name: z.string().trim().min(1, "Enter a name").max(100),
  email: z.email("Enter a valid email").max(254),
  password: z.string(),
  role: z.enum(["admin", "member"]).default("member"),
});

/** Admins add accounts directly; there is no public sign-up. */
export const POST = route(async (req: Request) => {
  requireAdmin(req);
  const body = Body.parse(await readJson(req));
  const problem = checkPasswordPolicy(body.password, getAuthConfig().passwordMinLength);
  if (problem) throw new HttpError(400, problem);
  return { user: toPublicUser(await createUser(body)) };
});
