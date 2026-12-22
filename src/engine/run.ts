import { nanoid } from "nanoid";
import { and, desc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { Command } from "@langchain/langgraph";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { db, schema } from "@/db/client";
import type { RunActor } from "@/db/schema";
import { getCheckpointer } from "@/lib/llm/checkpointer";
import { cancelRun, emit, getSignal, openChannel } from "./bus";
import { AuditLog, digest, sha256, canonicalJson } from "./audit";
import { RunTracer, addTotals, emptyTotals, toStepUsage, usageColumns, type UsageTotals } from "./trace";
import { compileWorkflow, NODE_TAG_PREFIX, type StreamEventLike } from "./compile";
import { diffGraphs } from "./diff";
import { validateGraph } from "./validate";
import type { RunContext } from "./context";
import type { WorkflowStateType } from "./state";
import type { ApprovalDecision, PendingApproval, WorkflowGraph } from "./types";
import { ChildWaitingError, type ChildOutcome, type WaitRequest } from "./waits";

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
  /**
   * Whether the run may pause (Approval, a question, a long Delay). Default true; false for
   * sub-runs an agent started through a tool, since the agent can't wait.
   */
  canPause?: boolean;
  /**
   * Run the editor's unpublished draft instead of the published graph (the editor's Run button).
   * Without a draft this is an ordinary run of the published version.
   */
  draft?: boolean;
}

export type { RunActor };

export interface RunOutcome {
  runId: string;
  /** waiting: paused (Approval, question, sub-run, long Delay); it continues when everything it waits for is ready. */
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
  canPause: boolean;
  parentRunId: string | null;
  signal: AbortSignal;
  tracer: RunTracer;
  audit?: AuditLog;
}

const threadId = (runId: string) => `run:${runId}`;

/** Statuses a run doesn't leave. */
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const MAX_PAUSE_MS = 30 * 24 * 3_600_000;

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

