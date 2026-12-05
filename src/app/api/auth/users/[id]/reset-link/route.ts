import { HttpError, requireAdmin, route } from "@/lib/api";
import { createResetLink } from "@/lib/auth/reset";
import { findUserById } from "@/lib/auth/users";

/** Admin: a one-time reset link to pass to the user, for when email isn't set up. */
export const POST = route(async (req: Request, ctx: RouteContext<"/api/auth/users/[id]/reset-link">) => {
  requireAdmin(req);
  const { id } = await ctx.params;
  if (!findUserById(id)) throw new HttpError(404, "User not found");
  return createResetLink(id);
});
