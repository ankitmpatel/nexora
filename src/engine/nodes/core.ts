import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { runSandboxed } from "@/lib/sandbox";
import { getChatModel } from "@/lib/llm/providers";
import { getCheckpointer, memoryThreadId } from "@/lib/llm/checkpointer";
import { searchKnowledgeBase } from "@/lib/rag/kb";
import { MetadataFilterSchema, type MetadataFilter } from "@/lib/rag/chunkingConfig";
import type { NodeExecContext, NodeExecutor } from "../context";
import { stringify } from "../template";
import { httpRequest } from "../tools/http";
import { agentScope, kvDelete, kvGet, kvIncrement, kvList, kvSeen, kvSet, workflowScope } from "@/lib/kv";
import { messageText, modelSpec } from "./ai";

const sandboxScope = (ctx: NodeExecContext) => ({
  input: ctx.scope.input,
  prev: ctx.scope.prev,
  nodes: ctx.scope.nodes,
  vars: ctx.scope.vars,
});

export const triggerNode: NodeExecutor = async (ctx) => ({ output: ctx.state.input });

export const templateNode: NodeExecutor = async (_ctx, c) => {
  const text = stringify(c.template);
  if (c.format === "json") {
    try {
      return { output: JSON.parse(text) };
    } catch (e) {
      throw new Error(`Template output is not valid JSON: ${(e as Error).message}`);
    }
  }
  return { output: { text } };
};

export const transformNode: NodeExecutor = async (ctx, c) => {
  const { result, logs } = await runSandboxed(String(c.code ?? ""), sandboxScope(ctx), {
    timeoutMs: Number(c.timeoutMs) || 2000,
  });
  return { output: logs.length ? { ...(isPlainObject(result) ? result : { result }), _logs: logs } : result };
};

export const setVariableNode: NodeExecutor = async (ctx, c) => {
  const name = String(c.name ?? "").trim();
  if (!name) throw new Error("Variable name is required");
  let value: unknown = c.value;
  if (c.useExpression) {
    value = (await runSandboxed(`return (${String(c.expression ?? "undefined")});`, sandboxScope(ctx), { timeoutMs: 1000 })).result;
  }
  return { output: { [name]: value }, vars: { [name]: value } };
};

export const mergeNode: NodeExecutor = async (ctx) => {
  const sources = ctx.graph.edges.filter((e) => e.target === ctx.node.id).map((e) => e.source);
  const inputs: Record<string, unknown> = {};
  for (const s of sources) if (s in ctx.state.outputs) inputs[s] = ctx.state.outputs[s];
  return { output: { inputs, items: Object.values(inputs) } };
};

export const outputNode: NodeExecutor = async (_ctx, c) => {
  const name = String(c.name || "result");
  return { output: c.value, results: { [name]: c.value } };
};

export const conditionNode: NodeExecutor = async (ctx, c) => {
  let pass: boolean;
  const mode = c.mode ?? "compare";
  if (mode === "expression") {
    const { result } = await runSandboxed(`return (${String(c.expression ?? "false")});`, sandboxScope(ctx), { timeoutMs: 1000 });
    pass = Boolean(result);
  } else if (mode === "llm") {
    const model = getChatModel({ ...modelSpec(ctx, c), maxTokens: 512 });
    const res = await model.invoke(
      [
        new SystemMessage("Answer the question with exactly one word: yes or no."),
        new HumanMessage(stringify(c.question)),
      ],
      ctx.lc,
    );
    const answer = messageText(res).trim().toLowerCase();
    pass = /^\W*(yes|true)\b/.test(answer);
    return { output: { result: pass, answer }, route: pass ? "true" : "false" };
  } else {
    pass = compare(c.left, String(c.operator ?? "equals"), c.right, Boolean(c.caseSensitive));
  }
  return { output: { result: pass }, route: pass ? "true" : "false" };
};

export function compare(leftRaw: unknown, op: string, rightRaw: unknown, caseSensitive: boolean): boolean {
  const norm = (v: unknown) => {
    const s = stringify(v);
    return caseSensitive ? s : s.toLowerCase();
  };
  const l = norm(leftRaw);
  const r = norm(rightRaw);
  switch (op) {
    case "equals":
      return l.trim() === r.trim();
    case "not_equals":
      return l.trim() !== r.trim();
    case "contains":
      return l.includes(r);
    case "not_contains":
      return !l.includes(r);
    case "gt":
      return Number(l) > Number(r);
    case "lt":
      return Number(l) < Number(r);
    case "is_empty":
      return l.trim() === "" || l === "[]" || l === "{}";
    case "is_not_empty":
      return !(l.trim() === "" || l === "[]" || l === "{}");
    case "regex":
      return new RegExp(stringify(rightRaw), caseSensitive ? "" : "i").test(stringify(leftRaw));
    default:
      throw new Error(`Unknown operator: ${op}`);
  }
}

