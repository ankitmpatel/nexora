import type { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { route } from "@/lib/api";
import { getKnowledgeBase } from "@/lib/rag/kb";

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
  return { kb, documents };
});

export const DELETE = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  getKnowledgeBase(id);
  db.delete(schema.knowledgeBases).where(eq(schema.knowledgeBases.id, id)).run();
  return { ok: true };
});
