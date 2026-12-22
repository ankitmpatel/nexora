import type { NextRequest } from "next/server";
import { HttpError, currentSession, route } from "@/lib/api";
import { discardDraft, editorView } from "@/lib/repo";

/** Drop the unpublished changes: DELETE …/draft?baseRevision=N. Returns the published graph for the editor. */
export const DELETE = route(async (req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/draft">) => {
  const { id } = await ctx.params;
  const base = Number(req.nextUrl.searchParams.get("baseRevision"));
  if (!Number.isInteger(base) || base < 0) throw new HttpError(400, "baseRevision is required");
  return editorView(discardDraft(id, base, currentSession(req).user.email));
});
