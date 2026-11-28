import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { getRun } from "@/lib/repo";

export const GET = route(async (_req: NextRequest, ctx: RouteContext<"/api/runs/[id]">) => {
  const { id } = await ctx.params;
  return getRun(id);
});
