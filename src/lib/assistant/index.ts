import { AIMessage, HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { createAgent, createMiddleware } from "langchain";
import { z } from "zod";
import { NODE_METAS, type FieldDef } from "@/engine/nodes/meta";
import type { ProviderId, WorkflowGraph } from "@/engine/types";
import { getChatModel } from "@/lib/llm/providers";
import { messageText } from "@/engine/nodes/ai";
import { Draft, type AssistantLookups } from "./draft";

export type AssistantEvent =
  | { type: "step"; text: string; ok: boolean }
  | { type: "graph"; graph: WorkflowGraph; name: string; description: string }
  | { type: "done"; reply: string; changed: boolean }
  | { type: "error"; message: string };

export interface AssistantRequest {
  messages: { role: "user" | "assistant"; content: string }[];
  graph: WorkflowGraph;
  name: string;
  description: string;
  model: { provider: ProviderId; model: string };
  lookups: AssistantLookups;
  emit: (e: AssistantEvent) => void;
  signal?: AbortSignal;
}

const MAX_TOOL_ROUNDS = 40;
const MAX_RATE_LIMIT_WAITS = 5;
const MAX_BAD_TOOL_CALL_RETRIES = 2;

/** Providers reject a generation whose tool-call JSON is malformed (e.g. Groq's tool_use_failed); a resample usually works. */
const isBadToolCall = (e: unknown) => /failed to parse tool call|tool_use_failed|tool call validation failed/i.test(String((e as Error)?.message ?? e));

/** How long a rate-limited provider asks us to wait, or undefined if the error isn't a short rate limit. */
export function rateLimitDelayMs(err: unknown): number | undefined {
  const e = err as { status?: number; message?: string };
  const msg = String(e?.message ?? err);
  if (e?.status !== 429 && !/\b429\b|rate.?limit/i.test(msg)) return undefined;
  if (/per day|\bTPD\b|\bRPD\b|quota/i.test(msg)) return undefined; // won't clear in time
  const m = msg.match(/try again in (?:(\d+)m)?\s*([\d.]+)\s*(ms|s)\b/i);
  const ms = m ? Number(m[1] ?? 0) * 60_000 + Number(m[2]) * (m[3] === "ms" ? 1 : 1000) : 20_000;
  return Math.min(Math.ceil(ms) + 500, 90_000);
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });
}

/**
 * Keep a turn alive through transient provider errors instead of losing it halfway:
 * free tiers (e.g. Groq's 8k tokens/minute) rate-limit multi-step turns, so wait as told;
 * and resample when the model produced unparseable tool-call JSON.
 */
function resilience(emit: AssistantRequest["emit"], signal?: AbortSignal) {
  return createMiddleware({
    name: "AssistantResilience",
    wrapModelCall: async (request, handler) => {
      let waits = 0;
      let resamples = 0;
      for (;;) {
        try {
          return await handler(request);
        } catch (e) {
          if (signal?.aborted) throw e;
          const wait = rateLimitDelayMs(e);
          if (wait !== undefined && waits++ < MAX_RATE_LIMIT_WAITS) {
            emit({ type: "step", text: `Rate-limited by the model provider, waiting ${Math.round(wait / 1000)}s`, ok: true });
            await sleep(wait, signal);
          } else if (isBadToolCall(e) && resamples++ < MAX_BAD_TOOL_CALL_RETRIES) {
            emit({ type: "step", text: "The model sent a malformed tool call, retrying", ok: false });
          } else throw e;
        }
      }
    },
  });
}

function fieldLine(f: FieldDef): string {
  const bits: string[] = [f.kind];
  if (f.options) bits.push(`one of ${f.options.map((o) => o.value).join("|")}`);
  const def = JSON.stringify(f.default);
  if (f.default !== undefined && f.default !== "" && def !== "[]" && def.length <= 40) bits.push(`default ${def}`);
  if (f.required) bits.push("required");
  if (f.showIf) bits.push(`only when ${f.showIf.key}=${f.showIf.values.map((v) => JSON.stringify(v)).join("|")}`);
  if (f.raw) bits.push("not templated");
  return `    - ${f.key} (${bits.join(", ")})${f.help ? `: ${f.help}` : ""}`;
}

