import { describe, it, expect, vi, beforeEach } from "vitest";
import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { eq } from "drizzle-orm";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({
  getChatModel: () => fakeModel,
  ProviderConfigError: class extends Error {},
}));

const { runWorkflow, startRun } = await import("@/engine/run");
const { validateGraph } = await import("@/engine/validate");
const { resolveTemplate } = await import("@/engine/template");
const { subscribe } = await import("@/engine/bus");
const { db, schema } = await import("@/db/client");

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
  fakeModel = new ScriptedChatModel([new AIMessage("default reply")]);
});

const stepsOf = (runId: string) =>
  db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId)).all().map((s) => s.nodeId);

describe("template", () => {
  const scope = { input: { text: "hi", n: [1, 2] }, prev: { text: "P" }, nodes: { a: { x: 5 } }, vars: { v: "V" }, run: { id: "r", sessionId: "s" } };
  it("interpolates and returns raw values for sole placeholders", () => {
    expect(resolveTemplate("Say {{input.text}} {{prev}} {{vars.v}}", scope)).toBe("Say hi P V");
    expect(resolveTemplate("{{nodes.a}}", scope)).toEqual({ x: 5 });
    expect(resolveTemplate("{{input.n[1]}}", scope)).toBe(2);
    expect(resolveTemplate("{{missing.path}}!", scope)).toBe("!");
  });
});

describe("validation", () => {
  it("requires exactly one trigger and flags unconditioned loops", () => {
    expect(validateGraph({ nodes: [node("o", "output")], edges: [] }).some((i) => i.level === "error")).toBe(true);
    const loop = validateGraph({
      nodes: [node("t", "trigger"), node("a", "template", { template: "x" }), node("b", "template", { template: "y" })],
      edges: [edge("t", "a"), edge("a", "b"), edge("b", "a")],
    });
    expect(loop.some((i) => i.message.includes("Loop without a Condition"))).toBe(true);
  });
});