type UsageRow = { [K in "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "llmCalls" | "costUsd"]: number | null } & { costIncomplete: boolean | null };

/** Totals from a run or step row's usage columns. */
function totalsOf(row: UsageRow, models: string[] = []): UsageTotals {
  return {
    ...emptyTotals(),
    inputTokens: row.inputTokens ?? 0,
    outputTokens: row.outputTokens ?? 0,
    cacheReadTokens: row.cacheReadTokens ?? 0,
    cacheWriteTokens: row.cacheWriteTokens ?? 0,
    llmCalls: row.llmCalls ?? 0,
    costUsd: row.costUsd ?? 0,
    costIncomplete: !!row.costIncomplete,
    models: [...models],
  };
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
    canPause: x.canPause,
    callWorkflow: async (workflowId, childInput, from) => {
      if (depth + 1 > MAX_DEPTH) throw new Error(`Workflow nesting limit (${MAX_DEPTH}) reached`);
      const canPause = !!from?.canPause && x.canPause;
      const child = startRun({
        workflowId,
        input: childInput,
        trigger: "workflow",
        sessionId,
        depth: depth + 1,
        parentSignal: signal,
        parent: { runId, stepId: from?.stepId },
        actor: { type: "workflow", id: runId, label: wf.name },
        canPause,
      });
      const childName = db.select({ name: schema.workflows.name }).from(schema.workflows).where(eq(schema.workflows.id, workflowId)).get()?.name ?? workflowId;
      const finished = from?.stepId ? tracer.startChildRun(from.stepId, { runId: child.runId, workflowId, name: childName, toolCallId: from.toolCallId, input: childInput }) : undefined;
      audit?.append("subrun.started", { childRunId: child.runId, workflowId, workflowName: childName, input: digest(childInput) }, { stepId: from?.stepId });
      const outcome = await child.done;
      if (outcome.status === "waiting") {
        // The sub-run paused. Its cost is settled when it finishes (childFinished), after the caller resumes.
        audit?.append("subrun.waiting", { childRunId: child.runId }, { stepId: from?.stepId });
        throw new ChildWaitingError(child.runId);
      }
      if (finished) finished(outcome);
      else addTotals(tracer.run, outcome.usage);
      audit?.append("subrun.finished", { childRunId: child.runId, status: outcome.status, usage: toStepUsage(outcome.usage), ...(outcome.error ? { error: outcome.error } : {}) }, { stepId: from?.stepId });
      if (outcome.status !== "succeeded") throw new Error(`Sub-workflow ${outcome.status}: ${outcome.error ?? ""}`);
      return outcome.output;
    },
    childFinished: (stepId, childRunId, outcome) => {
      tracer.finishChildRun(stepId, childRunId, outcome);
      audit?.append("subrun.finished", { childRunId, status: outcome.status, usage: toStepUsage(outcome.usage), ...(outcome.error ? { error: outcome.error } : {}) }, { stepId });
    },
    cancelChildren: (childRunIds) => {
      for (const id of childRunIds) cancelWaitingRun(id);
    },
  };
}

/** A run ended: cancel the sub-runs it leaves behind, and let a waiting parent continue. */
function afterEnd(runId: string, parentRunId: string | null) {
  for (const c of db.select({ id: schema.runs.id, status: schema.runs.status }).from(schema.runs).where(eq(schema.runs.parentRunId, runId)).all()) {
    if (c.status === "waiting") cancelWaitingRun(c.id);
    else if (c.status === "running") cancelRun(c.id);
  }
  if (parentRunId) wakeSoon(parentRunId);
}

/** Try to resume a waiting run on the next tick (no-op when it isn't waiting or isn't ready). */
function wakeSoon(runId: string, delayMs = 0) {
  const t = setTimeout(() => {
    resumeRun(runId).catch((e) => console.error(`[run ${runId}] could not resume:`, (e as Error).message));
  }, delayMs);
  (t as { unref?: () => void }).unref?.();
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
      wakeAt: null,
      ...usageColumns(usage),
      ...(audit ? { auditHash: audit.lastHash } : {}),
    })
    .where(eq(schema.runs.id, runId))
    .run();
  emit(runId, { type: "run_finished", status: outcome.status, output: outcome.output, error: outcome.error, at: Date.now(), usage: toStepUsage(usage) });
  // A failed top-level run keeps its checkpoints, so it can be retried from the step that failed.
  if (outcome.status !== "failed" || x.parentRunId) void getCheckpointer().deleteThread(threadId(runId)).catch(() => {});
  afterEnd(runId, x.parentRunId);
  return { runId, ...outcome, usage };
}

