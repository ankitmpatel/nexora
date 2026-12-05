import { z } from "zod";
import type { NextRequest } from "next/server";
import { HttpError, assertWorkflowAccess, keyRoute, readJson, requestActor, requestApiKey } from "@/lib/api";
import { getWorkflow } from "@/lib/repo";
import { startRun } from "@/engine/run";
import { GraphValidationError } from "@/engine/compile";
import { validateGraph } from "@/engine/validate";

const RunBody = z.object({
  input: z.unknown().optional(),
  sessionId: z.string().max(100).optional(),
  wait: z.boolean().optional(),
});

/** Starts a run. Scripts can call this with an API key (`Authorization: Bearer af_…`). */
export const POST = keyRoute(async (req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/run">) => {
  const { id } = await ctx.params;
  assertWorkflowAccess(req, id);
  const wf = getWorkflow(id);
  const errors = validateGraph(wf.graph).filter((i) => i.level === "error");
  if (errors.length) throw new HttpError(422, "Workflow has errors", errors);
  const body = RunBody.parse(await readJson(req));
  try {
    const { runId, done } = startRun({ workflowId: id, input: body.input ?? {}, sessionId: body.sessionId, trigger: requestApiKey(req) ? "api" : "manual", actor: requestActor(req) });
    if (body.wait) return await done;
    return { runId };
  } catch (e) {
    if (e instanceof GraphValidationError) throw new HttpError(422, e.message, e.issues);
    throw e;
  }
});
