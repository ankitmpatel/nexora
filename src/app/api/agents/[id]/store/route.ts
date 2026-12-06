import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { HttpError, route } from "@/lib/api";
import { getAgent } from "@/lib/repo";
import { agentScope, kvClear, kvDelete, kvList, workflowScope } from "@/lib/kv";

type Ctx = RouteContext<"/api/agents/[id]/store">;

/** The data-store scopes an agent owns: its own, and one per workflow. */
function scopesOf(agentId: string) {
  const wfs = db.select({ id: schema.workflows.id, name: schema.workflows.name }).from(schema.workflows).where(eq(schema.workflows.agentId, agentId)).all();
  return [{ scope: agentScope(agentId), label: "All workflows" }, ...wfs.map((w) => ({ scope: workflowScope(w.id), label: w.name }))];
}

/** Values saved by Data store nodes and store_* tools. */
export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  getAgent(id);
  const entries = scopesOf(id).flatMap((s) => kvList(s.scope, "", 500).map((e) => ({ ...e, scope: s.scope, scopeLabel: s.label })));
  return { entries };
});

/** Body: { scope, key } to delete one value, or { scope } to clear a scope. */
export const DELETE = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  getAgent(id);
  const body = (await req.json().catch(() => ({}))) as { scope?: string; key?: string };
  if (!body.scope || !scopesOf(id).some((s) => s.scope === body.scope)) throw new HttpError(400, "Unknown scope");
  if (body.key) return { deleted: kvDelete(body.scope, body.key) ? 1 : 0 };
  return { deleted: kvClear(body.scope) };
});
