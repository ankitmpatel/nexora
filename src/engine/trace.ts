import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { Serialized } from "@langchain/core/load/serializable";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatGeneration, LLMResult } from "@langchain/core/outputs";
import { and, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { MODEL_METADATA } from "@/lib/llm/models";
import { costOf, priceFor, type ModelPrice, type TokenUsage } from "@/lib/llm/pricing";
import { digest, type AuditLog } from "./audit";
import type { StepUsage } from "./types";

/** Token and cost totals for a step or a run. */
export interface UsageTotals extends TokenUsage {
  llmCalls: number;
  /** USD over the calls whose model has a price. */
  costUsd: number;
  /** Some call's model has no price, so costUsd leaves it out. */
  costIncomplete: boolean;
  /** "provider/model" of each model called. */
  models: string[];
}

export const emptyTotals = (): UsageTotals => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, llmCalls: 0, costUsd: 0, costIncomplete: false, models: [] });

export function addTotals(into: UsageTotals, add: UsageTotals) {
  into.inputTokens += add.inputTokens;
  into.outputTokens += add.outputTokens;
  into.cacheReadTokens += add.cacheReadTokens;
  into.cacheWriteTokens += add.cacheWriteTokens;
  into.llmCalls += add.llmCalls;
  into.costUsd += add.costUsd;
  into.costIncomplete ||= add.costIncomplete;
  for (const m of add.models) if (!into.models.includes(m)) into.models.push(m);
}

/** Cost to show: null when nothing was priced (no LLM calls, or none with a known price). */
export function costValue(t: UsageTotals): number | null {
  if (!t.llmCalls) return null;
  return t.costIncomplete && t.costUsd === 0 ? null : t.costUsd;
}

export function toStepUsage(t: UsageTotals): StepUsage {
  return {
    inputTokens: t.inputTokens,
    outputTokens: t.outputTokens,
    cacheReadTokens: t.cacheReadTokens,
    cacheWriteTokens: t.cacheWriteTokens,
    llmCalls: t.llmCalls,
    costUsd: costValue(t),
    costIncomplete: t.costIncomplete,
  };
}

/** run_steps / runs columns for some totals. */
export function usageColumns(t: UsageTotals) {
  return {
    inputTokens: t.inputTokens,
    outputTokens: t.outputTokens,
    cacheReadTokens: t.cacheReadTokens,
    cacheWriteTokens: t.cacheWriteTokens,
    llmCalls: t.llmCalls,
    costUsd: costValue(t),
    costIncomplete: t.costIncomplete,
  };
}

const MAX_PAYLOAD = 50_000;

function clip(v: unknown, max = MAX_PAYLOAD): unknown {
  try {
    const s = JSON.stringify(v);
    if (s === undefined) return null;
    return s.length > max ? { truncated: true, preview: s.slice(0, max) } : v;
  } catch {
    return String(v);
  }
}

function messageView(m: BaseMessage) {
  const out: Record<string, unknown> = { role: m.getType(), content: m.content };
  if (m.name) out.name = m.name;
  if (AIMessage.isInstance(m) && m.tool_calls?.length) out.toolCalls = m.tool_calls.map((t) => ({ name: t.name, args: t.args, id: t.id }));
  const toolCallId = (m as { tool_call_id?: string }).tool_call_id;
  if (toolCallId) out.toolCallId = toolCallId;
  return out;
}

/** LangChain's own provider names (ls_provider) → ours, for models made outside getChatModel. */
const LS_PROVIDERS: Record<string, string> = { anthropic: "anthropic", openai: "openai", ollama: "ollama" };

