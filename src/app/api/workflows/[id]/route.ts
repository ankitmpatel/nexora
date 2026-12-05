import { z } from "zod";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db, schema } from "@/db/client";
import { readJson, route } from "@/lib/api";
import { getWorkflow, touchAgent } from "@/lib/repo";
import { refreshSchedules } from "@/lib/scheduler";
import { validateGraph } from "@/engine/validate";

type Ctx = RouteContext<"/api/workflows/[id]">;

export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const wf = getWorkflow(id);
  return { workflow: wf, issues: validateGraph(wf.graph) };
});

const GraphSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.string().min(1),
      type: z.string().min(1),
      position: z.object({ x: z.number(), y: z.number() }),
      data: z.object({ label: z.string().optional(), config: z.record(z.string(), z.unknown()) }),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string().min(1),
      source: z.string().min(1),
      target: z.string().min(1),
      sourceHandle: z.string().nullish(),
      targetHandle: z.string().nullish(),
    }),
  ),
});

const UpdateWorkflow = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  enabled: z.boolean().optional(),
  recursionLimit: z.number().int().min(2).max(1000).optional(),
  traceEnabled: z.boolean().optional(),
  auditEnabled: z.boolean().optional(),
  graph: GraphSchema.optional(),
});

export const PUT = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const current = getWorkflow(id);
  const body = UpdateWorkflow.parse(await readJson(req));
  db.update(schema.workflows)
    .set({ ...body, version: current.version + 1, updatedAt: Date.now() })
    .where(eq(schema.workflows.id, id))
    .run();
  touchAgent(current.agentId);
  refreshSchedules();
  const wf = getWorkflow(id);
  return { workflow: wf, issues: validateGraph(wf.graph) };
});

export const DELETE = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  getWorkflow(id);
  db.delete(schema.workflows).where(eq(schema.workflows.id, id)).run();
  refreshSchedules();
  return { ok: true };
});
