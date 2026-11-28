import { z } from "zod";
import type { NextRequest } from "next/server";
import { readJson, route } from "@/lib/api";
import { searchKnowledgeBase } from "@/lib/rag/kb";

const Body = z.object({ query: z.string().min(1), k: z.number().int().min(1).max(20).default(4) });

export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/knowledge/[id]/search">) => {
  const { id } = await ctx.params;
  const { query, k } = Body.parse(await readJson(req));
  return searchKnowledgeBase(id, query, k);
});
