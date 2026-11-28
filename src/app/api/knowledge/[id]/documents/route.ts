import { z } from "zod";
import type { NextRequest } from "next/server";
import { HttpError, readJson, route } from "@/lib/api";
import { getKnowledgeBase, ingestDocument } from "@/lib/rag/kb";

const Body = z.object({ name: z.string().min(1).max(200), content: z.string().min(1).max(2_000_000) });

/** Ingest a document: JSON {name, content} or multipart form with `file` (.txt/.md/.json/.csv). */
export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/knowledge/[id]/documents">) => {
  const { id } = await ctx.params;
  getKnowledgeBase(id);
  let name: string;
  let content: string;
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new HttpError(400, "Missing file");
    if (file.size > 5_000_000) throw new HttpError(413, "File too large (max 5 MB)");
    name = file.name;
    content = await file.text();
  } else {
    ({ name, content } = Body.parse(await readJson(req)));
  }
  if (!content.trim()) throw new HttpError(400, "Document is empty");
  return ingestDocument(id, name, content);
});
