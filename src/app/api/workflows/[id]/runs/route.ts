import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { getWorkflow, listRuns } from "@/lib/repo";

export const GET = route(async (_req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/runs">) => {
  const { id } = await ctx.params;
  getWorkflow(id);
  return listRuns(id);
});
