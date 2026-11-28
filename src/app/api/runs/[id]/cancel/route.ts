import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { cancelRun } from "@/engine/bus";

export const POST = route(async (_req: NextRequest, ctx: RouteContext<"/api/runs/[id]/cancel">) => {
  const { id } = await ctx.params;
  return { cancelled: cancelRun(id) };
});
