import { z } from "zod";
import type { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { readJson, route } from "@/lib/api";
import { getDocument, updateDocument } from "@/lib/rag/kb";
import { ChunkingSchema, MetadataSchema } from "@/lib/rag/chunkingConfig";

type Ctx = RouteContext<"/api/knowledge/[id]/documents/[docId]">;

/** The document, its metadata and chunking, and its current chunks. */
export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id, docId } = await ctx.params;
  return getDocument(id, docId);
});

const Patch = z.object({
  name: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(2_000_000).optional(),
  chunking: ChunkingSchema.optional(),
  metadata: MetadataSchema.optional(),
  note: z.string().max(500).optional(),
});

/** Save a new version: new content, re-chunk with another strategy, rename, or replace metadata. */
export const PATCH = route(async (req: NextRequest, ctx: Ctx) => {
  const { id, docId } = await ctx.params;
  return updateDocument(id, docId, Patch.parse(await readJson(req)));
});

export const DELETE = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id, docId } = await ctx.params;
  db.delete(schema.kbDocuments).where(and(eq(schema.kbDocuments.id, docId), eq(schema.kbDocuments.kbId, id))).run();
  return { ok: true };
});
