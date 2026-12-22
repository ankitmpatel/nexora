import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { getKnowledgeBase, metadataFacets } from "@/lib/rag/kb";

/** The metadata keys this knowledge base's documents use, with some of their values, for filter pickers. */
export const GET = route(async (_req: NextRequest, ctx: RouteContext<"/api/knowledge/[id]/facets">) => {
  const { id } = await ctx.params;
  getKnowledgeBase(id);
  return metadataFacets(id, 50, 100);
});
