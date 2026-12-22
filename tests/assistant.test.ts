import { describe, it, expect, vi } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { ScriptedChatModel } from "./fakeModel";
import { edge, node } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({ getChatModel: () => fakeModel, ProviderConfigError: class extends Error {} }));

const { Draft } = await import("@/lib/assistant/draft");
const { runAssistant, nodeCatalog, rateLimitDelayMs } = await import("@/lib/assistant");
const { validateGraph } = await import("@/engine/validate");
const { messageText } = await import("@/engine/nodes/ai");

const lookups = { knowledgeBases: [{ id: "kb1", name: "Handbook" }], workflows: [], mcpServers: [] };
const starter = (): WorkflowGraph => ({ nodes: [node("trigger", "trigger"), node("out", "output")], edges: [edge("trigger", "out")] });

/** A linear graph laid out by hand, so the draft is in "edit" (not "build from scratch") mode. */
function linear(): WorkflowGraph {
  const g: WorkflowGraph = {
    nodes: [node("trigger", "trigger"), node("ask", "llm", { prompt: "{{input.text}}" }), node("out", "output")],
    edges: [edge("trigger", "ask"), edge("ask", "out")],
  };
  g.nodes.forEach((n, i) => (n.position = { x: i * 300, y: 100 }));
  return g;
}

let callId = 0;
const call = (name: string, args: Record<string, unknown>) => ({ name, args, id: `c${++callId}`, type: "tool_call" as const });

