import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { getWorkflow, workflowUsage } from "@/lib/repo";

/** Runs, tokens and cost for a workflow over the last `days` days (default 30). */
export const GET = route(async (req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/usage">) => {
  const { id } = await ctx.params;
  getWorkflow(id);
  const days = Math.min(365, Math.max(1, Number(new URL(req.url).searchParams.get("days")) || 30));
  return { days, ...workflowUsage(id, Date.now() - days * 86_400_000) };
});
