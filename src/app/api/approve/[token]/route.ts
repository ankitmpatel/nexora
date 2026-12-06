import type { NextRequest } from "next/server";
import { HttpError, publicRoute } from "@/lib/api";
import { ApprovalError } from "@/engine/approvals";
import { decideByLink } from "@/lib/approvalLinks";

/**
 * Decide through an emailed one-time link, without signing in. The token is the credential.
 * Body: { decision: "approve" | "reject", comment? } or { answer, comment? } for a question.
 */
export const POST = publicRoute(async (req: NextRequest, ctx: RouteContext<"/api/approve/[token]">) => {
  const { token } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { decision?: string; answer?: unknown; comment?: unknown };
  if (body.decision !== undefined && body.decision !== "approve" && body.decision !== "reject") throw new HttpError(400, 'decision must be "approve" or "reject"');
  try {
    const r = await decideByLink(token, {
      approved: body.decision === undefined ? undefined : body.decision === "approve",
      answer: typeof body.answer === "string" ? body.answer : undefined,
      comment: typeof body.comment === "string" ? body.comment : undefined,
    });
    return { resumed: r.resumed };
  } catch (e) {
    if (e instanceof ApprovalError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
