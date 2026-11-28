import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { deleteSession, getAgent } from "@/lib/repo";
import { clearSessionMemory, getThreadMessages, listThreads } from "@/lib/llm/checkpointer";

type Ctx = RouteContext<"/api/agents/[id]/sessions/[sessionKey]">;

/** Memory threads (one per memory key) and their messages for a session. */
export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id, sessionKey } = await ctx.params;
  getAgent(id);
  const prefix = `${id}:${sessionKey}:`;
  const threads = await Promise.all(
    listThreads(prefix).map(async (t) => ({ memoryKey: t.slice(prefix.length), messages: await getThreadMessages(t) })),
  );
  return { sessionKey, threads };
});

export const DELETE = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id, sessionKey } = await ctx.params;
  getAgent(id);
  const cleared = await clearSessionMemory(id, sessionKey);
  deleteSession(id, sessionKey);
  return { ok: true, clearedThreads: cleared };
});
