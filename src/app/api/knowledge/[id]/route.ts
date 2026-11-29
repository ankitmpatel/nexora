import type { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { getKnowledgeBase, setKnowledgeBaseEmbedding } from "@/lib/rag/kb";
import { EMBEDDING_PROVIDER_IDS } from "@/lib/llm/models";

type Ctx = RouteContext<"/api/knowledge/[id]">;

export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const kb = getKnowledgeBase(id);
  const documents = db
    .select({ id: schema.kbDocuments.id, name: schema.kbDocuments.name, chunkCount: schema.kbDocuments.chunkCount, createdAt: schema.kbDocuments.createdAt })
    .from(schema.kbDocuments)
    .where(eq(schema.kbDocuments.kbId, id))
    .orderBy(desc(schema.kbDocuments.createdAt))
    .all();
  return { kb: { ...kb, chunkCount: documents.reduce((n, d) => n + d.chunkCount, 0) }, documents };
});

const Patch = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  embeddingProvider: z.enum(EMBEDDING_PROVIDER_IDS).optional(),
  embeddingModel: z.string().min(1).max(200).optional(),
});

/** Rename, or switch embedding provider/model (re-embeds all chunks). */
export const PATCH = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const body = Patch.parse(await readJson(req));
  const kb = getKnowledgeBase(id);
  let reembedded = 0;
  if (body.embeddingProvider || body.embeddingModel) {
    const provider = body.embeddingProvider ?? kb.embeddingProvider;
    const model = body.embeddingModel ?? kb.embeddingModel;
    if (provider !== kb.embeddingProvider || model !== kb.embeddingModel) ({ reembedded } = await setKnowledgeBaseEmbedding(id, provider, model));
  }
  if (body.name !== undefined || body.description !== undefined) {
    db.update(schema.knowledgeBases).set({ ...(body.name !== undefined && { name: body.name }), ...(body.description !== undefined && { description: body.description }) }).where(eq(schema.knowledgeBases.id, id)).run();
  }
  return { kb: getKnowledgeBase(id), reembedded };
});

export const DELETE = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  getKnowledgeBase(id);
  db.delete(schema.knowledgeBases).where(eq(schema.knowledgeBases.id, id)).run();
  return { ok: true };
});
