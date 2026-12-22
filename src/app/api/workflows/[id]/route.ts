import { z } from "zod";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db, schema } from "@/db/client";
import { HttpError, currentSession, readJson, route } from "@/lib/api";
import { editorView, getWorkflow, setDraft, touchAgent } from "@/lib/repo";
import { refreshSchedules } from "@/lib/scheduler";

type Ctx = RouteContext<"/api/workflows/[id]">;

export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  return editorView(getWorkflow(id));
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
  /** Saved to the draft, not live: publishing makes it live. Needs baseRevision. */
  graph: GraphSchema.optional(),
  /** The draft revision the editor's graph is based on; a stale one gets 409 (stale_draft). */
  baseRevision: z.number().int().min(0).optional(),
});

export const PUT = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const current = getWorkflow(id);
  const { graph, baseRevision, ...settings } = UpdateWorkflow.parse(await readJson(req));
  // The graph first: when it's stale, nothing is saved.
  if (graph) {
    if (baseRevision === undefined) throw new HttpError(400, "baseRevision is required to save the graph");
    setDraft(id, graph, baseRevision, currentSession(req).user.email);
  }
  // Settings take effect at once; they aren't part of a version.
  if (Object.keys(settings).length) {
    db.update(schema.workflows)
      .set({ ...settings, updatedAt: Date.now() })
      .where(eq(schema.workflows.id, id))
      .run();
  }
  touchAgent(current.agentId);
  // Triggers only read the published graph, so only switching the workflow on or off reschedules.
  if (settings.enabled !== undefined && settings.enabled !== current.enabled) refreshSchedules();
  return editorView(getWorkflow(id));
});

export const DELETE = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  getWorkflow(id);
  db.delete(schema.workflows).where(eq(schema.workflows.id, id)).run();
  refreshSchedules();
  return { ok: true };
});
