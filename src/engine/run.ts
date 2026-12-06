import { nanoid } from "nanoid";
import { and, eq, inArray } from "drizzle-orm";
import { Command } from "@langchain/langgraph";
import { db, schema } from "@/db/client";
import type { RunActor } from "@/db/schema";
import { getCheckpointer } from "@/lib/llm/checkpointer";
import { cancelRun, emit, getSignal, openChannel } from "./bus";
import { AuditLog, digest, sha256, canonicalJson } from "./audit";
import { RunTracer, addTotals, emptyTotals, toStepUsage, usageColumns, type UsageTotals } from "./trace";
import { compileWorkflow, hasApproval, NODE_TAG_PREFIX, type StreamEventLike } from "./compile";
import type { RunContext } from "./context";
import type { WorkflowStateType } from "./state";
import type { ApprovalDecision, PendingApproval, WorkflowGraph } from "./types";
import type { ApprovalRequest } from "./nodes/flow";

export type RunTrigger = "manual" | "webhook" | "cron" | "workflow" | "api" | "poll" | "email";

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
  /** waiting: paused at an Approval step; it continues when every pending approval is decided. */
  status: "succeeded" | "failed" | "cancelled" | "waiting";
  output?: unknown;
  error?: string;
  /** Tokens and cost, sub-workflow runs included. */
  usage: UsageTotals;
}

const MAX_DEPTH = 5;

type WorkflowRow = typeof schema.workflows.$inferSelect;
type AgentRow = typeof schema.agents.$inferSelect;

/** Everything one execution (a start or a resume) of a run needs. */
interface Execution {
  runId: string;
  wf: WorkflowRow;
  agent: AgentRow;
  /** The graph that runs: the workflow's, or the snapshot a paused run was started with. */
  graph: WorkflowGraph;
  sessionId: string;
  depth: number;
  signal: AbortSignal;
  tracer: RunTracer;
  audit?: AuditLog;
}

const threadId = (runId: string) => `run:${runId}`;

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

