import { nanoid } from "nanoid";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { cancelRun, emit, getSignal, openChannel } from "./bus";
import { compileWorkflow, NODE_TAG_PREFIX, type StreamEventLike } from "./compile";
import type { RunContext } from "./context";
import type { WorkflowStateType } from "./state";

export type RunTrigger = "manual" | "webhook" | "cron" | "workflow" | "api";

export interface StartRunOptions {
  workflowId: string;
  input?: unknown;
  trigger?: RunTrigger;
  sessionId?: string;
  depth?: number;
  parentSignal?: AbortSignal;
}

export interface RunOutcome {
  runId: string;
  status: "succeeded" | "failed" | "cancelled";
  output?: unknown;
  error?: string;
}

const MAX_DEPTH = 5;

function chunkText(chunk: unknown): string {
  const content = (chunk as { content?: unknown })?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (typeof b === "string" ? b : b?.type === "text" || b?.type === "text_delta" ? String(b.text ?? "") : ""))
      .join("");
  }
  return "";
}

function nodeFromTags(tags: string[] | undefined, known: Set<string>): string | undefined {
  // Innermost tag wins; only attribute to nodes of this workflow (nested runs share callbacks).
  for (const t of [...(tags ?? [])].reverse()) {
    if (t.startsWith(NODE_TAG_PREFIX)) {
      const id = t.slice(NODE_TAG_PREFIX.length);
      if (known.has(id)) return id;
    }
  }
  return undefined;
}

export function computeRunOutput(state: WorkflowStateType | undefined): unknown {
  if (!state) return null;
  const keys = Object.keys(state.results ?? {});
  if (keys.length === 1) return state.results[keys[0]];
  if (keys.length > 1) return state.results;
  // No Output node: return the most recent node output.
  let last: string | undefined;
  for (const [id, s] of Object.entries(state.outputSeq ?? {})) if (!last || s > state.outputSeq[last]) last = id;
  return last ? state.outputs[last] : null;
}

function ensureSession(agentId: string, sessionKey: string) {
  const id = `${agentId}/${sessionKey}`;
  db.insert(schema.sessions)
    .values({ id, agentId, title: sessionKey })
    .onConflictDoUpdate({ target: schema.sessions.id, set: { lastUsedAt: Date.now() } })
    .run();
}

/** Start a workflow run in the background. `done` resolves when it finishes (never rejects). */
export function startRun(opts: StartRunOptions): { runId: string; done: Promise<RunOutcome> } {
  const wf = db.select().from(schema.workflows).where(eq(schema.workflows.id, opts.workflowId)).get();
  if (!wf) throw new Error(`Workflow not found: ${opts.workflowId}`);
  const agent = db.select().from(schema.agents).where(eq(schema.agents.id, wf.agentId)).get();
  if (!agent) throw new Error(`Agent not found for workflow ${wf.id}`);

  const depth = opts.depth ?? 0;
  const sessionId = (opts.sessionId || "default").slice(0, 100);
  const input = opts.input ?? {};
  const runId = nanoid();
  ensureSession(agent.id, sessionId);
  db.insert(schema.runs)
    .values({ id: runId, workflowId: wf.id, status: "running", trigger: opts.trigger ?? "manual", sessionId, input })
    .run();

  const channel = openChannel(runId);
  const signal = channel.controller.signal;
  opts.parentSignal?.addEventListener("abort", () => cancelRun(runId), { once: true });

  const runCtx: RunContext = {
    runId,
    workflowId: wf.id,
    agentId: agent.id,
    sessionId,
    defaults: { provider: agent.defaultProvider, model: agent.defaultModel, systemPrompt: agent.systemPrompt },
    depth,
    signal,
    emit: (e) => emit(runId, e),
    callWorkflow: async (workflowId, childInput) => {
      if (depth + 1 > MAX_DEPTH) throw new Error(`Workflow nesting limit (${MAX_DEPTH}) reached`);
      const child = startRun({ workflowId, input: childInput, trigger: "workflow", sessionId, depth: depth + 1, parentSignal: signal });
      const outcome = await child.done;
      if (outcome.status !== "succeeded") throw new Error(`Sub-workflow ${outcome.status}: ${outcome.error ?? ""}`);
      return outcome.output;
    },
  };

  emit(runId, { type: "run_started", runId, at: Date.now() });

  const finish = (outcome: Omit<RunOutcome, "runId">): RunOutcome => {
    db.update(schema.runs)
      .set({ status: outcome.status, output: outcome.output ?? null, error: outcome.error ?? null, finishedAt: Date.now() })
      .where(eq(schema.runs.id, runId))
      .run();
    emit(runId, { type: "run_finished", status: outcome.status, output: outcome.output, error: outcome.error, at: Date.now() });
    return { runId, ...outcome };
  };

  const done = (async (): Promise<RunOutcome> => {
    try {
      const compiled = compileWorkflow(wf.graph);
      const known = new Set(wf.graph.nodes.map((n) => n.id));
      let rootRunId: string | undefined;
      let finalState: WorkflowStateType | undefined;

      const stream = compiled.streamEvents(
        { input },
        { version: "v2", recursionLimit: wf.recursionLimit, signal, configurable: { wfRun: runCtx } },
      );
      for await (const ev of stream as AsyncIterable<StreamEventLike>) {
        if (!rootRunId && ev.event === "on_chain_start") rootRunId = ev.run_id;
        if (ev.event === "on_chain_end" && ev.run_id === rootRunId) {
          finalState = ev.data.output as WorkflowStateType;
        } else if (ev.event === "on_chat_model_stream") {
          const nodeId = nodeFromTags(ev.tags, known);
          const text = chunkText(ev.data.chunk);
          if (nodeId && text) emit(runId, { type: "token", nodeId, text });
        } else if (ev.event === "on_tool_start" || ev.event === "on_tool_end") {
          const nodeId = nodeFromTags(ev.tags, known);
          if (!nodeId) continue;
          if (ev.event === "on_tool_start") {
            emit(runId, { type: "tool_started", nodeId, tool: ev.name, input: ev.data.input, at: Date.now() });
          } else {
            const out = ev.data.output as { content?: unknown } | string | undefined;
            const content = typeof out === "string" ? out : out?.content ?? out;
            emit(runId, { type: "tool_finished", nodeId, tool: ev.name, output: typeof content === "string" ? content.slice(0, 4000) : content, at: Date.now() });
          }
        }
      }
      return finish({ status: "succeeded", output: computeRunOutput(finalState) });
    } catch (err) {
      const aborted = getSignal(runId)?.aborted;
      const message = err instanceof Error ? err.message : String(err);
      if (!aborted) console.error(`[run ${runId}] failed:`, message);
      return finish({ status: aborted ? "cancelled" : "failed", error: aborted ? "Run cancelled" : message });
    }
  })();

  return { runId, done };
}

/** Convenience: run and wait. */
export async function runWorkflow(opts: StartRunOptions): Promise<RunOutcome> {
  return startRun(opts).done;
}
