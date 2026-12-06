import { describe, it, expect, vi, beforeEach } from "vitest";
import { AIMessage, AIMessageChunk } from "@langchain/core/messages";
import { eq } from "drizzle-orm";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({ getChatModel: () => fakeModel, ProviderConfigError: class extends Error {} }));

const { runWorkflow } = await import("@/engine/run");
const { subscribe } = await import("@/engine/bus");
const { validateGraph } = await import("@/engine/validate");
const { nodeOutputs, errorMode } = await import("@/engine/nodes/meta");
const { kvGet, kvSet, kvSeen, kvIncrement, kvList, agentScope } = await import("@/lib/kv");
const { buildTools } = await import("@/engine/tools");
const { db, schema } = await import("@/db/client");

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
  fakeModel = new ScriptedChatModel([new AIMessage("default reply")]);
});

const fail = (msg: string) => () => {
  throw new Error(msg);
};

describe("retries and error handling", () => {
  it("retries a failing step until it succeeds", async () => {
    fakeModel = new ScriptedChatModel([fail("overloaded"), fail("overloaded"), new AIMessage("third time lucky")]);
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("ask", "llm", { prompt: "hi", retries: 2, retryDelayMs: 1 }), node("o", "output", { name: "x", value: "{{prev.text}}" })],
      edges: [edge("t", "ask"), edge("ask", "o")],
    });
    const warnings: string[] = [];
    const { startRun } = await import("@/engine/run");
    const run = startRun({ workflowId: wf });
    subscribe(run.runId, (e) => e.type === "node_warning" && warnings.push(e.message));
    const r = await run.done;
    expect(r.status).toBe("succeeded");
    expect(r.output).toBe("third time lucky");
    expect(warnings).toEqual([expect.stringMatching(/Attempt 1 failed: overloaded/), expect.stringMatching(/Attempt 2 failed/)]);
  });

  it("goes to the error output after the last retry, and the normal output otherwise", async () => {
    fakeModel = new ScriptedChatModel([fail("down")]);
    const graph = {
      nodes: [
        node("t", "trigger"),
        node("ask", "llm", { prompt: "hi", onError: "route", retries: 1, retryDelayMs: 1 }),
        node("ok", "output", { name: "path", value: "ok" }),
        node("bad", "output", { name: "path", value: "{{prev.error}}" }),
      ],
      // The success connection was drawn before error routing was on, so it has no handle.
      edges: [edge("t", "ask"), edge("ask", "ok"), edge("ask", "bad", "error")],
    };
    expect(validateGraph(graph).filter((i) => i.level === "error")).toEqual([]);
    const wf = makeWorkflow(agentId, graph);
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("succeeded");
    expect(r.output).toBe("down");

    fakeModel = new ScriptedChatModel([new AIMessage("fine")]);
    expect((await runWorkflow({ workflowId: wf })).output).toBe("ok");
  });

  it("keeps old continueOnError graphs working", async () => {
    expect(errorMode({ continueOnError: true })).toBe("continue");
    expect(errorMode({ continueOnError: true, onError: "fail" })).toBe("fail");
    fakeModel = new ScriptedChatModel([fail("nope")]);
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("ask", "llm", { prompt: "hi", continueOnError: true }), node("o", "output", { name: "x", value: "{{prev.error}}" })],
      edges: [edge("t", "ask"), edge("ask", "o")],
    });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.output).toBe("nope");
  });

  it("adds an error output only in route mode", () => {
    expect(nodeOutputs("llm", {})).toEqual(["out"]);
    expect(nodeOutputs("llm", { onError: "route" })).toEqual(["out", "error"]);
    expect(nodeOutputs("condition", { onError: "route" })).toEqual(["true", "false", "error"]);
    expect(nodeOutputs("output", { onError: "route" })).toEqual([]);
  });

  it("does not retry the trigger or a delay", async () => {
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("d", "delay", { seconds: 31 * 86400, retries: 5, onError: "continue" })],
      edges: [edge("t", "d")],
    });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.output).toEqual({ error: expect.stringMatching(/at most 30 days/) });
  });
});

