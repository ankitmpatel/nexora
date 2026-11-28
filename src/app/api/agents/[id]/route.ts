import { z } from "zod";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db, schema } from "@/db/client";
import { readJson, route } from "@/lib/api";
import { getAgent, listSessions, listWorkflows } from "@/lib/repo";
import { refreshSchedules } from "@/lib/scheduler";

export const GET = route(async (_req: NextRequest, ctx: RouteContext<"/api/agents/[id]">) => {
  const { id } = await ctx.params;
  return { agent: getAgent(id), workflows: listWorkflows(id), sessions: listSessions(id) };
});

const UpdateAgent = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  defaultProvider: z.enum(["anthropic", "openai", "ollama"]).optional(),
  defaultModel: z.string().min(1).optional(),
  systemPrompt: z.string().optional(),
});

export const PATCH = route(async (req: NextRequest, ctx: RouteContext<"/api/agents/[id]">) => {
  const { id } = await ctx.params;
  getAgent(id);
  const body = UpdateAgent.parse(await readJson(req));
  db.update(schema.agents).set({ ...body, updatedAt: Date.now() }).where(eq(schema.agents.id, id)).run();
  return getAgent(id);
});

export const DELETE = route(async (_req: NextRequest, ctx: RouteContext<"/api/agents/[id]">) => {
  const { id } = await ctx.params;
  getAgent(id);
  db.delete(schema.agents).where(eq(schema.agents.id, id)).run();
  refreshSchedules();
  return { ok: true };
});