/** Pause a run: record what it waits for (approvals, questions, sub-runs, a time), notify, and stop. */
async function pause(x: Execution, waits: { id: string; value: WaitRequest }[]): Promise<RunOutcome> {
  const { runId, wf, tracer, audit } = x;
  const now = Date.now();
  const rows: PendingApproval[] = [];
  const subruns: string[] = [];
  let wakeAt: number | null = null;
  for (const w of waits) {
    const v = w.value;
    if (v.kind === "subrun") {
      subruns.push(...v.children);
      continue;
    }
    if (v.kind === "timer") {
      wakeAt = Math.min(wakeAt ?? Infinity, v.until);
      continue;
    }
    const existing = db
      .select()
      .from(schema.approvals)
      .where(and(eq(schema.approvals.runId, runId), eq(schema.approvals.interruptId, w.id), eq(schema.approvals.status, "pending")))
      .get();
    if (existing) {
      rows.push({ id: existing.id, kind: existing.kind, nodeId: existing.nodeId, message: existing.message, expiresAt: existing.expiresAt });
      continue;
    }
    const id = nanoid();
    const kind = v.kind === "question" ? "question" : "approval";
    const expiresAt = v.timeoutHours > 0 ? now + Math.min(v.timeoutHours * 3_600_000, MAX_PAUSE_MS) : null;
    db.insert(schema.approvals)
      .values({ id, runId, workflowId: wf.id, stepId: v.stepId, nodeId: v.nodeId, interruptId: w.id, kind, message: v.message, expiresAt })
      .run();
    rows.push({ id, kind, nodeId: v.nodeId, message: v.message, expiresAt });
    if (v.notifyEmail) void notifyApprovers({ approvalId: id, kind, to: v.notifyEmail, workflowName: wf.name, runId, message: v.message, expiresAt });
  }
  const usage = tracer.run;
  audit?.append("run.waiting", { approvals: rows.map((r) => ({ id: r.id, kind: r.kind, nodeId: r.nodeId })), subruns, wakeAt, usage: toStepUsage(usage) });
  db.update(schema.runs)
    .set({
      status: "waiting",
      wakeAt,
      ...usageColumns(usage),
      ...(audit ? { auditHash: audit.lastHash } : {}),
      // Resuming must use the graph the run started with, even if the workflow is edited meanwhile.
      graphSnapshot: x.graph,
    })
    .where(eq(schema.runs.id, runId))
    .run();
  emit(runId, { type: "run_waiting", approvals: rows, subruns, wakeAt, at: Date.now(), usage: toStepUsage(usage) });
  // A sub-run may have finished while this run was still busy, and short timers fire from here;
  // longer ones (and anything after a restart) are picked up by the scheduler's sweep.
  if (subruns.length) wakeSoon(runId);
  if (wakeAt !== null && wakeAt - Date.now() < 6 * 3_600_000) wakeSoon(runId, Math.max(0, wakeAt - Date.now()));
  return { runId, status: "waiting", usage };
}

async function notifyApprovers(p: { approvalId: string; kind: "approval" | "question"; to: string; workflowName: string; runId: string; message: string; expiresAt: number | null }) {
  try {
    const { parseRecipients, sendWorkflowEmail } = await import("@/lib/email");
    const { createApprovalLinks } = await import("@/lib/approvalLinks");
    const recipients = parseRecipients(p.to);
    // Each recipient gets their own one-time link, so they can answer without signing in.
    for (const { email, link } of createApprovalLinks(p.approvalId, recipients, p.expiresAt)) {
      const question = p.kind === "question";
      await sendWorkflowEmail({
        to: [email],
        subject: question ? `Question from ${p.workflowName}` : `Approval needed: ${p.workflowName}`,
        body: question
          ? `"${p.workflowName}" has a question for you:\n\n${p.message}\n\nAnswer it here: ${link}\n\nThe link works once and doesn't need you to sign in. Don't forward this email.`
          : `"${p.workflowName}" is waiting for your approval.\n\n${p.message}\n\nApprove or reject it here: ${link}\n\nThe link works once and doesn't need you to sign in. Don't forward this email.`,
      });
    }
  } catch (e) {
    console.warn(`[run ${p.runId}] could not email approvers:`, (e as Error).message);
  }
}

/**
 * Run (or resume) the compiled graph and settle the outcome. Never rejects.
 * Always as a root graph: a sub-run started from inside a parent's step would otherwise be taken
 * for a LangGraph subgraph of it, and its pauses would surface in the parent as errors.
 */
function execute(x: Execution, runCtx: RunContext, input: unknown): Promise<RunOutcome> {
  return AsyncLocalStorageProviderSingleton.runWithConfig({}, () => executeGraph(x, runCtx, input), true);
}

