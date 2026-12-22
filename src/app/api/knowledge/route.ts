import { z } from "zod";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { readJson, route } from "@/lib/api";
import { listKnowledgeBases } from "@/lib/rag/kb";
import { getSetting } from "@/lib/settings";
import { EMBEDDING_PROVIDER_IDS } from "@/lib/llm/models";
import { ChunkingSchema } from "@/lib/rag/chunkingConfig";

export const GET = route(async () => listKnowledgeBases());

const Create = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(1000).default(""),
  embeddingProvider: z.enum(EMBEDDING_PROVIDER_IDS).optional(),
  embeddingModel: z.string().min(1).optional(),
  /** Default chunking for documents added without their own. */
  chunking: ChunkingSchema.optional(),
});

export const POST = route(async (req: Request) => {
  const body = Create.parse(await readJson(req));
  const id = nanoid();
  db.insert(schema.knowledgeBases)
    .values({
      id,
      name: body.name,
      description: body.description,
      embeddingProvider: body.embeddingProvider ?? getSetting("embedding_provider") ?? "local",
      embeddingModel: body.embeddingModel ?? getSetting("embedding_model") ?? "lexical-v1",
      chunking: body.chunking,
    })
    .run();
  return listKnowledgeBases().find((k) => k.id === id);
});
