import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { listDocumentVersions } from "@/lib/rag/kb";

/** Every version of a document, newest first, without content. */
export const GET = route(async (_req: NextRequest, ctx: RouteContext<"/api/knowledge/[id]/documents/[docId]/versions">) => {
  const { id, docId } = await ctx.params;
  return listDocumentVersions(id, docId);
});
