import type { NodeExecutor } from "./context";
import { NODE_META_MAP, type NodeMeta } from "./nodes/meta";
import { agentNode, extractNode, llmNode } from "./nodes/ai";
import {
  conditionNode,
  dataStoreNode,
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
import { approvalNode, delayNode, forEachNode, runWorkflowNode, switchNode } from "./nodes/flow";
import { chatMessageNode, fetchUrlNode, sendEmailNode, webSearchNode } from "./nodes/integrations";

/** Server-side registry: node type → metadata + executor. Add a node type here and in nodes/meta.ts. */
const EXECUTORS: Record<string, NodeExecutor> = {
  trigger: triggerNode,
  llm: llmNode,
  agent: agentNode,
  extract: extractNode,
  condition: conditionNode,
  template: templateNode,
  transform: transformNode,
  set_variable: setVariableNode,
  merge: mergeNode,
  http_request: httpNode,
  kb_retrieve: kbRetrieveNode,
  memory_clear: memoryClearNode,
  data_store: dataStoreNode,
  output: outputNode,
  switch: switchNode,
  for_each: forEachNode,
  run_workflow: runWorkflowNode,
  delay: delayNode,
  approval: approvalNode,
  send_email: sendEmailNode,
  chat_message: chatMessageNode,
  web_search: webSearchNode,
  fetch_url: fetchUrlNode,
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