/** The node catalog, generated from the same metadata the editor uses so it can't drift. */
export function nodeCatalog(): string {
  return NODE_METAS.map((m) => {
    const ports = m.outputsHint
      ? `outputs: ${m.outputsHint}`
      : m.outputs.length > 1
        ? `outputs: ${m.outputs.join(", ")} (connect each with handle)`
        : m.outputs.length
          ? ""
          : "no outputs (end of a path)";
    return [`- ${m.type} — ${m.label}: ${m.description}${ports ? ` [${ports}]` : ""}`, `    output: ${m.outputHint ?? "-"}`, ...m.fields.map(fieldLine)].join("\n");
  }).join("\n");
}

function lookupsText(l: AssistantLookups): string {
  const list = (xs: { id: string; name: string }[]) => (xs.length ? xs.map((x) => `"${x.name}" (${x.id})`).join(", ") : "none");
  const mcp = l.mcpServers.length
    ? l.mcpServers.map((s) => `"${s.name}" (${s.id})${s.tools.length ? ` tools: ${s.tools.slice(0, 30).join(", ")}${s.tools.length > 30 ? ", …" : ""}` : ""}`).join("; ")
    : "none";
  return `Knowledge bases: ${list(l.knowledgeBases)}\nOther workflows (for call_workflow, run_workflow, for_each): ${list(l.workflows)}\nMCP servers: ${mcp}\nEmail accounts (for the email trigger): ${list(l.emailAccounts ?? [])}`;
}

export function systemPrompt(draft: Draft, lookups: AssistantLookups): string {
  return `You are the workflow-building assistant inside Nexora, a visual editor for LangGraph workflows. The user describes what they want in plain language; you change the workflow on their canvas with the edit_workflow tool. Changes appear on the canvas immediately and the user can undo your whole turn.

How workflows work
- Nodes run left to right from the single trigger. A node runs after the nodes connected into it. Several outgoing connections run in parallel. A merge node joins parallel branches.
- A condition node routes to its "true" or "false" output; connect each branch with handle "true" or "false". Loops are allowed but need a condition to exit.
- A switch node has one output per line of its cases plus "default"; set its cases first, then connect each branch with handle = the case text. Use switch for three or more branches.
- To process a list, use for_each with a separate workflow that handles one item (it receives { item, index, total }); run_workflow runs another workflow once as a step.
- Paths end at output nodes. The output node's value becomes the workflow result.
- Text fields are templates: {{input.x}} is the run input (the trigger's sample input shows its shape), {{prev}} is the output of the node directly before, {{prev.text}} a field of it, {{nodes.<node_id>.<field>}} the output of any earlier node, {{vars.name}} a variable set by set_variable, {{run.id}} and {{run.sessionId}}. A field that is only one placeholder keeps the raw value (object, number); otherwise values are converted to text. Placeholders are plain paths only: no JavaScript inside {{ }} (no ?., ??, ||, function calls); put logic in a transform (Code) node.
- Code (transform node, condition/set_variable expressions) is sandboxed JavaScript with input, prev, nodes and vars in scope. Transform code is a function body that must return a value, and its output is exactly that value: if it returns a string, reference it as {{nodes.<id>}} (there is no .text); return an object to expose named fields. nodes.<id> is undefined for a node that didn't run (e.g. on the other branch of a condition), so use optional chaining: nodes.a?.text ?? nodes.b?.text.
- Two branches of a condition can both connect into the same next node; it runs once, from whichever branch ran. Use {{prev}} there, or code with optional chaining, to pick up the branch's result.
- HTTP responses are { status, ok, headers, body }, so use {{nodes.fetch.body.field}}, not {{nodes.fetch.field}}. API bodies can be very large: give an LLM only the fields it needs (e.g. {{nodes.fetch.body.current[0]}}), or pick them out with a transform node first, rather than the whole body.
- LLM and agent nodes: leave provider and model empty to use the agent's default model unless the user asks for a specific one. Turn on jsonOutput when later nodes need structured fields, and say in the prompt which JSON keys to return; then read them as {{nodes.<id>.json.<key>}}.

Node types and their config fields
${nodeCatalog()}
Every node also accepts: notes (text shown on the canvas, explain the node's purpose for the user) and, except the trigger, onError ("fail" | "continue" | "route": route adds an "error" output, connect it with handle "error" and the normal path with the node's usual handle, "out" for most nodes), retries (0–5) and retryDelayMs.

Available resources
${lookupsText(lookups)}

Current workflow
${draft.describe()}

How to work
- Change the workflow with edit_workflow. Put all the operations for the request in one call; it reports each result and validates the workflow.
- Make the smallest change that does what the user asked; keep existing nodes, ids and settings unless asked to change them. To rebuild from scratch, start with a clear_workflow operation.
- If the workflow is still called "Untitled workflow", give it a short descriptive name and a one-sentence description with set_workflow_info.
- Give new nodes short descriptive snake_case ids (e.g. classify_ticket) because templates reference them, and a short label.
- Fill in real config: concrete prompts that reference upstream data with templates, realistic sample input on the trigger, and output values. Don't leave defaults that don't fit.
- Wire every new node: use "after" when adding, or a connect operation. Make sure every path ends in an output node.
- If operations failed or validation reports errors, send one more edit_workflow call with the fixes. Intentional warnings are fine.
- If the request is ambiguous or needs something that doesn't exist (e.g. a knowledge base), make a sensible choice or explain what the user must set up. Don't invent ids.
- If the user only asks a question, answer it without changing anything.
- Finish with a short plain-text summary of what you changed (2-4 sentences or a few bullets), mentioning anything the user still needs to do, such as adding an API key or choosing a knowledge base. No markdown headings.`;
}

