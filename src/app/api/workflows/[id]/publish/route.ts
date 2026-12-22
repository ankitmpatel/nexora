import { z } from "zod";
import type { NextRequest } from "next/server";
import { currentSession, readJson, route } from "@/lib/api";
import { editorView, publishDraft } from "@/lib/repo";
import { refreshSchedules } from "@/lib/scheduler";

const PublishBody = z.object({
  baseRevision: z.number().int().min(0),
  note: z.string().max(500).optional(),
});

/** Make the draft live as a new version. 409 when it's stale or there is none, 422 when it has errors. */
export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/publish">) => {
  const { id } = await ctx.params;
  const body = PublishBody.parse(await readJson(req));
  const wf = publishDraft(id, { baseRevision: body.baseRevision, note: body.note, by: currentSession(req).user.email });
  // The trigger may have changed (mode, schedule, feed URL).
  refreshSchedules();
  return editorView(wf);
});