function makeRunContext(x: Execution, resumeSteps?: RunContext["resumeSteps"]): RunContext {
  const { runId, wf, agent, depth, sessionId, signal, tracer, audit } = x;
  return {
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
    resumeSteps,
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
}

/** Close a run: write its outcome, seal the audit chain, tell listeners. */
function finish(x: Execution, outcome: { status: "succeeded" | "failed" | "cancelled"; output?: unknown; error?: string }): RunOutcome {
  const { runId, tracer, audit } = x;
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
  if (hasApproval(x.graph)) void getCheckpointer().deleteThread(threadId(runId)).catch(() => {});
  return { runId, ...outcome, usage };
}

/** Pause a run at its Approval steps: record what's pending, notify, and stop until someone decides. */
async function pause(x: Execution, pending: { id: string; value: ApprovalRequest }[]): Promise<RunOutcome> {
  const { runId, wf, tracer, audit } = x;
  const now = Date.now();
  const rows: PendingApproval[] = [];
  for (const p of pending) {
    const existing = db
      .select()
      .from(schema.approvals)
      .where(and(eq(schema.approvals.runId, runId), eq(schema.approvals.interruptId, p.id), eq(schema.approvals.status, "pending")))
      .get();
    if (existing) {
      rows.push({ id: existing.id, nodeId: existing.nodeId, message: existing.message, expiresAt: existing.expiresAt });
      continue;
    }
    const id = nanoid();
    const expiresAt = p.value.timeoutHours > 0 ? now + p.value.timeoutHours * 3_600_000 : null;
    db.insert(schema.approvals)
      .values({ id, runId, workflowId: wf.id, stepId: p.value.stepId, nodeId: p.value.nodeId, interruptId: p.id, message: p.value.message, expiresAt })
      .run();
    rows.push({ id, nodeId: p.value.nodeId, message: p.value.message, expiresAt });
    if (p.value.notifyEmail) void notifyApprovers(p.value.notifyEmail, wf.name, runId, p.value.message);
  }
  const usage = tracer.run;
  audit?.append("run.waiting", { approvals: rows.map((r) => ({ id: r.id, nodeId: r.nodeId })), usage: toStepUsage(usage) });
  db.update(schema.runs)
    .set({
      status: "waiting",
      ...usageColumns(usage),
      ...(audit ? { auditHash: audit.lastHash } : {}),
      // Resuming must use the graph the run started with, even if the workflow is edited meanwhile.
      graphSnapshot: x.graph,
    })
    .where(eq(schema.runs.id, runId))
    .run();
  emit(runId, { type: "run_waiting", approvals: rows, at: Date.now(), usage: toStepUsage(usage) });
  return { runId, status: "waiting", usage };
}

async function notifyApprovers(to: string, workflowName: string, runId: string, message: string) {
  try {
    const { parseRecipients, sendWorkflowEmail } = await import("@/lib/email");
    const { appBaseUrl } = await import("@/lib/auth/config");
    const link = `${appBaseUrl()}/runs/${runId}`;
    await sendWorkflowEmail({
      to: parseRecipients(to),
      subject: `Approval needed: ${workflowName}`,
      body: `"${workflowName}" is waiting for your approval.\n\n${message}\n\nApprove or reject it here: ${link}`,
    });
  } catch (e) {
    console.warn(`[run ${runId}] could not email approvers:`, (e as Error).message);
  }
}

/** Run (or resume) the compiled graph and settle the outcome. Never rejects. */
async function execute(x: Execution, runCtx: RunContext, input: unknown): Promise<RunOutcome> {
  const { runId, wf, graph, signal, tracer } = x;
  try {
    const checkpointed = hasApproval(graph);
    if (checkpointed && x.depth > 0) {
      throw new Error("Approval steps only work in a workflow that isn't run by another workflow.");
    }
    const compiled = compileWorkflow(graph, checkpointed ? { checkpointer: getCheckpointer() } : {});
    const known = new Set(graph.nodes.map((n) => n.id));
    const lgConfig = checkpointed ? { configurable: { thread_id: threadId(runId) } } : {};
    let rootRunId: string | undefined;
    let finalState: WorkflowStateType | undefined;

    const stream = compiled.streamEvents(input, {
      version: "v2",
      recursionLimit: wf.recursionLimit,
      signal,
      ...lgConfig,
      configurable: { ...(lgConfig.configurable ?? {}), wfRun: runCtx },
      callbacks: [tracer],
    });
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

    if (checkpointed) {
      const snap = await compiled.getState(lgConfig);
      const pending = snap.tasks.flatMap((t) => (t.interrupts ?? []).filter((i) => i.id).map((i) => ({ id: i.id!, value: i.value as ApprovalRequest })));
      if (pending.length) return await pause(x, pending);
      finalState = snap.values as WorkflowStateType;
    }
    return finish(x, { status: "succeeded", output: computeRunOutput(finalState) });
  } catch (err) {
    const aborted = getSignal(runId)?.aborted;
    const message = err instanceof Error ? err.message : String(err);
    if (!aborted) console.error(`[run ${runId}] failed:`, message);
    return finish(x, { status: aborted ? "cancelled" : "failed", error: aborted ? "Run cancelled" : message });
  }
}

function loadWorkflow(workflowId: string) {
  const wf = db.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId)).get();
  if (!wf) throw new Error(`Workflow not found: ${workflowId}`);
  const agent = db.select().from(schema.agents).where(eq(schema.agents.id, wf.agentId)).get();
  if (!agent) throw new Error(`Agent not found for workflow ${wf.id}`);
  return { wf, agent };
}

/** Start a workflow run in the background. `done` resolves when it finishes or pauses (never rejects). */
export function startRun(opts: StartRunOptions): { runId: string; done: Promise<RunOutcome> } {
  const { wf, agent } = loadWorkflow(opts.workflowId);
  const depth = opts.depth ?? 0;
  const sessionId = (opts.sessionId || "default").slice(0, 100);
  const input = opts.input ?? {};
  const runId = nanoid();
  const trigger = opts.trigger ?? "manual";
  const actor: RunActor | undefined =
    opts.actor ?? (trigger === "cron" || trigger === "poll" || trigger === "email" ? { type: "cron" } : trigger === "webhook" ? { type: "webhook" } : opts.parent ? { type: "workflow", id: opts.parent.runId } : undefined);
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

  const x: Execution = { runId, wf, agent, graph: wf.graph, sessionId, depth, signal, tracer, audit };
  emit(runId, { type: "run_started", runId, at: Date.now() });
  return { runId, done: execute(x, makeRunContext(x), { input }) };
}

/** Convenience: run and wait. */
export async function runWorkflow(opts: StartRunOptions): Promise<RunOutcome> {
  return startRun(opts).done;
}

/** The decision an Approval step gets back, from its approvals row. */
function decisionOf(row: typeof schema.approvals.$inferSelect): ApprovalDecision {
  return {
    approved: row.status === "approved",
    by: row.decidedBy ?? "",
    ...(row.comment ? { comment: row.comment } : {}),
    ...(row.status === "expired" ? { expired: true } : {}),
  };
}

/**
 * Resume a paused run once every approval it is waiting on has been decided.
 * Returns null when it isn't waiting, or still has undecided approvals.
 */
