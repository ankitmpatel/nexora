import type { NextRequest } from "next/server";
import { HttpError, route } from "@/lib/api";
import { getDocumentVersion, restoreDocumentVersion } from "@/lib/rag/kb";

type Ctx = RouteContext<"/api/knowledge/[id]/documents/[docId]/versions/[version]">;

async function params(ctx: Ctx) {
  const { id, docId, version } = await ctx.params;
  const n = Number(version);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "Version must be a positive whole number");
  return { id, docId, version: n };
}

/** One version, with its content. */
export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id, docId, version } = await params(ctx);
  return getDocumentVersion(id, docId, version);
});

/** Restore this version: it becomes current again as a new version, re-chunked and re-embedded. */
export const POST = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id, docId, version } = await params(ctx);
  return restoreDocumentVersion(id, docId, version);
});