const OPS = ["add_node", "update_node", "delete_node", "connect", "disconnect", "clear_workflow", "set_workflow_info", "auto_layout"] as const;

const Operation = z.object({
  op: z.enum(OPS),
  id: z.string().optional().describe("add_node: the new node's snake_case id. update_node / delete_node: the node to change"),
  type: z.string().optional().describe("add_node: node type from the catalog"),
  label: z.string().optional().describe("add_node / update_node: short title on the canvas"),
  config: z.record(z.string(), z.any()).optional().describe("add_node / update_node: config fields to set, by field name"),
  resetConfig: z.boolean().optional().describe("update_node: start from the type's defaults"),
  after: z.string().optional().describe("add_node: id of the node it follows (connects after -> new node)"),
  afterHandle: z.string().optional().describe('add_node: "true" or "false" when `after` is a condition'),
  source: z.string().optional().describe("connect / disconnect"),
  target: z.string().optional().describe("connect / disconnect"),
  handle: z.string().optional().describe('connect / disconnect: "true" or "false" when source is a condition'),
  name: z.string().optional().describe("set_workflow_info"),
  description: z.string().optional().describe("set_workflow_info"),
});
type Operation = z.infer<typeof Operation>;

const need = (v: string | undefined, what: string) => {
  if (!v) throw new Error(`${what} is required for this operation.`);
  return v;
};

function describeOp(o: Operation): string {
  switch (o.op) {
    case "add_node":
      return `Add ${o.type ?? "node"}${o.id ? ` ${o.id}` : ""}${o.after ? ` after ${o.after}${o.afterHandle ? `[${o.afterHandle}]` : ""}` : ""}`;
    case "update_node":
      return `Update ${o.id}${o.config ? ` (${Object.keys(o.config).join(", ")})` : ""}`;
    case "delete_node":
      return `Delete ${o.id}`;
    case "connect":
      return `Connect ${o.source}${o.handle ? `[${o.handle}]` : ""} → ${o.target}`;
    case "disconnect":
      return `Disconnect ${o.source} → ${o.target}`;
    case "clear_workflow":
      return "Clear the workflow";
    case "set_workflow_info":
      return o.name ? `Rename to "${o.name}"` : "Update the description";
    case "auto_layout":
      return "Tidy the layout";
  }
}

