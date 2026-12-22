import { z } from "zod";
import type { NextRequest } from "next/server";
import { HttpError, currentSession, readJson, route } from "@/lib/api";
import { editorView, restoreVersion } from "@/lib/repo";

const RestoreBody = z.object({ baseRevision: z.number().int().min(0) });

/** Copy a version into the draft. Nothing goes live until it's published. */
export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/versions/[version]/restore">) => {
  const { id, version } = await ctx.params;
  const v = Number(version);
  if (!Number.isInteger(v)) throw new HttpError(400, "Invalid version");
  const { baseRevision } = RestoreBody.parse(await readJson(req));
  return editorView(restoreVersion(id, v, baseRevision, currentSession(req).user.email));
});
