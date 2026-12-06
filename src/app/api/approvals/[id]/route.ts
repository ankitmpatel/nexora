import type { NextRequest } from "next/server";
import { HttpError, currentSession, route } from "@/lib/api";
import { ApprovalError, decideApproval } from "@/engine/approvals";

/**
 * Body: { decision: "approve" | "reject", comment? } for an approval, or { answer, comment? } for an
 * agent's question. Any signed-in user can decide.
 */
export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/approvals/[id]">) => {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { decision?: string; answer?: unknown; comment?: string };
  if (body.decision !== undefined && body.decision !== "approve" && body.decision !== "reject") throw new HttpError(400, 'decision must be "approve" or "reject"');
  const { user } = currentSession(req);
  try {
    const r = await decideApproval(id, {
      approved: body.decision === undefined ? undefined : body.decision === "approve",
      answer: typeof body.answer === "string" ? body.answer : undefined,
      by: user.name || user.email,
      comment: body.comment,
    });
    return { runId: r.runId, resumed: r.resumed };
  } catch (e) {
    if (e instanceof ApprovalError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