/** Token counts from a finished call: usage_metadata first, then the older llmOutput.tokenUsage. */
export function usageFromResult(output: LLMResult): TokenUsage & { reasoningTokens: number } {
  const gen = output.generations?.[0]?.[0] as ChatGeneration | undefined;
  const msg = gen?.message;
  const um = msg && AIMessage.isInstance(msg) ? msg.usage_metadata : undefined;
  if (um) {
    return {
      inputTokens: um.input_tokens ?? 0,
      outputTokens: um.output_tokens ?? 0,
      cacheReadTokens: um.input_token_details?.cache_read ?? 0,
      cacheWriteTokens: um.input_token_details?.cache_creation ?? 0,
      reasoningTokens: um.output_token_details?.reasoning ?? 0,
    };
  }
  const tu = (output.llmOutput as { tokenUsage?: { promptTokens?: number; completionTokens?: number } } | undefined)?.tokenUsage;
  return { inputTokens: tu?.promptTokens ?? 0, outputTokens: tu?.completionTokens ?? 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 };
}

interface OpenSpan {
  id: string;
  stepId: string;
  nodeId?: string;
  kind: "llm" | "tool" | "workflow";
  name: string;
  provider?: string;
  model?: string;
  startedAt: number;
  firstTokenAt?: number;
  input?: unknown;
}

export interface TracerOptions {
  /** Write a run_spans row for every call (the workflow's "Record traces" setting). */
  persistSpans: boolean;
  audit?: AuditLog;
}

/**
 * Collects every LLM and tool call made by one run's nodes. Calls are attributed through the
 * `wf_run` / `wf_step` metadata each node passes down (compile.ts); calls from nested runs, which
 * share the callback chain, carry their own run id and are skipped here.
 *
 * Tokens and cost are always totalled per step and per run. Spans (prompts, responses, timings) are
 * stored only when tracing is on, and an audit event is written per call when auditing is on.
 */
export class RunTracer extends BaseCallbackHandler {
  name = "workflow_run_tracer";
  // Totals must be complete when a node finishes, so handlers run inline rather than in the background.
  awaitHandlers = true;

  private open = new Map<string, OpenSpan>();
  /** LangChain run id → our span id, to nest spans and link tool calls. */
  private spanIds = new Map<string, string>();
  private toolCallSpans = new Map<string, string>();
  private steps = new Map<string, UsageTotals>();
  private prices = new Map<string, ModelPrice | null>();
  readonly run = emptyTotals();

  constructor(
    private runId: string,
    private opts: TracerOptions,
  ) {
    super();
  }

  stepTotals(stepId: string): UsageTotals | undefined {
    return this.steps.get(stepId);
  }

  private stepAcc(stepId: string) {
    let t = this.steps.get(stepId);
    if (!t) this.steps.set(stepId, (t = emptyTotals()));
    return t;
  }

  private mine(metadata?: Record<string, unknown>): { stepId: string; nodeId?: string } | null {
    if (!metadata || metadata.wf_run !== this.runId || typeof metadata.wf_step !== "string") return null;
    return { stepId: metadata.wf_step, nodeId: typeof metadata.wf_node === "string" ? metadata.wf_node : undefined };
  }

  private price(provider: string | undefined, model: string | undefined) {
    if (!provider || !model) return null;
    const key = `${provider}\u0000${model}`;
    if (!this.prices.has(key)) this.prices.set(key, priceFor(provider, model));
    return this.prices.get(key)!;
  }

  private startSpan(lcRunId: string, parentLcRunId: string | undefined, span: OpenSpan) {
    this.open.set(lcRunId, span);
    this.spanIds.set(lcRunId, span.id);
    if (!this.opts.persistSpans) return;
    db.insert(schema.runSpans)
      .values({
        id: span.id,
        runId: this.runId,
        stepId: span.stepId,
        parentSpanId: (parentLcRunId && this.spanIds.get(parentLcRunId)) || null,
        kind: span.kind,
        name: span.name,
        status: "running",
        provider: span.provider ?? null,
        model: span.model ?? null,
        input: clip(span.input),
        startedAt: span.startedAt,
      })
      .run();
  }

