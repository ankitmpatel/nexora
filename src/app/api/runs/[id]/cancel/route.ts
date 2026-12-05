import type { NextRequest } from "next/server";
import { assertWorkflowAccess, keyRoute } from "@/lib/api";
import { cancelRun } from "@/engine/bus";
import { getRun } from "@/lib/repo";

export const POST = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/runs/[id]/cancel">) => {
  const { id } = await ctx.params;
  assertWorkflowAccess(req, getRun(id).run.workflowId);
  return { cancelled: cancelRun(id) };
});