async function executeGraph(x: Execution, runCtx: RunContext, input: unknown): Promise<RunOutcome> {
  const { runId, wf, graph, signal, tracer } = x;
  try {
    // Every run is checkpointed: a run can pause (Approval, a question, a sub-run, a long Delay), and a
    // failed run can be retried from the step that failed instead of from the start.
    const compiled = compileWorkflow(graph, { checkpointer: getCheckpointer() });
    const known = new Set(graph.nodes.map((n) => n.id));
    const lgConfig = { configurable: { thread_id: threadId(runId) } };
    let rootRunId: string | undefined;
    let finalState: WorkflowStateType | undefined;

    const stream = compiled.streamEvents(input, {
      version: "v2",
      recursionLimit: wf.recursionLimit,
      signal,
      ...lgConfig,
      configurable: { ...lgConfig.configurable, wfRun: runCtx },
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

    const snap = await compiled.getState(lgConfig);
    const waits = snap.tasks.flatMap((t) => (t.interrupts ?? []).filter((i) => i.id).map((i) => ({ id: i.id!, value: i.value as WaitRequest })));
    if (waits.length) {
      // Nodes refuse to pause when they can't, so this is a safety net.
      if (!x.canPause) throw new Error("This workflow paused, but it was started by an agent's tool, which can't wait. Use a Run workflow step instead.");
      return await pause(x, waits);
    }
    finalState = snap.values as WorkflowStateType;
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
  const isDraft = !!opts.draft && wf.draftGraph !== null;
  const graph = isDraft ? wf.draftGraph! : wf.graph;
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
      // A draft isn't kept anywhere else, so its run keeps the graph it ran.
      workflowVersion: isDraft ? null : wf.version,
      isDraft,
      graphSnapshot: audited || isDraft ? graph : null,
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
    workflowVersion: isDraft ? null : wf.version,
    draft: isDraft,
    graphSha256: sha256(canonicalJson(graph)),
    agentId: agent.id,
    defaults: { provider: agent.defaultProvider, model: agent.defaultModel },
    trigger,
    actor: actor ?? null,
    sessionId,
    parentRunId: opts.parent?.runId ?? null,
    input: digest(input),
  });

  const x: Execution = { runId, wf, agent, graph, sessionId, depth, canPause: opts.canPause ?? true, parentRunId: opts.parent?.runId ?? null, signal, tracer, audit };
  emit(runId, { type: "run_started", runId, at: Date.now() });
  return { runId, done: execute(x, makeRunContext(x), { input }) };
}

/** Convenience: run and wait. */
export async function runWorkflow(opts: StartRunOptions): Promise<RunOutcome> {
  return startRun(opts).done;
}

/** The decision an Approval step (or the answer an agent's question) gets back, from its approvals row. */
function decisionOf(row: typeof schema.approvals.$inferSelect): ApprovalDecision {
  return {
    approved: row.status === "approved" || row.status === "answered",
    by: row.decidedBy ?? "",
    ...(row.answer !== null && row.answer !== undefined ? { answer: row.answer } : {}),
    ...(row.comment ? { comment: row.comment } : {}),
    ...(row.status === "expired" ? { expired: true } : {}),
  };
}

/** What a sub-run hands back to the step that waited for it. */
function childOutcome(row: typeof schema.runs.$inferSelect): ChildOutcome {
  const models = db.select({ models: schema.runSteps.models }).from(schema.runSteps).where(eq(schema.runSteps.runId, row.id)).all().flatMap((s) => s.models ?? []);
  return {
    status: row.status as ChildOutcome["status"],
    ...(row.output !== null ? { output: row.output } : {}),
    ...(row.error ? { error: row.error } : {}),
    usage: totalsOf(row, [...new Set(models)]),
  };
}

/**
 * The value a wait resumes with, or undefined while it isn't ready.
 * approval/question: the decision; subrun: every child's outcome; timer: how long it waited.
 */
function resumeValue(runId: string, w: { id: string; value: WaitRequest }, now: number): unknown {
  const v = w.value;
  if (v.kind === "subrun") {
    const rows = db.select().from(schema.runs).where(inArray(schema.runs.id, v.children)).all();
    if (rows.length !== v.children.length || rows.some((r) => !TERMINAL.has(r.status))) return undefined;
    return { children: Object.fromEntries(rows.map((r) => [r.id, childOutcome(r)])), partial: v.partial ?? null };
  }
  if (v.kind === "timer") return now >= v.until ? { waitedMs: now - v.from } : undefined;
  const row = db
    .select()
    .from(schema.approvals)
    .where(and(eq(schema.approvals.runId, runId), eq(schema.approvals.interruptId, w.id)))
    .orderBy(desc(schema.approvals.createdAt))
    .get();
  if (!row || row.status === "pending") return undefined;
  return decisionOf(row);
}

/** How deep a run is nested, from its parents. */
function depthOf(run: typeof schema.runs.$inferSelect): number {
  let depth = 0;
  let parent = run.parentRunId;
  while (parent && depth < MAX_DEPTH + 1) {
    depth++;
    parent = db.select({ p: schema.runs.parentRunId }).from(schema.runs).where(eq(schema.runs.id, parent)).get()?.p ?? null;
  }
  return depth;
}

/**
 * Resume a paused run once everything it waits for is ready: decided approvals, answered
 * questions, finished sub-runs, a timer that came due. Returns null when it isn't waiting, or not ready.
 */
export async function resumeRun(runId: string): Promise<{ runId: string; done: Promise<RunOutcome> } | null> {
  const run = db.select().from(schema.runs).where(eq(schema.runs.id, runId)).get();
  if (!run || run.status !== "waiting") return null;
  const { wf, agent } = loadWorkflow(run.workflowId);
  const graph = run.graphSnapshot ?? wf.graph;

  // The interrupts LangGraph is waiting on, and what answers them.
  const compiled = compileWorkflow(graph, { checkpointer: getCheckpointer() });
  const snap = await compiled.getState({ configurable: { thread_id: threadId(runId) } });
  const waits = snap.tasks.flatMap((t) => (t.interrupts ?? []).filter((i) => i.id).map((i) => ({ id: i.id!, value: i.value as WaitRequest })));
  if (!waits.length) return null;
  const now = Date.now();
  const resume: Record<string, unknown> = {};
  for (const w of waits) {
    const value = resumeValue(runId, w, now);
    if (value === undefined) return null;
    resume[w.id] = value;
  }

  // Only one caller gets to resume (two approvers may decide at the same moment).
  const claimed = db.update(schema.runs).set({ status: "running", auditHash: null, wakeAt: null }).where(and(eq(schema.runs.id, runId), eq(schema.runs.status, "waiting"))).run();
  if (claimed.changes !== 1) return null;

  const signal = openChannel(runId).controller.signal;
  const audit = run.audited ? AuditLog.resume(runId) : undefined;
  const tracer = new RunTracer(runId, { persistSpans: run.traced, audit });
  // Totals so far, so the finished run counts the time before the pause too.
  const stepRows = db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId)).all();
  addTotals(tracer.run, totalsOf(run, [...new Set(stepRows.flatMap((s) => s.models ?? []))]));

  // The steps that paused continue in their own rows, counting from what they used before.
  const resumeSteps = new Map<string, { stepId: string; startedAt: number }>();
  for (const w of waits) {
    const step = stepRows.find((s) => s.id === w.value.stepId);
    resumeSteps.set(w.value.nodeId, { stepId: w.value.stepId, startedAt: step?.startedAt ?? now });
    if (step) tracer.seedStep(step.id, totalsOf(step, step.models ?? []));
  }

  audit?.append("run.resumed", {
    waits: waits.map((w) => {
      const r = resume[w.id] as Record<string, unknown>;
      if (w.value.kind === "subrun") return { kind: "subrun", nodeId: w.value.nodeId, children: w.value.children };
      if (w.value.kind === "timer") return { kind: "timer", nodeId: w.value.nodeId, until: w.value.until };
      return { kind: w.value.kind, nodeId: w.value.nodeId, approved: r.approved, by: r.by, comment: r.comment ?? null, ...(r.answer !== undefined ? { answer: digest(r.answer) } : {}) };
    }),
  });

  const x: Execution = {
    runId,
    wf,
    agent,
    graph,
    sessionId: run.sessionId ?? "default",
    depth: depthOf(run),
    canPause: true,
    parentRunId: run.parentRunId,
    signal,
    tracer,
    audit,
  };
  emit(runId, { type: "run_started", runId, at: Date.now() });
  return { runId, done: execute(x, makeRunContext(x, resumeSteps), new Command({ resume })) };
}

