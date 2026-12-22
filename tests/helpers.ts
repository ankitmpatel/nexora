import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { insertWorkflow } from "@/lib/repo";
import type { WorkflowGraph, WorkflowNode, WorkflowEdge } from "@/engine/types";

export function makeAgent() {
  const id = nanoid();
  db.insert(schema.agents).values({ id, name: "Test agent", defaultProvider: "anthropic", defaultModel: "claude-opus-5-5" }).run();
  return id;
}

export function makeWorkflow(agentId: string, graph: WorkflowGraph, recursionLimit = 50) {
  const id = nanoid();
  return insertWorkflow({ id, agentId, name: `wf-${id}`, graph, recursionLimit });
}

export const node = (id: string, type: string, config: Record<string, unknown> = {}): WorkflowNode => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data: { config },
});

export const edge = (source: string, target: string, sourceHandle?: string): WorkflowEdge => ({
  id: `${source}-${sourceHandle ?? "out"}-${target}`,
  source,
  target,
  sourceHandle: sourceHandle ?? null,
});