function applyOp(draft: Draft, o: Operation): string | void {
  switch (o.op) {
    case "add_node": {
      const id = draft.addNode({ id: o.id, type: need(o.type, "type"), label: o.label, config: o.config, after: o.after, afterHandle: o.afterHandle });
      return `added "${id}"`;
    }
    case "update_node":
      return draft.updateNode({ id: need(o.id, "id"), label: o.label, config: o.config, resetConfig: o.resetConfig });
    case "delete_node":
      return draft.deleteNode(need(o.id, "id"));
    case "connect":
      return draft.connect({ source: need(o.source, "source"), target: need(o.target, "target"), handle: o.handle });
    case "disconnect":
      return draft.disconnect({ source: need(o.source, "source"), target: need(o.target, "target"), handle: o.handle });
    case "clear_workflow":
      return draft.clear();
    case "set_workflow_info":
      return draft.setInfo({ name: o.name, description: o.description });
    case "auto_layout":
      return draft.autoLayout();
  }
}

/**
 * One batch tool instead of one tool per operation: a whole build is a single call, which matters on
 * rate-limited free tiers where every round trip resends the (large) system prompt.
 */
export function assistantTools(draft: Draft, emit: AssistantRequest["emit"]): StructuredToolInterface[] {
  const edit = tool(
    async ({ operations }: { operations: Operation[] }) => {
      const lines: string[] = [];
      let failed = 0;
      operations.forEach((o, i) => {
        const label = describeOp(o);
        try {
          const msg = applyOp(draft, o);
          emit({ type: "step", text: label, ok: true });
          lines.push(`${i + 1}. ${o.op}: ok${msg ? `, ${msg}` : ""}`);
        } catch (e) {
          failed++;
          const message = (e as Error).message;
          emit({ type: "step", text: `${label}: ${message}`, ok: false });
          lines.push(`${i + 1}. ${o.op}: FAILED: ${message}`);
        }
      });
      if (draft.changed) emit({ type: "graph", graph: structuredClone(draft.graph()), name: draft.name, description: draft.description });
      const issues = draft.issues();
      const report = issues.length ? issues.map((x) => `- ${x.level}${x.nodeId ? ` (${x.nodeId})` : ""}: ${x.message}`).join("\n") : "no issues";
      return [
        ...lines,
        failed ? `${failed} operation(s) failed and were skipped; the rest were applied. Fix and resend only the failed ones.` : "All operations applied.",
        `Validation: ${report}`,
      ].join("\n");
    },
    {
      name: "edit_workflow",
      description:
        "Apply a list of operations to the workflow, in order. Send everything for a change in one call (e.g. all add_node operations for a new chain, each `after` the previous). Returns the result of each operation and the validation report.",
      schema: z.object({ operations: z.array(Operation).min(1) }),
    },
  );
  const read = tool(async () => draft.describe(), { name: "get_workflow", description: "The current workflow (nodes, config, connections).", schema: z.object({}) });
  return [edit, read];
}

/** Run one assistant turn: the model edits a draft of the graph through tools; events stream to the caller. */
export async function runAssistant(req: AssistantRequest): Promise<{ reply: string; draft: Draft }> {
  const draft = new Draft(req.graph, { name: req.name, description: req.description }, req.lookups);
  const tools = assistantTools(draft, req.emit);

  const agent = createAgent({
    model: getChatModel({ ...req.model, maxTokens: 8000 }),
    tools,
    systemPrompt: systemPrompt(draft, req.lookups),
    middleware: [resilience(req.emit, req.signal)],
  });
  const history: BaseMessage[] = req.messages.slice(-12).map((m) => (m.role === "user" ? new HumanMessage(m.content) : new AIMessage(m.content)));
  const res = await agent.invoke({ messages: history }, { recursionLimit: MAX_TOOL_ROUNDS * 2 + 1, signal: req.signal });
  const last = [...res.messages].reverse().find((m) => AIMessage.isInstance(m));
  return { reply: messageText(last).trim(), draft };
}
