import { z } from "zod";
import type { NextRequest } from "next/server";
import { HttpError, readJson, route } from "@/lib/api";
import { getKnowledgeBase, ingestDocument } from "@/lib/rag/kb";
import { ChunkingSchema, MetadataSchema } from "@/lib/rag/chunkingConfig";

const Options = z.object({
  chunking: ChunkingSchema.optional(),
  metadata: MetadataSchema.optional(),
  note: z.string().max(500).optional(),
});
const Body = Options.extend({ name: z.string().min(1).max(200), content: z.string().min(1).max(2_000_000) });

/** Form fields arrive as strings; chunking and metadata are JSON. */
function jsonField(form: FormData, key: string) {
  const v = form.get(key);
  if (typeof v !== "string" || !v.trim()) return undefined;
  try {
    return JSON.parse(v);
  } catch {
    throw new HttpError(400, `"${key}" must be JSON`);
  }
}

/**
 * Ingest a document: JSON {name, content, chunking?, metadata?, note?}, or a multipart form with
 * `file` (.txt/.md/.json/.csv) and the same options as JSON-valued fields. A document with the same
 * name gets a new version instead.
 */
export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/knowledge/[id]/documents">) => {
  const { id } = await ctx.params;
  getKnowledgeBase(id);
  let body: z.infer<typeof Body>;
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new HttpError(400, "Missing file");
    if (file.size > 5_000_000) throw new HttpError(413, "File too large (max 5 MB)");
    const opts = Options.parse({ chunking: jsonField(form, "chunking"), metadata: jsonField(form, "metadata"), note: form.get("note") ?? undefined });
    const name = typeof form.get("name") === "string" && String(form.get("name")).trim() ? String(form.get("name")).trim() : file.name;
    body = { ...opts, name, content: await file.text() };
  } else {
    body = Body.parse(await readJson(req));
  }
  if (!body.content.trim()) throw new HttpError(400, "Document is empty");
  const { name, content, ...opts } = body;
  return ingestDocument(id, name, content, opts);
});
