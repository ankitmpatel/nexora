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
  | { type: "node_finished"; nodeId: string; stepId: string; output: unknown; at: number; durationMs: number }
  | { type: "node_warning"; nodeId: string; message: string; at: number }
  | { type: "node_failed"; nodeId: string; stepId: string; error: string; at: number }
  | { type: "token"; nodeId: string; text: string }
  | { type: "tool_started"; nodeId: string; tool: string; input: unknown; at: number }
  | { type: "tool_finished"; nodeId: string; tool: string; output: unknown; at: number }
  | { type: "run_finished"; status: "succeeded" | "failed" | "cancelled"; output?: unknown; error?: string; at: number };

export type ProviderId = "anthropic" | "openai" | "ollama";
