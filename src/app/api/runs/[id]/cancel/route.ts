import type { NextRequest } from "next/server";
import { assertWorkflowAccess, keyRoute } from "@/lib/api";
import { cancelRun } from "@/engine/bus";
import { getRun } from "@/lib/repo";
import { cancelWaitingRun } from "@/engine/run";

export const POST = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/runs/[id]/cancel">) => {
  const { id } = await ctx.params;
  assertWorkflowAccess(req, getRun(id).run.workflowId);
  // A run paused at an Approval step isn't executing, so there's nothing to abort: close it directly.
  return { cancelled: cancelRun(id) || cancelWaitingRun(id) };
});
