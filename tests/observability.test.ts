import { describe, it, expect, vi, beforeEach } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { eq } from "drizzle-orm";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({
  getChatModel: () => fakeModel,
  ProviderConfigError: class extends Error {},
}));

const { runWorkflow } = await import("@/engine/run");
const { verifyAudit, listAudit } = await import("@/engine/audit");
const { costOf, setModelPrice } = await import("@/lib/llm/pricing");
const { getRunTrace } = await import("@/lib/repo");
const { db, schema } = await import("@/db/client");

/** A reply carrying Anthropic-style usage: 1000 input (400 cache reads, 100 cache writes), 200 output. */
const reply = (content: string, extra: Partial<ConstructorParameters<typeof AIMessage>[0] & object> = {}) =>
  new AIMessage({
    content,
    usage_metadata: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200, input_token_details: { cache_read: 400, cache_creation: 100 } },
    ...extra,
  });
// claude-opus-5-5 at $4 in / $20 out / $0.20 cache read / $5 cache write per MTok
const OPUS_CALL_USD = (500 * 4 + 400 * 0.2 + 100 * 5 + 200 * 20) / 1e6;

function model(script: ConstructorParameters<typeof ScriptedChatModel>[0], provider = "anthropic", name = "claude-opus-5-5") {
  const m = new ScriptedChatModel(script);
  // getChatModel tags real models with these; the scripted one needs them set by hand.
  m.metadata = { wf_provider: provider, wf_model: name };
  return m;
}

const setFlags = (id: string, flags: { traceEnabled?: boolean; auditEnabled?: boolean }) => db.update(schema.workflows).set(flags).where(eq(schema.workflows.id, id)).run();
const runRow = (id: string) => db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()!;
const stepRows = (id: string) => db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, id)).all();
const spanRows = (id: string) => db.select().from(schema.runSpans).where(eq(schema.runSpans.runId, id)).all();

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
  fakeModel = model([reply("hello")]);
});

describe("pricing", () => {
  it("charges cache reads and writes at their own rates", () => {
    expect(costOf({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 400, cacheWriteTokens: 100 }, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 })).toBeCloseTo(OPUS_CALL_USD, 10);
  });
  it("falls back to the input price when a model has no cache prices", () => {
    expect(costOf({ inputTokens: 1000, outputTokens: 0, cacheReadTokens: 400, cacheWriteTokens: 0 }, { input: 1, output: 2 })).toBeCloseTo(0.001, 10);
  });
});

describe("tokens and cost", () => {
  it("are recorded per step and per run even with tracing off, but no spans are kept", async () => {
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "hi" })], edges: [edge("t", "llm")] });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("succeeded");
    const step = stepRows(r.runId).find((s) => s.nodeId === "llm")!;
    expect(step).toMatchObject({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 400, cacheWriteTokens: 100, llmCalls: 1, costIncomplete: false, models: ["anthropic/claude-opus-5-5"] });
    expect(step.costUsd).toBeCloseTo(OPUS_CALL_USD, 10);
    const run = runRow(r.runId);
    expect(run).toMatchObject({ inputTokens: 1000, outputTokens: 200, llmCalls: 1, traced: false, audited: false });
    expect(run.costUsd).toBeCloseTo(OPUS_CALL_USD, 10);
    expect(r.usage.llmCalls).toBe(1);
    expect(spanRows(r.runId)).toHaveLength(0);
  });

  it("counts LLM-mode conditions, which don't report usage themselves", async () => {
    fakeModel = model([reply("yes")]);
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("c", "condition", { mode: "llm", question: "ok?" }), node("y", "output", { value: "y" })],
      edges: [edge("t", "c"), edge("c", "y", "true")],
    });
    const r = await runWorkflow({ workflowId: wf });
    expect(stepRows(r.runId).find((s) => s.nodeId === "c")).toMatchObject({ inputTokens: 1000, llmCalls: 1 });
  });

  it("uses a price set in Settings over the built-in one, and flags models with no price", async () => {
    setModelPrice("anthropic", "claude-opus-5-5", { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 });
    try {
      const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "hi" })], edges: [edge("t", "llm")] });
      const r = await runWorkflow({ workflowId: wf });
      expect(runRow(r.runId).costUsd).toBeCloseTo(1200 / 1e6, 10);
    } finally {
      setModelPrice("anthropic", "claude-opus-5-5", { input: null, output: null, cacheRead: null, cacheWrite: null });
    }

    fakeModel = model([reply("hi")], "openai", "some-unpriced-model");
    const wf2 = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "hi" })], edges: [edge("t", "llm")] });
    const r2 = await runWorkflow({ workflowId: wf2 });
    expect(runRow(r2.runId)).toMatchObject({ inputTokens: 1000, costUsd: null, costIncomplete: true });
  });

  it("keeps the tokens of a step that failed after calling the model", async () => {
    fakeModel = model([reply("not json")]);
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "hi", jsonOutput: true })], edges: [edge("t", "llm")] });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("failed");
    expect(stepRows(r.runId).find((s) => s.nodeId === "llm")).toMatchObject({ status: "failed", inputTokens: 1000, llmCalls: 1 });
    expect(runRow(r.runId).llmCalls).toBe(1);
  });
});