/** Why a run can't be retried; the message is meant for people. */
export class RunRetryError extends Error {}

type RunRow = typeof schema.runs.$inferSelect;

/** The exact graph a run used: its snapshot (draft, audited and paused runs) or its kept version. */
function graphOfRun(run: RunRow): WorkflowGraph | null {
  if (run.graphSnapshot) return run.graphSnapshot;
  if (run.workflowVersion === null) return null;
  const v = db
    .select({ graph: schema.workflowVersions.graph })
    .from(schema.workflowVersions)
    .where(and(eq(schema.workflowVersions.workflowId, run.workflowId), eq(schema.workflowVersions.version, run.workflowVersion)))
    .get();
  return v?.graph ?? null;
}

/** Whether a run can continue from the step that failed, and if not, why. */
export async function retryInfo(run: RunRow): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (run.status !== "failed") return { ok: false, reason: "Only failed runs can be retried." };
  if (run.parentRunId) return { ok: false, reason: "This run was started by another run. Retry that one: it starts this step again." };
  if (!graphOfRun(run)) return { ok: false, reason: "The version this run used isn't kept. Re-run it instead." };
  const saved = await getCheckpointer().getTuple({ configurable: { thread_id: threadId(run.id) } });
  if (!saved) return { ok: false, reason: "This run failed before retrying was possible, so there's nothing to continue from. Re-run it instead." };
  return { ok: true };
}

