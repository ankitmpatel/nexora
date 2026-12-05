import type { NextRequest } from "next/server";
import { assertWorkflowAccess, keyRoute } from "@/lib/api";
import { getRun } from "@/lib/repo";

export const GET = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/runs/[id]">) => {
  const { id } = await ctx.params;
  const result = getRun(id);
  assertWorkflowAccess(req, result.run.workflowId);
  return result;
});