export const httpNode: NodeExecutor = async (ctx, c) => {
  let headers = c.headers;
  if (typeof headers === "string") headers = headers.trim() ? JSON.parse(headers) : {};
  const res = await httpRequest({
    method: String(c.method ?? "GET"),
    url: stringify(c.url),
    headers: (headers as Record<string, string>) ?? {},
    body: c.body,
    timeoutMs: Number(c.timeoutMs) || 30000,
    signal: ctx.run.signal,
  });
  if (c.failOnError !== false && !res.ok) {
    throw new Error(`HTTP ${res.status}: ${stringify(res.body).slice(0, 500)}`);
  }
  return { output: res };
};

/**
 * The Retrieve node's filter, after templates resolved: an object, or JSON text from an expression.
 * Conditions that came out empty (an unset {{input.plan}}) are dropped, so a filter can be optional.
 */
export function retrieveFilter(raw: unknown): MetadataFilter | undefined {
  let filter = raw;
  if (typeof filter === "string") {
    if (!filter.trim()) return undefined;
    try {
      filter = JSON.parse(filter);
    } catch {
      throw new Error("The metadata filter expression must give an object, or JSON text of one");
    }
  }
  if (filter === undefined || filter === null) return undefined;
  if (typeof filter !== "object" || Array.isArray(filter)) throw new Error("The metadata filter must be an object of key → value");
  const kept = Object.entries(filter as Record<string, unknown>)
    .map(([k, v]) => [k, Array.isArray(v) ? v.filter((x) => x !== undefined && x !== null && x !== "") : v] as const)
    .filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0));
  const parsed = MetadataFilterSchema.safeParse(Object.fromEntries(kept));
  if (!parsed.success) throw new Error("Metadata filter values must be text, numbers, true/false, or lists of those");
  return Object.keys(parsed.data).length ? parsed.data : undefined;
}

export const kbRetrieveNode: NodeExecutor = async (_ctx, c) => {
  if (!c.kbId) throw new Error("Select a knowledge base");
  const query = stringify(c.query);
  const chunks = await searchKnowledgeBase(String(c.kbId), query, Number(c.topK) || 4, retrieveFilter(c.filter));
  const text = chunks.map((h, i) => `[${i + 1}] ${h.document}${h.section ? ` › ${h.section}` : ""}\n${h.content}`).join("\n\n");
  return { output: { text, chunks, query } };
};

export const dataStoreNode: NodeExecutor = async (ctx, c) => {
  const scope = c.scope === "workflow" ? workflowScope(ctx.run.workflowId) : agentScope(ctx.run.agentId);
  const op = String(c.operation ?? "get");
  const ttl = Number(c.ttlSeconds) > 0 ? Number(c.ttlSeconds) : undefined;
  if (op === "list") {
    const items = kvList(scope, stringify(c.prefix)).map(({ key, value }) => ({ key, value }));
    return { output: { items, count: items.length } };
  }
  const key = stringify(c.key).trim();
  if (!key) throw new Error("The key is empty. Check that its {{paths}} resolve.");
  switch (op) {
    case "get": {
      const hit = kvGet(scope, key);
      return { output: { key, value: hit?.value ?? null, found: !!hit } };
    }
    case "set":
      return { output: { key, value: kvSet(scope, key, c.value, ttl).value } };
    case "increment":
      return { output: { key, value: kvIncrement(scope, key, Number(c.by ?? 1) || 0, ttl) } };
    case "seen":
      return { output: { key, seen: kvSeen(scope, key, ttl) } };
    case "delete":
      return { output: { deleted: kvDelete(scope, key) } };
    default:
      throw new Error(`Unknown operation: ${op}`);
  }
};

export const memoryClearNode: NodeExecutor = async (ctx, c) => {
  const threadId = memoryThreadId(ctx.run.agentId, ctx.run.sessionId, String(c.memoryKey || "main"));
  await getCheckpointer().deleteThread(threadId);
  return { output: { cleared: threadId } };
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
