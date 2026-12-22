import type { NextRequest } from "next/server";
import { assertWorkflowAccess, keyRoute, requestActor, requestApiKey } from "@/lib/api";
import { getRun } from "@/lib/repo";
import { rerunRun } from "@/engine/run";

/** Start a new run with the same input and session, on the current version (a draft run: the current draft). */
export const POST = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/runs/[id]/rerun">) => {
  const { id } = await ctx.params;
  assertWorkflowAccess(req, getRun(id).run.workflowId);
  // Scripts run what's published.
  const { runId } = rerunRun(id, { actor: requestActor(req), allowDraft: !requestApiKey(req) });
  return { runId };
});