/**
 * Continue a failed run from the step that failed. Steps that finished aren't run again: their outputs
 * come from the run's checkpoint. The same run continues, so its steps, tokens and cost add up.
 *
 * from "run" (default): the graph the run used. from "editor": the editor's graph (the draft, else the published
 * one), so a fixed setting is picked up; only allowed when its steps and connections are the run's.
 */
export async function retryRun(runId: string, opts: { actor?: RunActor; from?: "run" | "editor" } = {}): Promise<{ runId: string; done: Promise<RunOutcome> }> {
  const run = db.select().from(schema.runs).where(eq(schema.runs.id, runId)).get();
  if (!run) throw new RunRetryError("Run not found");
  const info = await retryInfo(run);
  if (!info.ok) throw new RunRetryError(info.reason);
  const { wf, agent } = loadWorkflow(run.workflowId);
  const original = graphOfRun(run)!;

  let graph = original;
  let version: { workflowVersion: number | null; isDraft: boolean; graphSnapshot: WorkflowGraph | null } | null = null;
  if (opts.from === "editor") {
    graph = wf.draftGraph ?? wf.graph;
    const d = diffGraphs(original, graph);
    if (d.nodesAdded.length || d.nodesRemoved.length || d.edgesAdded || d.edgesRemoved || d.nodesChanged.some((n) => n.fields.includes("type"))) {
      throw new RunRetryError("Steps or connections changed since this run, so it can't continue from where it failed. Re-run it instead.");
    }
    const errors = validateGraph(graph).filter((i) => i.level === "error");
    if (errors.length) throw new RunRetryError(`Fix the errors first: ${errors.map((e) => e.message).join(" ")}`);
    const isDraft = wf.draftGraph !== null;
    // From here on the run uses this graph; keep it, so a later pause resumes on it too.
    version = { workflowVersion: isDraft ? null : wf.version, isDraft, graphSnapshot: graph };
  }

  // Only one caller gets to retry.
  const claimed = db
    .update(schema.runs)
    .set({ status: "running", error: null, finishedAt: null, auditHash: null, ...(version ?? {}) })
    .where(and(eq(schema.runs.id, runId), eq(schema.runs.status, "failed")))
    .run();
  if (claimed.changes !== 1) throw new RunRetryError("This run is already being retried.");

  const signal = openChannel(runId).controller.signal;
  const audit = run.audited ? AuditLog.resume(runId) : undefined;
  const tracer = new RunTracer(runId, { persistSpans: run.traced, audit });
  // Totals so far, so the run counts the failed attempt too.
  const stepRows = db.select({ models: schema.runSteps.models }).from(schema.runSteps).where(eq(schema.runSteps.runId, runId)).all();
  addTotals(tracer.run, totalsOf(run, [...new Set(stepRows.flatMap((s) => s.models ?? []))]));
  audit?.append("run.retried", {
    actor: opts.actor ?? null,
    from: opts.from ?? "run",
    previousError: run.error,
    ...(version ? { workflowVersion: version.workflowVersion, draft: version.isDraft, graphSha256: sha256(canonicalJson(graph)) } : {}),
  });

  const x: Execution = { runId, wf, agent, graph, sessionId: run.sessionId ?? "default", depth: depthOf(run), canPause: true, parentRunId: null, signal, tracer, audit };
  emit(runId, { type: "run_started", runId, at: Date.now() });
  // No input: LangGraph continues from the last checkpoint, running only what hadn't finished.
  return { runId, done: execute(x, makeRunContext(x), null) };
}

