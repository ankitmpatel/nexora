import { currentSession, route } from "@/lib/api";
import { revokeApiKey } from "@/lib/auth/apiKeys";

export const DELETE = route(async (req: Request, ctx: RouteContext<"/api/auth/api-keys/[id]">) => {
  const { id } = await ctx.params;
  revokeApiKey(currentSession(req).user.id, id);
  return { ok: true };
});
