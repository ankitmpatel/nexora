import type { RunnableConfig } from "@langchain/core/runnables";
import type { WorkflowGraph, WorkflowNode, RunEvent } from "./types";
import type { TemplateScope } from "./template";
import type { WorkflowStateType } from "./state";
import type { RunTracer } from "./trace";
import type { AuditLog } from "./audit";
import type { ChildOutcome } from "./waits";

/** Per-run context, passed to the compiled graph via config.configurable.wfRun */
export interface RunContext {
  runId: string;
  workflowId: string;
  agentId: string;
  sessionId: string;
  defaults: { provider: string; model: string; systemPrompt: string };
  depth: number; // nesting depth for call_workflow
  emit: (e: RunEvent) => void;
  signal?: AbortSignal;
  /**
   * Run another workflow to completion and return its output. Its tokens and cost count toward `stepId`.
   * With `canPause`, a sub-run may pause (Approval, long Delay…): then this throws ChildWaitingError.
   */
  callWorkflow: (workflowId: string, input: unknown, from?: { stepId?: string; toolCallId?: string; canPause?: boolean }) => Promise<unknown>;
  /** Settle a sub-run that paused and has now finished: adds its cost to the step and closes its span. */
  childFinished: (stepId: string, childRunId: string, outcome: ChildOutcome) => void;
  /** Cancel sub-runs that paused and are no longer wanted (e.g. a For each item failed). */
  cancelChildren: (childRunIds: string[]) => void;
  /** Whether this run may pause. False for runs an agent started through a tool, which can't wait. */
  canPause: boolean;
  /** Totals tokens and cost per step; records spans when the workflow has tracing on. */
  tracer: RunTracer;
  /** Set when the workflow has auditing on. */
  audit?: AuditLog;
  /** On resume: the step rows of the steps the run paused in, so they're reused, not duplicated. */
  resumeSteps?: Map<string, { stepId: string; startedAt: number }>;
}

export interface NodeExecContext {
  run: RunContext;
  node: WorkflowNode;
  graph: WorkflowGraph;
  state: WorkflowStateType;
  scope: TemplateScope;
  /** This execution's run_steps row: pass it to callWorkflow so a sub-run's cost lands on this step. */
  stepId: string;
  /** The run paused in this step and has just resumed: its first interrupt() returns what it waited for. */
  resumed: boolean;
  /** Config to pass to LangChain calls so callbacks/streaming/cancellation propagate. */
  lc: RunnableConfig;
}

export interface NodeResult {
  output: unknown;
  route?: string;
  vars?: Record<string, unknown>;
  results?: Record<string, unknown>;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export type NodeExecutor = (ctx: NodeExecContext, config: Record<string, unknown>) => Promise<NodeResult>;
