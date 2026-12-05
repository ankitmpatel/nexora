import type { NextRequest } from "next/server";
import { subscribe } from "@/engine/bus";
import { getRun } from "@/lib/repo";
import type { RunEvent } from "@/engine/types";
import { HttpError, assertWorkflowAccess, authenticate, requestApiKey } from "@/lib/api";

/** Server-Sent Events: replays buffered events for the run, then streams live ones. */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/runs/[id]/stream">) {
  const denied = authenticate(req, { apiKey: true });
  if (denied) return denied;
  const { id } = await ctx.params;
  if (requestApiKey(req)) {
    try {
      assertWorkflowAccess(req, getRun(id).run.workflowId);
    } catch (e) {
      if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
      throw e;
    }
  }
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const send = (e: RunEvent) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        if (e.type === "run_finished") close();
      };
      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        controller.close();
      };

      const unsub = subscribe(id, send);
      if (!unsub) {
        // Not in memory (finished long ago / server restarted): synthesize from the DB.
        try {
          const { run, steps } = getRun(id);
          for (const s of steps) {
            send({ type: "node_started", nodeId: s.nodeId, nodeType: s.nodeType, stepId: s.id, input: null, at: s.startedAt });
            for (const message of ((s.input as { warnings?: string[] } | null)?.warnings ?? [])) send({ type: "node_warning", nodeId: s.nodeId, message, at: s.startedAt });
            if (s.status === "succeeded") send({ type: "node_finished", nodeId: s.nodeId, stepId: s.id, output: s.output, at: s.finishedAt ?? s.startedAt, durationMs: (s.finishedAt ?? s.startedAt) - s.startedAt });
            if (s.status === "failed") send({ type: "node_failed", nodeId: s.nodeId, stepId: s.id, error: s.error ?? "", at: s.finishedAt ?? s.startedAt });
          }
          const status = run.status === "running" || run.status === "queued" ? "failed" : run.status;
          send({ type: "run_finished", status, output: run.output, error: run.error ?? (run.status === "running" ? "Run was interrupted (server restarted)" : undefined), at: run.finishedAt ?? Date.now() });
        } catch {
          send({ type: "run_finished", status: "failed", error: "Run not found", at: Date.now() });
        }
        return;
      }
      if (closed) {
        unsub(); // replay already included run_finished
        return;
      }
      const ping = setInterval(() => !closed && controller.enqueue(encoder.encode(`: ping\n\n`)), 15000);
      cleanup = () => {
        clearInterval(ping);
        unsub();
      };
      req.signal.addEventListener("abort", close);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" },
  });
}
