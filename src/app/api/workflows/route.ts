import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { createWorkflow, listWorkflows } from "@/lib/repo";
import { refreshSchedules } from "@/lib/scheduler";

export const GET = route(async (req: Request) => {
  const agentId = new URL(req.url).searchParams.get("agentId") ?? undefined;
  return listWorkflows(agentId);
});

const CreateWorkflow = z.object({
  agentId: z.string().min(1),
  name: z.string().min(1).max(100),
  description: z.string().max(1000).default(""),
  duplicateOf: z.string().optional(),
});

export const POST = route(async (req: Request) => {
  const body = CreateWorkflow.parse(await readJson(req));
  let graph;
  if (body.duplicateOf) {
    // Copy what the editor shows, unpublished changes included.
    const { editorGraph, getWorkflow } = await import("@/lib/repo");
    graph = structuredClone(editorGraph(getWorkflow(body.duplicateOf)));
  }
  const wf = createWorkflow(body.agentId, body.name, body.description, graph);
  refreshSchedules();
  return wf;
});