describe("traces", () => {
  it("record each LLM and tool call of an agent step", async () => {
    fakeModel = model([reply("", { tool_calls: [{ id: "call_1", name: "calculator", args: { expression: "6*7" } }] }), (msgs) => reply(`It is ${msgs[msgs.length - 1].content}`)]);
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("ag", "agent", { prompt: "what is 6*7", tools: ["calculator"] })], edges: [edge("t", "ag")] });
    setFlags(wf, { traceEnabled: true });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("succeeded");
    expect(runRow(r.runId).traced).toBe(true);

    const step = stepRows(r.runId).find((s) => s.nodeId === "ag")!;
    expect(step).toMatchObject({ llmCalls: 2, inputTokens: 2000, outputTokens: 400 });
    expect(step.costUsd).toBeCloseTo(2 * OPUS_CALL_USD, 10);

    const spans = spanRows(r.runId).sort((a, b) => a.startedAt - b.startedAt || (a.kind === "llm" ? -1 : 1));
    expect(spans.map((s) => s.kind)).toEqual(["llm", "tool", "llm"]);
    expect(spans.every((s) => s.stepId === step.id && s.status === "succeeded" && s.finishedAt)).toBe(true);
    const [first, tool, last] = spans;
    expect(first).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 400 });
    expect((first.input as { messages: { role: string; content: string }[] }).messages.at(-1)).toMatchObject({ role: "human", content: "what is 6*7" });
    expect((first.output as { toolCalls: { name: string }[] }).toolCalls[0].name).toBe("calculator");
    expect(tool).toMatchObject({ name: "calculator", input: { expression: "6*7" }, output: "42" });
    expect(last.output).toMatchObject({ content: "It is 42" });
  });

  it("link a sub-workflow run to the step that called it and roll its cost up", async () => {
    const child = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "child: {{input.text}}" }), node("out", "output", { value: "{{prev.text}}" })],
      edges: [edge("t", "llm"), edge("llm", "out")],
    });
    db.update(schema.workflows).set({ name: "Helper" }).where(eq(schema.workflows.id, child)).run();
    fakeModel = model([reply("", { tool_calls: [{ id: "c1", name: "workflow_helper", args: { input: "x" } }] }), reply("from child"), reply("done")]);
    const parent = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("ag", "agent", { prompt: "go", tools: ["call_workflow"], workflowIds: [child] })], edges: [edge("t", "ag")] });
    setFlags(parent, { traceEnabled: true });
    const r = await runWorkflow({ workflowId: parent });
    expect(r.status).toBe("succeeded");

    const { run, steps, spans, children } = getRunTrace(r.runId);
    const ag = steps.find((s) => s.nodeId === "ag")!;
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({ workflowId: child, workflowName: "Helper", parentStepId: ag.id, status: "succeeded" });
    expect(runRow(children[0].id).actor).toMatchObject({ type: "workflow", id: r.runId });
    // 2 calls in the agent itself + 1 in the child run.
    expect(ag.llmCalls).toBe(3);
    expect(run.llmCalls).toBe(3);
    expect(run.costUsd).toBeCloseTo(3 * OPUS_CALL_USD, 10);

    const sub = spans.find((s) => s.kind === "workflow")!;
    const toolSpan = spans.find((s) => s.kind === "tool")!;
    expect(sub).toMatchObject({ name: "Helper", childRunId: children[0].id, stepId: ag.id, parentSpanId: toolSpan.id, inputTokens: 1000, status: "succeeded" });
    // The child's own calls belong to the child run, not the parent's spans.
    expect(spans.filter((s) => s.kind === "llm")).toHaveLength(2);
  });
});

describe("audit log", () => {
  it("records the actor, the graph that ran and a verifiable hash chain", async () => {
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "hi {{input.name}}" })], edges: [edge("t", "llm")] });
    setFlags(wf, { auditEnabled: true });
    const r = await runWorkflow({ workflowId: wf, input: { name: "Ada" }, actor: { type: "user", id: "u1", label: "ada@example.com", ip: "10.0.0.1" } });
    const run = runRow(r.runId);
    expect(run).toMatchObject({ audited: true, actor: { type: "user", label: "ada@example.com", ip: "10.0.0.1" }, workflowVersion: 1 });
    expect(run.graphSnapshot?.nodes.map((n) => n.id)).toEqual(["t", "llm"]);

    const events = listAudit(r.runId);
    expect(events.map((e) => e.type)).toEqual(["run.started", "step.started", "step.finished", "step.started", "llm.call", "step.finished", "run.finished"]);
    expect(events.at(-1)!.hash).toBe(run.auditHash);
    expect(events.find((e) => e.type === "llm.call")!.data).toMatchObject({ model: "claude-opus-5-5", inputTokens: 1000 });
    expect(verifyAudit(r.runId)).toEqual({ ok: true, events: 7 });

    // Editing an event breaks the chain at that event...
    const llm = events.find((e) => e.type === "llm.call")!;
    db.update(schema.runAudit).set({ data: { ...llm.data, inputTokens: 1 } }).where(eq(schema.runAudit.id, llm.id)).run();
    expect(verifyAudit(r.runId)).toMatchObject({ ok: false, brokenAt: llm.seq });
    db.update(schema.runAudit).set({ data: llm.data }).where(eq(schema.runAudit.id, llm.id)).run();
    expect(verifyAudit(r.runId).ok).toBe(true);

    // ...and dropping the last events is caught by the hash stored on the run.
    db.delete(schema.runAudit).where(eq(schema.runAudit.id, events.at(-1)!.id)).run();
    expect(verifyAudit(r.runId)).toMatchObject({ ok: false, brokenAt: "end" });
  });

  it("leaves IP and user agent off runs that aren't audited", async () => {
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("o", "output", { value: "x" })], edges: [edge("t", "o")] });
    const r = await runWorkflow({ workflowId: wf, actor: { type: "user", id: "u1", label: "a@b.c", ip: "10.0.0.1", userAgent: "curl" } });
    expect(runRow(r.runId).actor).toEqual({ type: "user", id: "u1", label: "a@b.c" });
    expect(listAudit(r.runId)).toHaveLength(0);
  });
});