  private finishSpan(span: OpenSpan, patch: Partial<typeof schema.runSpans.$inferInsert>) {
    if (!this.opts.persistSpans) return;
    db.update(schema.runSpans)
      .set({ ...patch, firstTokenAt: span.firstTokenAt ?? null, finishedAt: Date.now() })
      .where(eq(schema.runSpans.id, span.id))
      .run();
  }

  // ---- LLM calls ----

  handleChatModelStart(_llm: Serialized, messages: BaseMessage[][], runId: string, parentRunId?: string, extraParams?: Record<string, unknown>, _tags?: string[], metadata?: Record<string, unknown>) {
    const at = this.mine(metadata);
    if (!at) return;
    const provider = (metadata?.[MODEL_METADATA.provider] as string | undefined) ?? LS_PROVIDERS[String(metadata?.ls_provider ?? "")];
    const model = (metadata?.[MODEL_METADATA.model] as string | undefined) ?? (metadata?.ls_model_name as string | undefined);
    const params = (extraParams?.invocation_params ?? {}) as Record<string, unknown>;
    const tools = Array.isArray(params.tools) ? params.tools.map((t: { name?: string; function?: { name?: string } }) => t?.name ?? t?.function?.name).filter(Boolean) : undefined;
    this.startSpan(runId, parentRunId, {
      id: nanoid(),
      ...at,
      kind: "llm",
      name: model ?? "model",
      provider,
      model,
      startedAt: Date.now(),
      input: this.opts.persistSpans ? { messages: (messages[0] ?? []).map(messageView), ...(tools?.length ? { tools } : {}) } : undefined,
    });
  }

  handleLLMNewToken(_token: string, _idx: unknown, runId: string) {
    const span = this.open.get(runId);
    if (span && !span.firstTokenAt) span.firstTokenAt = Date.now();
  }

  handleLLMEnd(output: LLMResult, runId: string) {
    const span = this.open.get(runId);
    if (!span) return;
    this.open.delete(runId);
    const usage = usageFromResult(output);
    const price = this.price(span.provider, span.model);
    const cost = price ? costOf(usage, price) : null;
    const tokens = usage.inputTokens + usage.outputTokens;
    const totals: UsageTotals = {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      llmCalls: 1,
      costUsd: cost ?? 0,
      costIncomplete: cost === null && tokens > 0,
      models: span.provider && span.model ? [`${span.provider}/${span.model}`] : [],
    };
    addTotals(this.stepAcc(span.stepId), totals);
    addTotals(this.run, totals);

    const gen = output.generations?.[0]?.[0] as ChatGeneration | undefined;
    const msg = gen?.message;
    const meta = (msg?.response_metadata ?? {}) as Record<string, unknown>;
    const stopReason = meta.stop_reason ?? meta.finish_reason ?? meta.done_reason;
    this.finishSpan(span, {
      status: "succeeded",
      output: msg ? clip({ ...messageView(msg), ...(stopReason ? { stopReason } : {}) }) : clip(gen?.text ?? null),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      reasoningTokens: usage.reasoningTokens || null,
      costUsd: cost,
    });
    this.opts.audit?.append(
      "llm.call",
      {
        provider: span.provider ?? null,
        model: span.model ?? null,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        costUsd: cost,
        durationMs: Date.now() - span.startedAt,
        response: digest(msg ? messageView(msg) : gen?.text ?? null),
      },
      { stepId: span.stepId, nodeId: span.nodeId },
    );
  }

  handleLLMError(err: Error, runId: string) {
    const span = this.open.get(runId);
    if (!span) return;
    this.open.delete(runId);
    this.finishSpan(span, { status: "failed", error: err?.message ?? String(err) });
    this.opts.audit?.append("llm.error", { provider: span.provider ?? null, model: span.model ?? null, error: err?.message ?? String(err) }, { stepId: span.stepId, nodeId: span.nodeId });
  }

  // ---- tool calls ----

