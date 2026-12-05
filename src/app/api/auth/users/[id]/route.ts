import { z } from "zod";
import { HttpError, readJson, requireAdmin, route } from "@/lib/api";
import { deleteUser, toPublicUser, updateUser } from "@/lib/auth/users";

const Body = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  email: z.email("Enter a valid email").max(254).optional(),
  role: z.enum(["admin", "member"]).optional(),
});

export const PATCH = route(async (req: Request, ctx: RouteContext<"/api/auth/users/[id]">) => {
  requireAdmin(req);
  const { id } = await ctx.params;
  return { user: toPublicUser(updateUser(id, Body.parse(await readJson(req)))) };
});

export const DELETE = route(async (req: Request, ctx: RouteContext<"/api/auth/users/[id]">) => {
  const { user } = requireAdmin(req);
  const { id } = await ctx.params;
  if (id === user.id) throw new HttpError(400, "You can't delete your own account.");
  deleteUser(id);
  return { ok: true };
});
