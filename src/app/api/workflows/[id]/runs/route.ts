import type { NextRequest } from "next/server";
import { assertWorkflowAccess, keyRoute } from "@/lib/api";
import { getWorkflow, listRuns } from "@/lib/repo";

export const GET = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/runs">) => {
  const { id } = await ctx.params;
  assertWorkflowAccess(req, id);
  getWorkflow(id);
  return listRuns(id);
});
