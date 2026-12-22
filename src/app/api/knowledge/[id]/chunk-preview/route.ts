import { z } from "zod";
import type { NextRequest } from "next/server";
import { readJson, route } from "@/lib/api";
import { previewChunks } from "@/lib/rag/kb";
import { ChunkingSchema } from "@/lib/rag/chunkingConfig";

const Body = z.object({ content: z.string().min(1).max(2_000_000), chunking: ChunkingSchema, name: z.string().max(200).optional() });

/** How a text would be chunked, without embedding or saving it. Semantic chunking still embeds sentences. */
export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/knowledge/[id]/chunk-preview">) => {
  const { id } = await ctx.params;
  const { content, chunking, name } = Body.parse(await readJson(req));
  return previewChunks(id, content, chunking, name);
});