describe("extract", () => {
  it("returns an object shaped by the schema", async () => {
    fakeModel = new ScriptedChatModel([
      // The base withStructuredOutput (used by this fake) wants a chunk; real providers have their own.
      new AIMessageChunk({ content: "", tool_calls: [{ name: "extract", args: { name: "Ada Lovelace", urgent: true }, id: "call_1", type: "tool_call" }] }) as unknown as AIMessage,
    ]);
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("x", "extract", { text: "{{input.text}}" }), node("o", "output", { name: "who", value: "{{prev.name}}" })],
      edges: [edge("t", "x"), edge("x", "o")],
    });
    const r = await runWorkflow({ workflowId: wf, input: { text: "Hi, Ada Lovelace here, it's urgent." } });
    expect(r.status).toBe("succeeded");
    expect(r.output).toBe("Ada Lovelace");
  });

  it("rejects a schema that isn't an object schema", async () => {
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("x", "extract", { text: "hi", schema: { type: "string" } })], edges: [edge("t", "x")] });
    expect((await runWorkflow({ workflowId: wf })).error).toMatch(/JSON Schema object/);
  });
});

describe("data store", () => {
  it("gets, sets, increments, de-duplicates, lists and expires values", () => {
    const scope = `test:${agentId}`;
    expect(kvGet(scope, "a")).toBeUndefined();
    kvSet(scope, "a", { n: 1 });
    expect(kvGet(scope, "a")?.value).toEqual({ n: 1 });
    expect(kvIncrement(scope, "count")).toBe(1);
    expect(kvIncrement(scope, "count", 5)).toBe(6);
    expect(kvSeen(scope, "id:1")).toBe(false);
    expect(kvSeen(scope, "id:1")).toBe(true);
    expect(kvList(scope, "id:").map((e) => e.key)).toEqual(["id:1"]);
    kvSet(scope, "gone", 1, 1);
    db.update(schema.kvStore).set({ expiresAt: Date.now() - 1 }).where(eq(schema.kvStore.key, "gone")).run();
    expect(kvGet(scope, "gone")).toBeUndefined();
    expect(kvSeen(scope, "gone")).toBe(false); // an expired key counts as new
  });

  it("is shared by the agent's workflows, or kept to one workflow", async () => {
    const writer = makeWorkflow(agentId, {
      nodes: [
        node("t", "trigger"),
        node("s", "data_store", { operation: "set", key: "last", value: "{{input}}" }),
        node("w", "data_store", { operation: "increment", key: "runs", scope: "workflow" }),
      ],
      edges: [edge("t", "s"), edge("s", "w")],
    });
    const reader = makeWorkflow(agentId, {
      nodes: [
        node("t", "trigger"),
        node("g", "data_store", { operation: "get", key: "last" }),
        node("w", "data_store", { operation: "get", key: "runs", scope: "workflow" }),
        node("o", "output", { name: "r", value: "{{nodes.g.value.id}}|{{nodes.g.found}}|{{nodes.w.found}}" }),
      ],
      edges: [edge("t", "g"), edge("g", "w"), edge("w", "o")],
    });
    await runWorkflow({ workflowId: writer, input: { id: 7 } });
    const second = await runWorkflow({ workflowId: writer, input: { id: 8 } });
    expect(second.output).toEqual({ key: "runs", value: 2 });
    const r = await runWorkflow({ workflowId: reader });
    expect(r.output).toBe("8|true|false");
  });

  it("gives the agent store tools in its own scope", async () => {
    const [get, set, list] = buildTools({ tools: ["data_store"], run: { agentId } as never });
    expect(await set.invoke({ key: "pref", value: '{"lang":"fr"}' })).toMatch(/Saved/);
    expect(kvGet(agentScope(agentId), "pref")?.value).toEqual({ lang: "fr" });
    expect(await get.invoke({ key: "pref" })).toContain('"lang":"fr"');
    expect(await get.invoke({ key: "nope" })).toMatch(/No value/);
    expect(await list.invoke({})).toContain("pref");
  });
});
