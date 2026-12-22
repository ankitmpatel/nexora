import type { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { getKnowledgeBase, setKnowledgeBaseEmbedding } from "@/lib/rag/kb";
import { EMBEDDING_PROVIDER_IDS } from "@/lib/llm/models";
import { ChunkingSchema, readChunking } from "@/lib/rag/chunkingConfig";

type Ctx = RouteContext<"/api/knowledge/[id]">;

export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const kb = getKnowledgeBase(id);
  const documents = db
    .select({
      id: schema.kbDocuments.id,
      name: schema.kbDocuments.name,
      chunkCount: schema.kbDocuments.chunkCount,
      version: schema.kbDocuments.version,
      chunking: schema.kbDocuments.chunking,
      metadata: schema.kbDocuments.metadata,
      createdAt: schema.kbDocuments.createdAt,
      updatedAt: schema.kbDocuments.updatedAt,
    })
    .from(schema.kbDocuments)
    .where(eq(schema.kbDocuments.kbId, id))
    .orderBy(desc(schema.kbDocuments.updatedAt))
    .all()
    .map((d) => ({ ...d, chunking: readChunking(d.chunking), metadata: d.metadata ?? {} }));
  return { kb: { ...kb, chunking: readChunking(kb.chunking), chunkCount: documents.reduce((n, d) => n + d.chunkCount, 0) }, documents };
});

const Patch = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  embeddingProvider: z.enum(EMBEDDING_PROVIDER_IDS).optional(),
  embeddingModel: z.string().min(1).max(200).optional(),
  chunking: ChunkingSchema.optional(),
});

/** Rename, set the default chunking for new documents, or switch embedding provider/model (re-embeds all chunks). */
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
  if (body.name !== undefined || body.description !== undefined || body.chunking !== undefined) {
    db.update(schema.knowledgeBases)
      .set({
        ...(body.name !== undefined && { name: body.name }),
        ...(body.description !== undefined && { description: body.description }),
        ...(body.chunking !== undefined && { chunking: body.chunking }),
      })
      .where(eq(schema.knowledgeBases.id, id))
      .run();
  }
  const updated = getKnowledgeBase(id);
  return { kb: { ...updated, chunking: readChunking(updated.chunking) }, reembedded };
});

export const DELETE = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  getKnowledgeBase(id);
  db.delete(schema.knowledgeBases).where(eq(schema.knowledgeBases.id, id)).run();
  return { ok: true };
});
