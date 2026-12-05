import { nanoid } from "nanoid";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { RunActor } from "@/db/schema";
import { cancelRun, emit, getSignal, openChannel } from "./bus";
import { AuditLog, digest, sha256, canonicalJson } from "./audit";
import { RunTracer, addTotals, toStepUsage, usageColumns, type UsageTotals } from "./trace";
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
  /** Who started the run. Defaults from the trigger (cron, webhook) when left out. */
  actor?: RunActor;
  /** For sub-workflow runs: the run and step that called this one. */
  parent?: { runId: string; stepId?: string };
}

export type { RunActor };

export interface RunOutcome {
  runId: string;
  status: "succeeded" | "failed" | "cancelled";
  output?: unknown;
  error?: string;
  /** Tokens and cost, sub-workflow runs included. */
  usage: UsageTotals;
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
  const trigger = opts.trigger ?? "manual";
  const actor: RunActor | undefined =
    opts.actor ?? (trigger === "cron" ? { type: "cron" } : trigger === "webhook" ? { type: "webhook" } : opts.parent ? { type: "workflow", id: opts.parent.runId } : undefined);
  const traced = wf.traceEnabled;
  const audited = wf.auditEnabled;
  ensureSession(agent.id, sessionId);
  db.insert(schema.runs)
    .values({
      id: runId,
      workflowId: wf.id,
      status: "running",
      trigger,
      sessionId,
      input,
      parentRunId: opts.parent?.runId ?? null,
      parentStepId: opts.parent?.stepId ?? null,
      traced,
      audited,
      // IP and user agent only go in the audit trail.
      actor: actor && !audited ? { ...actor, ip: undefined, userAgent: undefined } : (actor ?? null),
      workflowVersion: wf.version,
      graphSnapshot: audited ? wf.graph : null,
    })
    .run();

  const channel = openChannel(runId);
  const signal = channel.controller.signal;
  opts.parentSignal?.addEventListener("abort", () => cancelRun(runId), { once: true });

  const audit = audited ? new AuditLog(runId) : undefined;
  const tracer = new RunTracer(runId, { persistSpans: traced, audit });
  audit?.append("run.started", {
    workflowId: wf.id,
    workflowName: wf.name,
    workflowVersion: wf.version,
    graphSha256: sha256(canonicalJson(wf.graph)),
    agentId: agent.id,
    defaults: { provider: agent.defaultProvider, model: agent.defaultModel },
    trigger,
    actor: actor ?? null,
    sessionId,
    parentRunId: opts.parent?.runId ?? null,
    input: digest(input),
  });

  const runCtx: RunContext = {
    runId,
    workflowId: wf.id,
    agentId: agent.id,
    sessionId,
    defaults: { provider: agent.defaultProvider, model: agent.defaultModel, systemPrompt: agent.systemPrompt },
    depth,
    signal,
    emit: (e) => emit(runId, e),
    tracer,
    audit,
    callWorkflow: async (workflowId, childInput, from) => {
      if (depth + 1 > MAX_DEPTH) throw new Error(`Workflow nesting limit (${MAX_DEPTH}) reached`);
      const child = startRun({
        workflowId,
        input: childInput,
        trigger: "workflow",
        sessionId,
        depth: depth + 1,
        parentSignal: signal,
        parent: { runId, stepId: from?.stepId },
        actor: { type: "workflow", id: runId, label: wf.name },
      });
      const childName = db.select({ name: schema.workflows.name }).from(schema.workflows).where(eq(schema.workflows.id, workflowId)).get()?.name ?? workflowId;
      const finished = from?.stepId ? tracer.startChildRun(from.stepId, { runId: child.runId, workflowId, name: childName, toolCallId: from.toolCallId, input: childInput }) : undefined;
      audit?.append("subrun.started", { childRunId: child.runId, workflowId, workflowName: childName, input: digest(childInput) }, { stepId: from?.stepId });
      const outcome = await child.done;
      if (finished) finished(outcome);
      else addTotals(tracer.run, outcome.usage);
      audit?.append("subrun.finished", { childRunId: child.runId, status: outcome.status, usage: toStepUsage(outcome.usage), ...(outcome.error ? { error: outcome.error } : {}) }, { stepId: from?.stepId });
      if (outcome.status !== "succeeded") throw new Error(`Sub-workflow ${outcome.status}: ${outcome.error ?? ""}`);
      return outcome.output;
    },
  };

  emit(runId, { type: "run_started", runId, at: Date.now() });

  const finish = (outcome: Omit<RunOutcome, "runId" | "usage">): RunOutcome => {
    if (outcome.status !== "succeeded") tracer.closeOpenSpans(outcome.error ?? `Run ${outcome.status}`);
    const usage = tracer.run;
    audit?.append("run.finished", {
      status: outcome.status,
      ...(outcome.error ? { error: outcome.error } : {}),
      output: digest(outcome.output ?? null),
      usage: toStepUsage(usage),
      models: usage.models,
    });
    db.update(schema.runs)
      .set({
        status: outcome.status,
        output: outcome.output ?? null,
        error: outcome.error ?? null,
        finishedAt: Date.now(),
        ...usageColumns(usage),
        ...(audit ? { auditHash: audit.lastHash } : {}),
      })
      .where(eq(schema.runs.id, runId))
      .run();
    emit(runId, { type: "run_finished", status: outcome.status, output: outcome.output, error: outcome.error, at: Date.now(), usage: toStepUsage(usage) });
    return { runId, ...outcome, usage };
  };

  const done = (async (): Promise<RunOutcome> => {
    try {
      const compiled = compileWorkflow(wf.graph);
      const known = new Set(wf.graph.nodes.map((n) => n.id));
      let rootRunId: string | undefined;
      let finalState: WorkflowStateType | undefined;

      const stream = compiled.streamEvents(
        { input },
        { version: "v2", recursionLimit: wf.recursionLimit, signal, configurable: { wfRun: runCtx }, callbacks: [tracer] },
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
