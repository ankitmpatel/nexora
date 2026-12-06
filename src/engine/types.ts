/** Serialized canvas graph, stored in workflows.graph_json. Shape matches React Flow. */
export interface WorkflowNode {
  id: string;
  type: string; // node type key in the registry, e.g. "llm"
  position: { x: number; y: number };
  data: {
    label?: string;
    config: Record<string, unknown>;
  };
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

/** Events emitted while a run executes; streamed to the browser over SSE. */
export type RunEvent =
  | { type: "run_started"; runId: string; at: number }
  | { type: "node_started"; nodeId: string; nodeType: string; stepId: string; input: unknown; at: number }
  | { type: "node_finished"; nodeId: string; stepId: string; output: unknown; at: number; durationMs: number; usage?: StepUsage }
  | { type: "node_warning"; nodeId: string; message: string; at: number }
  | { type: "node_failed"; nodeId: string; stepId: string; error: string; at: number; usage?: StepUsage }
  | { type: "token"; nodeId: string; text: string }
  | { type: "tool_started"; nodeId: string; tool: string; input: unknown; at: number }
  | { type: "tool_finished"; nodeId: string; tool: string; output: unknown; at: number }
  | { type: "node_waiting"; nodeId: string; stepId: string; message: string; at: number }
  | { type: "run_waiting"; approvals: PendingApproval[]; subruns?: string[]; wakeAt?: number | null; at: number; usage?: StepUsage }
  | { type: "run_finished"; status: "succeeded" | "failed" | "cancelled"; output?: unknown; error?: string; at: number; usage?: StepUsage };

/** An Approval step a paused run is waiting on. */
export interface PendingApproval {
  id: string;
  /** approval: approve / reject. question: an agent asked something and needs a typed answer. */
  kind: "approval" | "question";
  nodeId: string;
  message: string;
  expiresAt: number | null;
}

/** What an Approval step receives when the run resumes. */
export interface ApprovalDecision {
  approved: boolean;
  /** The reply, for a question. */
  answer?: string;
  comment?: string;
  by: string;
  /** Set when nobody decided in time. */
  expired?: boolean;
}

/** Tokens and cost of a step or run, sent with node_finished / run_finished. Cost is null when no call had a price. */
export interface StepUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  llmCalls: number;
  costUsd: number | null;
  costIncomplete: boolean;
}

export type ProviderId = "anthropic" | "openai" | "ollama";
