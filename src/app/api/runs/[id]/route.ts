import type { NextRequest } from "next/server";
import { assertWorkflowAccess, keyRoute } from "@/lib/api";
import { getRunTrace } from "@/lib/repo";
import { retryInfo } from "@/engine/run";

/** A run with its steps, spans (traced runs), sub-workflow runs, the run that started it, and whether it can be retried. */
export const GET = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/runs/[id]">) => {
  const { id } = await ctx.params;
  const result = getRunTrace(id);
  assertWorkflowAccess(req, result.run.workflowId);
  return { ...result, retry: await retryInfo(result.run) };
});