  handleToolStart(tool: Serialized, input: string, runId: string, parentRunId?: string, _tags?: string[], metadata?: Record<string, unknown>, runName?: string, toolCallId?: string) {
    const at = this.mine(metadata);
    if (!at) return;
    let parsed: unknown = input;
    try {
      parsed = JSON.parse(input);
    } catch {
      /* plain string */
    }
    const id = nanoid();
    if (toolCallId) this.toolCallSpans.set(toolCallId, id);
    this.startSpan(runId, parentRunId, { id, ...at, kind: "tool", name: runName ?? tool?.id?.at(-1) ?? "tool", startedAt: Date.now(), input: parsed });
  }

  handleToolEnd(output: unknown, runId: string) {
    const span = this.open.get(runId);
    if (!span) return;
    this.open.delete(runId);
    const content = typeof output === "string" ? output : ((output as { content?: unknown })?.content ?? output);
    this.finishSpan(span, { status: "succeeded", output: clip(content) });
    this.opts.audit?.append("tool.call", { tool: span.name, input: digest(span.input), output: digest(content), durationMs: Date.now() - span.startedAt }, { stepId: span.stepId, nodeId: span.nodeId });
  }

  handleToolError(err: Error, runId: string) {
    const span = this.open.get(runId);
    if (!span) return;
    this.open.delete(runId);
    this.finishSpan(span, { status: "failed", error: err?.message ?? String(err) });
    this.opts.audit?.append("tool.error", { tool: span.name, input: digest(span.input), error: err?.message ?? String(err) }, { stepId: span.stepId, nodeId: span.nodeId });
  }

  // ---- sub-workflow runs ----

  /** A child run started by a step: its totals count toward that step, and the span links to it. */
  /** Seed a step's totals: a resumed step continues counting from what it used before the pause. */
  seedStep(stepId: string, totals: UsageTotals) {
    addTotals(this.stepAcc(stepId), totals);
  }

  startChildRun(stepId: string, child: { runId: string; workflowId: string; name: string; toolCallId?: string; input: unknown }) {
    const startedAt = Date.now();
    if (this.opts.persistSpans) {
      db.insert(schema.runSpans)
        .values({
          id: nanoid(),
          runId: this.runId,
          stepId,
          parentSpanId: (child.toolCallId && this.toolCallSpans.get(child.toolCallId)) || null,
          kind: "workflow",
          name: child.name,
          status: "running",
          input: clip(child.input),
          childRunId: child.runId,
          startedAt,
        })
        .run();
    }
    return (outcome: { status: string; output?: unknown; error?: string; usage: UsageTotals }) => this.finishChildRun(stepId, child.runId, outcome);
  }

  /** A sub-run ended: its cost counts toward the step that started it, and its span closes. Also after a pause and resume. */
  finishChildRun(stepId: string, childRunId: string, outcome: { status: string; output?: unknown; error?: string; usage: UsageTotals }) {
    addTotals(this.stepAcc(stepId), outcome.usage);
    addTotals(this.run, outcome.usage);
    if (this.opts.persistSpans) {
      db.update(schema.runSpans)
        .set({
          status: outcome.status === "succeeded" ? "succeeded" : "failed",
          output: clip(outcome.output ?? null),
          error: outcome.error ?? null,
          inputTokens: outcome.usage.inputTokens,
          outputTokens: outcome.usage.outputTokens,
          cacheReadTokens: outcome.usage.cacheReadTokens,
          cacheWriteTokens: outcome.usage.cacheWriteTokens,
          costUsd: outcome.usage.costIncomplete && !outcome.usage.costUsd ? null : outcome.usage.costUsd,
          finishedAt: Date.now(),
        })
        .where(and(eq(schema.runSpans.runId, this.runId), eq(schema.runSpans.childRunId, childRunId)))
        .run();
    }
  }

  closeOpenSpans(error: string) {
    for (const span of this.open.values()) this.finishSpan(span, { status: "failed", error });
    this.open.clear();
  }
}