/** Start a new run of the same workflow with the same input and session. A draft run re-runs the current draft. */
export function rerunRun(runId: string, opts: { actor?: RunActor; allowDraft?: boolean } = {}) {
  const run = db.select().from(schema.runs).where(eq(schema.runs.id, runId)).get();
  if (!run) throw new RunRetryError("Run not found");
  return startRun({ workflowId: run.workflowId, input: run.input ?? {}, sessionId: run.sessionId ?? undefined, trigger: "manual", actor: opts.actor, draft: run.isDraft && opts.allowDraft !== false });
}

/** Resume waiting runs whose timer came due. Called every minute by the scheduler. */
export async function wakeDueRuns(now = Date.now()): Promise<number> {
  const due = db
    .select({ id: schema.runs.id })
    .from(schema.runs)
    .where(and(eq(schema.runs.status, "waiting"), isNotNull(schema.runs.wakeAt), lte(schema.runs.wakeAt, now)))
    .all();
  let n = 0;
  for (const r of due) {
    try {
      if (await resumeRun(r.id)) n++;
    } catch (e) {
      console.error(`[run ${r.id}] could not resume:`, (e as Error).message);
    }
  }
  return n;
}

/** Cancel a paused run: its pending approvals are withdrawn, its sub-runs cancelled, and the run is closed. */
export function cancelWaitingRun(runId: string): boolean {
  const run = db.select().from(schema.runs).where(eq(schema.runs.id, runId)).get();
  if (!run || run.status !== "waiting") return false;
  const claimed = db
    .update(schema.runs)
    .set({ status: "cancelled", error: "Run cancelled", finishedAt: Date.now(), wakeAt: null })
    .where(and(eq(schema.runs.id, runId), eq(schema.runs.status, "waiting")))
    .run();
  if (claimed.changes !== 1) return false;
  db.update(schema.approvals).set({ status: "cancelled", decidedAt: Date.now() }).where(and(eq(schema.approvals.runId, runId), eq(schema.approvals.status, "pending"))).run();
  db.update(schema.runSteps).set({ status: "failed", error: "Run cancelled", finishedAt: Date.now() }).where(and(eq(schema.runSteps.runId, runId), eq(schema.runSteps.status, "waiting"))).run();
  if (run.audited) {
    const audit = AuditLog.resume(runId);
    audit.append("run.finished", { status: "cancelled", error: "Run cancelled", output: digest(null) });
    db.update(schema.runs).set({ auditHash: audit.lastHash }).where(eq(schema.runs.id, runId)).run();
  }
  emit(runId, { type: "run_finished", status: "cancelled", error: "Run cancelled", at: Date.now() });
  void getCheckpointer().deleteThread(threadId(runId)).catch(() => {});
  afterEnd(runId, run.parentRunId);
  return true;
}
