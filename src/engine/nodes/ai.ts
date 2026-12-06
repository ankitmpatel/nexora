import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { createAgent } from "langchain";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import type { RunnableConfig } from "@langchain/core/runnables";
import { getChatModel, type ModelSpec } from "@/lib/llm/providers";
import { getCheckpointer, memoryThreadId } from "@/lib/llm/checkpointer";
import type { ProviderId } from "../types";
import type { NodeExecContext, NodeExecutor } from "../context";
import { stringify } from "../template";
import { mcpToolsFor } from "@/lib/mcp";
import { buildTools } from "../tools";

export function messageText(m: BaseMessage | undefined): string {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  return m.content
    .map((b) => (typeof b === "string" ? b : b.type === "text" && "text" in b ? String(b.text) : ""))
    .join("");
}

/** Extract: structured output shaped by a JSON Schema (tool calling / native structured output, per provider). */
export const extractNode: NodeExecutor = async (ctx, c) => {
  const schema = c.schema as Record<string, unknown> | undefined;
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || schema.type !== "object" || typeof schema.properties !== "object") {
    throw new Error('The schema must be a JSON Schema object: { "type": "object", "properties": { … } }.');
  }
  const text = stringify(c.text);
  if (!text.trim()) throw new Error("There is no text to extract from.");
  const model = getChatModel(modelSpec(ctx, c));
  const structured = model.withStructuredOutput(schema, { name: "extract" });
  const instructions = stringify(c.instructions).trim();
  const out = await structured.invoke([...(instructions ? [new SystemMessage(instructions)] : []), new HumanMessage(text)], ctx.lc);
  return { output: out };
};

export function modelSpec(ctx: NodeExecContext, c: Record<string, unknown>): ModelSpec {
  return {
    provider: ((c.provider as string) || ctx.run.defaults.provider) as ProviderId,
    model: (c.model as string) || ctx.run.defaults.model,
    temperature: typeof c.temperature === "number" ? c.temperature : undefined,
    maxTokens: typeof c.maxTokens === "number" && c.maxTokens > 0 ? c.maxTokens : undefined,
  };
}

function systemPromptFor(ctx: NodeExecContext, c: Record<string, unknown>) {
  const own = stringify(c.systemPrompt).trim();
  return own || ctx.run.defaults.systemPrompt.trim();
}

function sumUsage(messages: BaseMessage[]) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const m of messages) {
    if (AIMessage.isInstance(m) && m.usage_metadata) {
      inputTokens += m.usage_metadata.input_tokens ?? 0;
      outputTokens += m.usage_metadata.output_tokens ?? 0;
    }
  }
  return { inputTokens, outputTokens };
}

/** Messages produced in this turn: everything after the last human message we sent. */
function newMessages(all: BaseMessage[]): BaseMessage[] {
  for (let i = all.length - 1; i >= 0; i--) if (HumanMessage.isInstance(all[i])) return all.slice(i + 1);
  return all;
}

export function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.search(/[[{]/);
    const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error("Model output is not valid JSON");
  }
}

/**
 * Invoke a nested LangGraph agent as a *root* graph: replace the ambient (parent node) config,
 * which carries LangGraph's internal pregel keys, with only callbacks/tags/metadata.
 * Otherwise the agent is treated as a subgraph and its checkpoints are namespaced per task,
 * which breaks memory across runs. Callbacks still flow, so tokens/tool events stream.
 */
function runAsRoot<T>(lc: RunnableConfig, fn: () => Promise<T>): Promise<T> {
  const clean: RunnableConfig = { callbacks: lc.callbacks, tags: lc.tags, metadata: lc.metadata, signal: lc.signal };
  return AsyncLocalStorageProviderSingleton.runWithConfig(clean, fn, true);
}

function threadConfig(ctx: NodeExecContext, c: Record<string, unknown>) {
  const key = String(c.memoryKey || "main");
  return { thread_id: memoryThreadId(ctx.run.agentId, ctx.run.sessionId, key) };
}

export const llmNode: NodeExecutor = async (ctx, c) => {
  const model = getChatModel(modelSpec(ctx, c));
  let system = systemPromptFor(ctx, c);
  if (c.jsonOutput) system = `${system}\n\nRespond with only a single valid JSON value. No prose, no code fences.`.trim();
  const prompt = stringify(c.prompt);
  if (!prompt.trim()) throw new Error("Prompt is empty");

  let produced: BaseMessage[];
  if (c.useMemory) {
    // A tool-less agent gives us checkpointed message history for free.
    const agent = createAgent({ model, tools: [], systemPrompt: system || undefined, checkpointer: getCheckpointer() });
    const res = await runAsRoot(ctx.lc, () =>
      agent.invoke({ messages: [new HumanMessage(prompt)] }, { ...ctx.lc, configurable: threadConfig(ctx, c) }),
    );
    produced = newMessages(res.messages);
  } else {
    const msgs: BaseMessage[] = system ? [new SystemMessage(system), new HumanMessage(prompt)] : [new HumanMessage(prompt)];
    produced = [await model.invoke(msgs, ctx.lc)];
  }

  const final = produced[produced.length - 1];
  const text = messageText(final);
  const usage = sumUsage(produced);
  const output: Record<string, unknown> = { text };
  if (c.jsonOutput) output.json = parseJsonLoose(text);
  return { output, usage };
};

export const agentNode: NodeExecutor = async (ctx, c) => {
  const model = getChatModel(modelSpec(ctx, c));
  const tools = buildTools({
    tools: (c.tools as string[]) ?? [],
    kbId: c.kbId as string | undefined,
    workflowIds: (c.workflowIds as string[]) ?? [],
    httpAllowlist: c.httpAllowlist as string | undefined,
    emailAllowlist: c.emailAllowlist as string | undefined,
    run: ctx.run,
  });
  const mcpTools = await mcpToolsFor(
    (c.mcpServerIds as string[] | undefined) ?? [],
    String(c.mcpTools ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
  );
  const taken = new Set(tools.map((t) => t.name));
  for (const t of mcpTools) if (!taken.has(t.name)) tools.push(t);
  const prompt = stringify(c.prompt);
  if (!prompt.trim()) throw new Error("Task is empty");
  const maxIterations = Math.max(1, Number(c.maxIterations) || 10);

  const agent = createAgent({
    model,
    tools,
    systemPrompt: systemPromptFor(ctx, c) || undefined,
    checkpointer: c.useMemory ? getCheckpointer() : undefined,
  });

  const res = await runAsRoot(ctx.lc, () =>
    agent.invoke(
      { messages: [new HumanMessage(prompt)] },
      {
        ...ctx.lc,
        configurable: c.useMemory ? threadConfig(ctx, c) : {},
        recursionLimit: maxIterations * 2 + 1,
      },
    ),
  );

  const produced = newMessages(res.messages);
  const steps: { tool: string; input: unknown; output: string }[] = [];
  const pending = new Map<string, { tool: string; input: unknown }>();
  for (const m of produced) {
    if (AIMessage.isInstance(m)) for (const tc of m.tool_calls ?? []) pending.set(tc.id ?? tc.name, { tool: tc.name, input: tc.args });
    if (ToolMessage.isInstance(m)) {
      const call = pending.get(m.tool_call_id);
      steps.push({ tool: call?.tool ?? m.name ?? "tool", input: call?.input, output: messageText(m).slice(0, 4000) });
    }
  }
  const final = [...produced].reverse().find((m) => AIMessage.isInstance(m));
  return { output: { text: messageText(final), steps }, usage: sumUsage(produced) };
};
