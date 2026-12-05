import type { NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { HttpError, clientIp, publicRoute } from "@/lib/api";
import { getWorkflow } from "@/lib/repo";
import { startRun } from "@/engine/run";

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Webhook trigger. POST JSON (or text) → run input.
 *   ?wait=true     respond with the run result instead of just the run id
 *   ?session=abc   memory session id
 * Header x-webhook-secret must match the trigger's secret when one is configured.
 */
export const POST = publicRoute(async (req: NextRequest, ctx: RouteContext<"/api/hooks/[workflowId]">) => {
  const { workflowId } = await ctx.params;
  const wf = getWorkflow(workflowId);
  const trigger = wf.graph.nodes.find((n) => n.type === "trigger");
  const cfg = trigger?.data?.config ?? {};
  if (cfg.mode !== "webhook") throw new HttpError(404, "This workflow does not have a webhook trigger");
  if (!wf.enabled) throw new HttpError(409, "Workflow is disabled");
  const secret = typeof cfg.webhookSecret === "string" ? cfg.webhookSecret : "";
  if (secret && !safeEqual(req.headers.get("x-webhook-secret") ?? "", secret)) throw new HttpError(401, "Invalid webhook secret");

  const raw = await req.text();
  let input: unknown = {};
  if (raw.trim()) {
    try {
      input = JSON.parse(raw);
    } catch {
      input = { text: raw };
    }
  }
  const url = new URL(req.url);
  const query = Object.fromEntries([...url.searchParams].filter(([k]) => !["wait", "session"].includes(k)));
  if (Object.keys(query).length && input && typeof input === "object" && !Array.isArray(input)) input = { ...query, ...input };

  const actor = { type: "webhook" as const, label: secret ? "webhook (secret verified)" : "webhook (no secret)", ip: clientIp(req), userAgent: req.headers.get("user-agent")?.slice(0, 300) || undefined };
  const { runId, done } = startRun({ workflowId, input, trigger: "webhook", sessionId: url.searchParams.get("session") ?? undefined, actor });
  if (url.searchParams.get("wait") === "true") {
    const outcome = await done;
    return Response.json(outcome, { status: outcome.status === "succeeded" ? 200 : 500 });
  }
  return Response.json({ runId }, { status: 202 });
}, { sameOrigin: false });