export async function resumeRun(runId: string): Promise<{ runId: string; done: Promise<RunOutcome> } | null> {
  const run = db.select().from(schema.runs).where(eq(schema.runs.id, runId)).get();
  if (!run || run.status !== "waiting") return null;
  const { wf, agent } = loadWorkflow(run.workflowId);
  const graph = run.graphSnapshot ?? wf.graph;

  // The interrupts LangGraph is waiting on, and the approval rows that answer them.
  const compiled = compileWorkflow(graph, { checkpointer: getCheckpointer() });
  const snap = await compiled.getState({ configurable: { thread_id: threadId(runId) } });
  const interruptIds = snap.tasks.flatMap((t) => (t.interrupts ?? []).map((i) => i.id).filter((id): id is string => !!id));
  if (!interruptIds.length) return null;
  const rows = db
    .select()
    .from(schema.approvals)
    .where(and(eq(schema.approvals.runId, runId), inArray(schema.approvals.interruptId, interruptIds)))
    .all();
  const answers = new Map(rows.filter((r) => r.status !== "pending").map((r) => [r.interruptId, r]));
  if (interruptIds.some((id) => !answers.has(id))) return null;

  // Only one caller gets to resume (two approvers may decide at the same moment).
  const claimed = db.update(schema.runs).set({ status: "running", auditHash: null }).where(and(eq(schema.runs.id, runId), eq(schema.runs.status, "waiting"))).run();
  if (claimed.changes !== 1) return null;

  const signal = openChannel(runId).controller.signal;
  const audit = run.audited ? AuditLog.resume(runId) : undefined;
  const tracer = new RunTracer(runId, { persistSpans: run.traced, audit });
  // Totals so far, so the finished run counts the time before the pause too.
  const before = emptyTotals();
  Object.assign(before, {
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    cacheReadTokens: run.cacheReadTokens,
    cacheWriteTokens: run.cacheWriteTokens,
    llmCalls: run.llmCalls,
    costUsd: run.costUsd ?? 0,
    costIncomplete: run.costIncomplete,
  });
  for (const s of db.select({ models: schema.runSteps.models }).from(schema.runSteps).where(eq(schema.runSteps.runId, runId)).all()) {
    for (const m of s.models ?? []) if (!before.models.includes(m)) before.models.push(m);
  }
  addTotals(tracer.run, before);

  const decided = [...answers.values()];
  audit?.append("run.resumed", { approvals: decided.map((r) => ({ id: r.id, nodeId: r.nodeId, status: r.status, by: r.decidedBy, comment: r.comment ?? null })) });

  const steps = db.select({ id: schema.runSteps.id, startedAt: schema.runSteps.startedAt }).from(schema.runSteps).where(inArray(schema.runSteps.id, decided.map((r) => r.stepId))).all();
  const resumeSteps = new Map(decided.map((r) => [r.nodeId, { stepId: r.stepId, startedAt: steps.find((s) => s.id === r.stepId)?.startedAt ?? Date.now() }]));

  const x: Execution = { runId, wf, agent, graph, sessionId: run.sessionId ?? "default", depth: 0, signal, tracer, audit };
  emit(runId, { type: "run_started", runId, at: Date.now() });
  const resume = Object.fromEntries(decided.map((r) => [r.interruptId, decisionOf(r)]));
  return { runId, done: execute(x, makeRunContext(x, resumeSteps), new Command({ resume })) };
}

/** Cancel a paused run: its pending approvals are withdrawn and the run is closed. */
export function cancelWaitingRun(runId: string): boolean {
  const run = db.select().from(schema.runs).where(eq(schema.runs.id, runId)).get();
  if (!run || run.status !== "waiting") return false;
  const claimed = db.update(schema.runs).set({ status: "cancelled", error: "Run cancelled", finishedAt: Date.now() }).where(and(eq(schema.runs.id, runId), eq(schema.runs.status, "waiting"))).run();
  if (claimed.changes !== 1) return false;
  db.update(schema.approvals).set({ status: "cancelled", decidedAt: Date.now() }).where(and(eq(schema.approvals.runId, runId), eq(schema.approvals.status, "pending"))).run();
  db.update(schema.runSteps).set({ status: "failed", error: "Run cancelled", finishedAt: Date.now() }).where(and(eq(schema.runSteps.runId, runId), eq(schema.runSteps.status, "waiting"))).run();
  if (run.audited) {
    const audit = AuditLog.resume(runId);
    audit.append("run.finished", { status: "cancelled", error: "Run cancelled", output: digest(null) });
    db.update(schema.runs).set({ auditHash: audit.lastHash }).where(eq(schema.runs.id, runId)).run();
  }
  void getCheckpointer().deleteThread(threadId(runId)).catch(() => {});
  return true;
}
