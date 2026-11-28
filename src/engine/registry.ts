import type { NodeExecutor } from "./context";
import { NODE_META_MAP, type NodeMeta } from "./nodes/meta";
import { agentNode, llmNode } from "./nodes/ai";
import {
  conditionNode,
  httpNode,
  kbRetrieveNode,
  memoryClearNode,
  mergeNode,
  outputNode,
  setVariableNode,
  templateNode,
  transformNode,
  triggerNode,
} from "./nodes/core";

/** Server-side registry: node type → metadata + executor. Add a node type here and in nodes/meta.ts. */
const EXECUTORS: Record<string, NodeExecutor> = {
  trigger: triggerNode,
  llm: llmNode,
  agent: agentNode,
  condition: conditionNode,
  template: templateNode,
  transform: transformNode,
  set_variable: setVariableNode,
  merge: mergeNode,
  http_request: httpNode,
  kb_retrieve: kbRetrieveNode,
  memory_clear: memoryClearNode,
  output: outputNode,
};

export interface NodeDefinition {
  meta: NodeMeta;
  execute: NodeExecutor;
}

export function getNodeDefinition(type: string): NodeDefinition {
  const meta = NODE_META_MAP[type];
  const execute = EXECUTORS[type];
  if (!meta || !execute) throw new Error(`Unknown node type: ${type}`);
  return { meta, execute };
}