describe("assistant draft", () => {
  it("checks node types, config keys, and select options", () => {
    const d = new Draft(starter(), { name: "x", description: "" }, lookups);
    expect(() => d.addNode({ type: "nope" })).toThrow(/Unknown node type.*llm/);
    expect(() => d.addNode({ type: "llm", config: { promt: "hi" } })).toThrow(/"promt" is not a llm field.*prompt/);
    expect(() => d.addNode({ type: "http_request", config: { method: "FETCH" } })).toThrow(/one of: GET, POST/);
    expect(() => d.addNode({ type: "llm", id: "Bad Id" })).toThrow(/snake_case/);
    expect(() => d.addNode({ type: "trigger" })).toThrow(/already has a trigger/);
    expect(d.nodes).toHaveLength(2); // nothing half-added
  });

  it("fills defaults, coerces values, and resolves lookups by name", () => {
    const d = new Draft(starter(), { name: "x", description: "" }, lookups);
    const id = d.addNode({ type: "kb_retrieve", config: { kbId: "handbook", topK: "6" } });
    expect(id).toBe("kb_retrieve_1");
    expect(d.node(id).data.config).toMatchObject({ kbId: "kb1", topK: 6, query: "{{input.text}}" });
    expect(() => d.updateNode({ id, config: { kbId: "Missing" } })).toThrow(/Unknown knowledge base "Missing". Available: "Handbook" \(kb1\)/);
    d.updateNode({ id, config: { filter: '{"plan": "pro"}' } });
    expect(d.node(id).data.config.filter).toEqual({ plan: "pro" });
    d.updateNode({ id, config: { filter: "{{input.filter}}" } });
    expect(d.node(id).data.config.filter).toBe("{{input.filter}}");
    expect(() => d.updateNode({ id, config: { filter: ["pro"] } })).toThrow(/object of metadata key → value/);
    d.addNode({ type: "agent", id: "helper", config: { tools: "calculator, http_request", useMemory: "true" } });
    expect(d.node("helper").data.config).toMatchObject({ tools: ["calculator", "http_request"], useMemory: true });
  });

  it("rejects JavaScript inside template placeholders, but not in code fields", () => {
    const d = new Draft(linear(), { name: "x", description: "" }, lookups);
    expect(() => d.updateNode({ id: "ask", config: { prompt: "{{nodes.a?.text ?? nodes.b?.text}}" } })).toThrow(/not a valid placeholder.*transform/);
    expect(() => d.updateNode({ id: "ask", config: { prompt: "Hi {{ foo.bar }}" } })).toThrow(/not a valid placeholder/);
    d.updateNode({ id: "ask", config: { prompt: 'Use {{input.text}}, {{nodes.ask.json.items[0]}} and {{vars["my key"]}}' } });
    d.addNode({ type: "transform", id: "pick", config: { code: "return nodes.a?.text ?? '{{not a template}}';" } });
    expect(d.node("pick").data.config.code).toContain("?.");
  });

  it("requires a branch handle from a condition and never removes the trigger", () => {
    const d = new Draft(starter(), { name: "x", description: "" }, lookups);
    d.addNode({ type: "condition", id: "check", after: "trigger" });
    expect(() => d.addNode({ type: "output", id: "yes", after: "check" })).toThrow(/handle = "true" or "false"/);
    d.addNode({ type: "output", id: "yes", after: "check", afterHandle: "true" });
    expect(d.edges.find((e) => e.target === "yes")?.sourceHandle).toBe("true");
    expect(() => d.connect({ source: "yes", target: "check" })).toThrow(/no outputs/);
    expect(() => d.connect({ source: "check", target: "trigger", handle: "false" })).toThrow(/into the trigger/);
    expect(() => d.deleteNode("trigger")).toThrow(/can't be deleted/);
  });

  it("inserts into an existing layout without moving upstream nodes", () => {
    const d = new Draft(linear(), { name: "x", description: "" }, lookups);
    d.disconnect({ source: "ask", target: "out" });
    d.addNode({ type: "template", id: "polish", after: "ask" });
    d.connect({ source: "polish", target: "out" });
    const pos = Object.fromEntries(d.nodes.map((n) => [n.id, n.position]));
    expect(pos.trigger).toEqual({ x: 0, y: 100 });
    expect(pos.ask).toEqual({ x: 300, y: 100 });
    expect(pos.polish).toEqual({ x: 570, y: 100 });
    expect(pos.out.x).toBeGreaterThanOrEqual(pos.polish.x + 250); // pushed right to make room
  });

  it("describes only non-default config to keep the prompt small", () => {
    const d = new Draft(linear(), { name: "Flow", description: "" }, lookups);
    const g = JSON.parse(d.describe());
    expect(g.nodes.find((n: { id: string }) => n.id === "ask").config).toEqual({ prompt: "{{input.text}}" });
    expect(g.edges).toEqual(["trigger -> ask", "ask -> out"]);
  });

  it("generates the catalog from node metadata", () => {
    const c = nodeCatalog();
    expect(c).toContain("- condition — Condition");
    expect(c).toContain("outputs: true, false");
    expect(c).toMatch(/operator \(select, one of equals\|not_equals/);
  });
});

describe("rate limits", () => {
  it("waits as long as the provider asks, but not for daily quotas", () => {
    const tpm = "429 Rate limit reached for model `openai/gpt-oss-20b` on tokens per minute (TPM): Limit 8000, Used 7987, Requested 3707. Please try again in 27.705s.";
    expect(rateLimitDelayMs(new Error(tpm))).toBe(28_205);
    expect(rateLimitDelayMs(new Error("Rate limit reached. Please try again in 1m2.5s."))).toBe(63_000);
    expect(rateLimitDelayMs(Object.assign(new Error("Too many requests"), { status: 429 }))).toBe(20_500);
    expect(rateLimitDelayMs(new Error("429 Rate limit reached on tokens per day (TPD): Limit 200000"))).toBeUndefined();
    expect(rateLimitDelayMs(new Error("401 Invalid API key"))).toBeUndefined();
  });
});

describe("assistant turn", () => {
  it("builds a workflow through tool calls, recovering from a rejected call", async () => {
    const events: { type: string; ok?: boolean }[] = [];
    const edit = (...operations: Record<string, unknown>[]) => new AIMessage({ content: "", tool_calls: [call("edit_workflow", { operations })] });
    fakeModel = new ScriptedChatModel([
      edit(
        { op: "set_workflow_info", name: "Ticket triage" },
        { op: "update_node", id: "trigger", config: { sampleInput: { text: "My invoice is wrong!" } } },
        { op: "add_node", type: "llm", id: "classify", label: "Classify", config: { prompt: "Is this urgent? {{input.text}}", jsonOutput: true }, after: "trigger" },
        { op: "add_node", type: "condition", id: "is_urgent", after: "classify" },
        { op: "disconnect", source: "trigger", target: "out" },
        // Missing handle: rejected with a message that says how to fix it; the rest still apply.
        { op: "connect", source: "is_urgent", target: "out" },
        { op: "add_node", type: "output", id: "escalate", config: { value: "URGENT: {{input.text}}" }, after: "is_urgent", afterHandle: "true" },
      ),
      edit(
        { op: "connect", source: "is_urgent", target: "out", handle: "false" },
        { op: "update_node", id: "is_urgent", config: { mode: "expression", expression: "nodes.classify.json.urgent === true" } },
      ),
      new AIMessage("Built a triage flow: an LLM classifies the ticket and urgent ones go to a separate output."),
    ]);

    const { reply, draft } = await runAssistant({
      messages: [{ role: "user", content: "Build a ticket triage flow" }],
      graph: starter(),
      name: "Untitled",
      description: "",
      model: { provider: "anthropic", model: "x" },
      lookups,
      emit: (e) => events.push(e),
    });

    expect(reply).toMatch(/^Built a triage flow/);
    expect(draft.name).toBe("Ticket triage");
    expect(validateGraph(draft.graph())).toEqual([]);
    expect(draft.edges.map((e) => `${e.source}${e.sourceHandle ? `[${e.sourceHandle}]` : ""}>${e.target}`).sort()).toEqual(
      ["classify>is_urgent", "is_urgent[false]>out", "is_urgent[true]>escalate", "trigger>classify"].sort(),
    );
    // The model saw the rejection, its fix-it message, and the validation report.
    const firstResult = String(fakeModel.calls[1].at(-1)!.content);
    expect(firstResult).toMatch(/6\. connect: FAILED: .*handle = "true" or "false"/);
    expect(firstResult).toMatch(/7\. add_node: ok, added "escalate"/);
    expect(firstResult).toMatch(/Validation: .*\n?.*warning \(out\): Not connected to the trigger/);
    expect(String(fakeModel.calls[2].at(-1)!.content)).toContain("Validation: no issues");
    expect(events.filter((e) => e.type === "step" && e.ok === false)).toHaveLength(1);
    expect(events.some((e) => e.type === "graph")).toBe(true);
    // Built from a starter graph, so everything is laid out left to right.
    const x = Object.fromEntries(draft.nodes.map((n) => [n.id, n.position.x]));
    expect(x.trigger).toBeLessThan(x.classify);
    expect(x.classify).toBeLessThan(x.is_urgent);
    expect(x.is_urgent).toBeLessThan(x.escalate);
    // The system prompt carries the catalog and the current graph.
    const system = messageText(fakeModel.calls[0][0]);
    expect(system).toContain("Node types and their config fields");
    expect(system).toContain('"Handbook" (kb1)');
  });

  it("resamples when the provider rejects malformed tool-call JSON", async () => {
    const steps: string[] = [];
    fakeModel = new ScriptedChatModel([
      () => {
        throw new Error("400 Failed to parse tool call arguments as JSON");
      },
      new AIMessage({ content: "", tool_calls: [call("edit_workflow", { operations: [{ op: "update_node", id: "ask", label: "Ask" }] })] }),
      new AIMessage("Renamed the LLM node."),
    ]);
    const { reply, draft } = await runAssistant({
      messages: [{ role: "user", content: "Label the LLM node Ask" }],
      graph: linear(),
      name: "Flow",
      description: "",
      model: { provider: "anthropic", model: "x" },
      lookups,
      emit: (e) => e.type === "step" && steps.push(e.text),
    });
    expect(reply).toBe("Renamed the LLM node.");
    expect(draft.node("ask").data.label).toBe("Ask");
    expect(steps[0]).toMatch(/malformed tool call/);
  });

  it("answers questions without changing the graph", async () => {
    fakeModel = new ScriptedChatModel([new AIMessage("It runs one LLM call on the input and returns the text.")]);
    const { reply, draft } = await runAssistant({
      messages: [{ role: "user", content: "What does this do?" }],
      graph: linear(),
      name: "Flow",
      description: "",
      model: { provider: "anthropic", model: "x" },
      lookups,
      emit: () => {},
    });
    expect(reply).toContain("LLM call");
    expect(draft.changed).toBe(false);
  });
});