describe("compiled workflows", () => {
  it("runs a linear flow and returns the Output value", async () => {
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("tpl", "template", { template: "Hello {{input.name}}" }), node("out", "output", { name: "result", value: "{{prev.text}}" })],
      edges: [edge("t", "tpl"), edge("tpl", "out")],
    });
    const r = await runWorkflow({ workflowId: wf, input: { name: "Ada" } });
    expect(r.status).toBe("succeeded");
    expect(r.output).toBe("Hello Ada");
    expect(stepsOf(r.runId)).toEqual(["t", "tpl", "out"]);
  });

  it("routes a condition to exactly one branch", async () => {
    const graph = {
      nodes: [
        node("t", "trigger"),
        node("c", "condition", { mode: "compare", left: "{{input.text}}", operator: "contains", right: "urgent" }),
        node("yes", "output", { name: "result", value: "escalate" }),
        node("no", "output", { name: "result", value: "normal" }),
      ],
      edges: [edge("t", "c"), edge("c", "yes", "true"), edge("c", "no", "false")],
    };
    const wf = makeWorkflow(agentId, graph);
    const a = await runWorkflow({ workflowId: wf, input: { text: "This is URGENT" } });
    expect(a.output).toBe("escalate");
    expect(stepsOf(a.runId)).not.toContain("no");
    const b = await runWorkflow({ workflowId: wf, input: { text: "fyi" } });
    expect(b.output).toBe("normal");
    expect(stepsOf(b.runId)).not.toContain("yes");
  });

  it("fans out in parallel and joins with merge(all) once", async () => {
    const wf = makeWorkflow(agentId, {
      nodes: [
        node("t", "trigger"),
        node("a", "template", { template: "A" }),
        node("b1", "template", { template: "B1" }),
        node("b2", "template", { template: "{{prev.text}}+B2" }),
        node("m", "merge", { mode: "all" }),
        node("out", "transform", { code: "return prev.items.map(i => i.text).sort().join(',');" }),
      ],
      edges: [edge("t", "a"), edge("t", "b1"), edge("b1", "b2"), edge("a", "m"), edge("b2", "m"), edge("m", "out")],
    });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("succeeded");
    expect(r.output).toBe("A,B1+B2");
    expect(stepsOf(r.runId).filter((id) => id === "m")).toHaveLength(1);
  });

  it("supports loops with a condition exit", async () => {
    const wf = makeWorkflow(agentId, {
      nodes: [
        node("t", "trigger"),
        node("inc", "set_variable", { name: "count", useExpression: true, expression: "(vars.count ?? 0) + 1" }),
        node("c", "condition", { mode: "expression", expression: "vars.count < 3" }),
        node("out", "output", { name: "result", value: "{{vars.count}}" }),
      ],
      edges: [edge("t", "inc"), edge("inc", "c"), edge("c", "inc", "true"), edge("c", "out", "false")],
    });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("succeeded");
    expect(r.output).toBe(3);
  });

  it("fails an endless loop at the recursion limit", async () => {
    const wf = makeWorkflow(
      agentId,
      {
        nodes: [node("t", "trigger"), node("a", "template", { template: "x" }), node("b", "template", { template: "y" })],
        edges: [edge("t", "a"), edge("a", "b"), edge("b", "a")],
      },
      8,
    );
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/recursion/i);
  });

  it("marks the run failed and records the failing step", async () => {
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("bad", "transform", { code: "throw new Error('boom')" })],
      edges: [edge("t", "bad")],
    });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("boom");
    const step = db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, r.runId)).all().find((s) => s.nodeId === "bad");
    expect(step?.status).toBe("failed");
  });

  it("runs an LLM node and streams node events", async () => {
    fakeModel = new ScriptedChatModel([(msgs) => new AIMessage(`echo: ${msgs[msgs.length - 1].content}`)]);
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "Q: {{input.text}}" })],
      edges: [edge("t", "llm")],
    });
    const { runId, done } = startRun({ workflowId: wf, input: { text: "ping" } });
    const types: string[] = [];
    subscribe(runId, (e) => types.push(e.type));
    const r = await done;
    expect(r.output).toEqual({ text: "echo: Q: ping" });
    expect(types).toContain("node_started");
    expect(types).toContain("node_finished");
    expect(types[types.length - 1]).toBe("run_finished");
  });

  it("runs an agent tool loop (calculator)", async () => {
    fakeModel = new ScriptedChatModel([
      new AIMessage({ content: "", tool_calls: [{ id: "call_1", name: "calculator", args: { expression: "sqrt(16) * 10" } }] }),
      (msgs) => new AIMessage(`The answer is ${msgs[msgs.length - 1].content}`),
    ]);
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("ag", "agent", { prompt: "{{input.text}}", tools: ["calculator"] })],
      edges: [edge("t", "ag")],
    });
    const { runId, done } = startRun({ workflowId: wf, input: { text: "what is sqrt(16)*10" } });
    const events: { type: string; nodeId?: string }[] = [];
    subscribe(runId, (e) => events.push(e as { type: string; nodeId?: string }));
    const r = await done;
    expect(r.status).toBe("succeeded");
    expect(events.find((e) => e.type === "tool_started")).toMatchObject({ nodeId: "ag", tool: "calculator" });
    expect(events.some((e) => e.type === "tool_finished")).toBe(true);
    const out = r.output as { text: string; steps: { tool: string; output: string }[] };
    expect(out.text).toBe("The answer is 40");
    expect(out.steps[0]).toMatchObject({ tool: "calculator", output: "40" });
  });

  it("persists conversation memory per session via the checkpointer", async () => {
    fakeModel = new ScriptedChatModel([(msgs) => new AIMessage(`seen ${msgs.filter((m) => HumanMessage.isInstance(m)).length} user msgs`)]);
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("llm", "llm", { prompt: "{{input.text}}", useMemory: true, memoryKey: "chat" })],
      edges: [edge("t", "llm")],
    });
    await runWorkflow({ workflowId: wf, input: { text: "my name is Ada" }, sessionId: "s1" });
    const second = await runWorkflow({ workflowId: wf, input: { text: "what is my name?" }, sessionId: "s1" });
    expect(second.output).toEqual({ text: "seen 2 user msgs" });
    const other = await runWorkflow({ workflowId: wf, input: { text: "hi" }, sessionId: "s2" });
    expect(other.output).toEqual({ text: "seen 1 user msgs" });
  });

  it("calls another workflow as an agent tool", async () => {
    const child = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("out", "output", { name: "result", value: "child got {{input.text}}" })],
      edges: [edge("t", "out")],
    });
    db.update(schema.workflows).set({ name: "Child Flow" }).where(eq(schema.workflows.id, child)).run();
    fakeModel = new ScriptedChatModel([
      new AIMessage({ content: "", tool_calls: [{ id: "c1", name: "workflow_child_flow", args: { input: "hello" } }] }),
      (msgs) => new AIMessage(String(msgs[msgs.length - 1].content)),
    ]);
    const parent = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("ag", "agent", { prompt: "go", tools: ["call_workflow"], workflowIds: [child] })],
      edges: [edge("t", "ag")],
    });
    const r = await runWorkflow({ workflowId: parent });
    expect(r.status).toBe("succeeded");
    expect((r.output as { text: string }).text).toBe("child got hello");
  });
});

describe("calculator", () => {
  it("treats ^ as exponent, not XOR", async () => {
    const { evalMath } = await import("@/lib/sandbox");
    expect(await evalMath("1000*(1+0.05)^10")).toBeCloseTo(1628.89, 2);
    expect(await evalMath("sqrt(16) + PI - PI")).toBe(4);
  });
});
