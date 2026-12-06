import type { RunnableConfig } from "@langchain/core/runnables";
import type { WorkflowGraph, WorkflowNode, RunEvent } from "./types";
import type { TemplateScope } from "./template";
import type { WorkflowStateType } from "./state";
import type { RunTracer } from "./trace";
import type { AuditLog } from "./audit";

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
  /** Run another workflow to completion and return its output. Its tokens and cost count toward `stepId`. */
  callWorkflow: (workflowId: string, input: unknown, from?: { stepId?: string; toolCallId?: string }) => Promise<unknown>;
  /** Totals tokens and cost per step; records spans when the workflow has tracing on. */
  tracer: RunTracer;
  /** Set when the workflow has auditing on. */
  audit?: AuditLog;
  /** On resume: the step rows of the Approval steps the run paused at, so they're reused, not duplicated. */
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
