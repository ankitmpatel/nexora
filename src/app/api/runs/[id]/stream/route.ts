import type { NextRequest } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { subscribe } from "@/engine/bus";
import { getRun } from "@/lib/repo";
import type { RunEvent, StepUsage } from "@/engine/types";
import { HttpError, assertWorkflowAccess, authenticate, requestApiKey } from "@/lib/api";

interface UsageColumns {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  llmCalls: number | null;
  costUsd: number | null;
  costIncomplete: boolean;
}

/** Usage saved on a step or run, as sent in live events; undefined when nothing was spent. */
function storedUsage(r: UsageColumns): StepUsage | undefined {
  if (!r.inputTokens && !r.outputTokens && !r.llmCalls) return undefined;
  return {
    inputTokens: r.inputTokens ?? 0,
    outputTokens: r.outputTokens ?? 0,
    cacheReadTokens: r.cacheReadTokens ?? 0,
    cacheWriteTokens: r.cacheWriteTokens ?? 0,
    llmCalls: r.llmCalls ?? 0,
    costUsd: r.costUsd,
    costIncomplete: r.costIncomplete,
  };
}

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
        if (e.type === "run_finished" || e.type === "run_waiting") close();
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
            const usage = storedUsage(s);
            if (s.status === "succeeded") send({ type: "node_finished", nodeId: s.nodeId, stepId: s.id, output: s.output, at: s.finishedAt ?? s.startedAt, durationMs: (s.finishedAt ?? s.startedAt) - s.startedAt, ...(usage ? { usage } : {}) });
            if (s.status === "failed") send({ type: "node_failed", nodeId: s.nodeId, stepId: s.id, error: s.error ?? "", at: s.finishedAt ?? s.startedAt, ...(usage ? { usage } : {}) });
            if (s.status === "waiting") send({ type: "node_waiting", nodeId: s.nodeId, stepId: s.id, message: "", at: s.startedAt });
          }
          if (run.status === "waiting") {
            // Paused (it survives restarts: the state is in checkpoints.db).
            const pending = db.select().from(schema.approvals).where(and(eq(schema.approvals.runId, id), eq(schema.approvals.status, "pending"))).all();
            const subruns = db.select({ id: schema.runs.id }).from(schema.runs).where(and(eq(schema.runs.parentRunId, id), inArray(schema.runs.status, ["waiting", "running"]))).all().map((r) => r.id);
            send({
              type: "run_waiting",
              approvals: pending.map((a) => ({ id: a.id, kind: a.kind, nodeId: a.nodeId, message: a.message, expiresAt: a.expiresAt })),
              subruns,
              wakeAt: run.wakeAt,
              at: Date.now(),
              usage: storedUsage(run),
            });
            return;
          }
          const status = run.status === "running" || run.status === "queued" ? "failed" : run.status;
          send({ type: "run_finished", status, output: run.output, error: run.error ?? (run.status === "running" ? "Run was interrupted (server restarted)" : undefined), at: run.finishedAt ?? Date.now(), usage: storedUsage(run) });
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
