import { z } from "zod";
import type { NextRequest } from "next/server";
import { HttpError, assertWorkflowAccess, keyRoute, readJson, requestActor, requestApiKey } from "@/lib/api";
import { getRun } from "@/lib/repo";
import { RunRetryError, retryRun } from "@/engine/run";

const RetryBody = z.object({
  /** run (default): the graph the run used. editor: the editor's graph, so a fixed setting is picked up (signed-in users only). */
  from: z.enum(["run", "editor"]).optional(),
});

/** Continue a failed run from the step that failed. The same run continues; 409 says why when it can't. */
export const POST = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/runs/[id]/retry">) => {
  const { id } = await ctx.params;
  assertWorkflowAccess(req, getRun(id).run.workflowId);
  const { from } = RetryBody.parse(await readJson(req));
  if (from === "editor" && requestApiKey(req)) throw new HttpError(403, "API keys can only retry with the graph the run used");
  try {
    const { runId } = await retryRun(id, { actor: requestActor(req), from });
    return { runId };
  } catch (e) {
    if (e instanceof RunRetryError) throw new HttpError(409, e.message);
    throw e;
  }
});
