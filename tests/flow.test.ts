import { describe, it, expect, vi, beforeEach } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({ getChatModel: () => fakeModel, ProviderConfigError: class extends Error {} }));

const sent: { to: string; subject: string; text: string; html?: string }[] = [];
let smtpConfigured = true;
vi.mock("@/lib/auth/mail", () => ({
  sendMail: async (msg: { to: string; subject: string; text: string; html?: string }) => {
    sent.push(msg);
    return { delivered: smtpConfigured };
  },
}));

const { runWorkflow, startRun } = await import("@/engine/run");
const { cancelRun } = await import("@/engine/bus");
const { validateGraph } = await import("@/engine/validate");
const { nodeOutputs, parseCases } = await import("@/engine/nodes/meta");
const { pickCase } = await import("@/engine/nodes/flow");
const { chatPayload, checkWebhookUrl } = await import("@/engine/nodes/integrations");
const { recipientAllowed, parseRecipients } = await import("@/lib/email");
const { buildTools } = await import("@/engine/tools");
const { Draft } = await import("@/lib/assistant/draft");
const { db, schema } = await import("@/db/client");

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
  fakeModel = new ScriptedChatModel([new AIMessage("default reply")]);
  sent.length = 0;
  smtpConfigured = true;
});

const stepsOf = (runId: string) => db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId)).all();

/** trigger → switch → one template per case (and default) → output */
function switchGraph(config: Record<string, unknown>): WorkflowGraph {
  const handles = [...parseCases(config.cases), "default"];
  return {
    nodes: [
      node("t", "trigger"),
      node("sw", "switch", config),
      ...handles.map((h) => node(`h_${h}`, "output", { name: "route", value: h })),
    ],
    edges: [edge("t", "sw"), ...handles.map((h) => edge("sw", `h_${h}`, h))],
  };
}

describe("switch", () => {
  it("routes by value to the matching case, or default", async () => {
    const wf = makeWorkflow(agentId, switchGraph({ cases: "billing\ntechnical\nsales", value: "{{input.text}}", match: "contains" }));
    expect((await runWorkflow({ workflowId: wf, input: { text: "A TECHNICAL question" } })).output).toBe("technical");
    expect((await runWorkflow({ workflowId: wf, input: { text: "hello" } })).output).toBe("default");
  });

  it("supports regex cases and reports bad ones", async () => {
    const wf = makeWorkflow(agentId, switchGraph({ cases: "^\\d+$\n^[a-z]+$", value: "{{input.text}}", match: "regex" }));
    expect((await runWorkflow({ workflowId: wf, input: { text: "123" } })).output).toBe("^\\d+$");
    const bad = makeWorkflow(agentId, switchGraph({ cases: "([", value: "x", match: "regex" }));
    const r = await runWorkflow({ workflowId: bad });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/not a valid regex/);
  });

  it("asks the LLM to pick a case", async () => {
    fakeModel = new ScriptedChatModel([new AIMessage("Technical.")]);
    const wf = makeWorkflow(agentId, switchGraph({ mode: "llm", cases: "billing\ntechnical", question: "{{input.text}}" }));
    const r = await runWorkflow({ workflowId: wf, input: { text: "my app crashes" } });
    expect(r.output).toBe("technical");
    expect(pickCase("I'd say: billing", ["billing", "technical"])).toBe("billing");
    expect(pickCase("no idea", ["billing"])).toBeUndefined();
  });

  it("derives outputs from the cases and validates connections against them", () => {
    expect(nodeOutputs("switch", { cases: "a\n b \na\n\ndefault" })).toEqual(["a", "b", "default"]);
    const g = switchGraph({ cases: "a\nb" });
    expect(validateGraph(g).filter((i) => i.level === "error")).toEqual([]);
    g.edges.push(edge("sw", "h_a", "gone"));
    expect(validateGraph(g).some((i) => i.message.includes('unknown output "gone"'))).toBe(true);
  });

  it("lets the assistant connect case handles", () => {
    const d = new Draft({ nodes: [node("trigger", "trigger")], edges: [] }, { name: "x", description: "" }, { knowledgeBases: [], workflows: [], mcpServers: [] });
    d.addNode({ id: "route", type: "switch", config: { cases: "yes\nno" }, after: "trigger" });
    d.addNode({ id: "a", type: "output" });
    expect(() => d.connect({ source: "route", target: "a" })).toThrow(/handle = "yes" or "no" or "default"/);
    d.connect({ source: "route", target: "a", handle: "no" });
    expect(d.edges.some((e) => e.source === "route" && e.sourceHandle === "no")).toBe(true);
  });
});

/** A child workflow that multiplies {{input.item}} by 10, failing on 2. */
function childWorkflow() {
  return makeWorkflow(agentId, {
    nodes: [
      node("t", "trigger"),
      node("c", "transform", { code: "if (input.item === 2) throw new Error('bad item'); return input.item * 10;" }),
      node("o", "output", { name: "r", value: "{{prev}}" }),
    ],
    edges: [edge("t", "c"), edge("c", "o")],
  });
}

describe("for each and run workflow", () => {
  it("runs a workflow per item, in order, with limited concurrency", async () => {
    const child = childWorkflow();
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("fe", "for_each", { items: "{{input.list}}", workflowId: child, concurrency: 2, continueOnItemError: true })],
      edges: [edge("t", "fe")],
    });
    const r = await runWorkflow({ workflowId: wf, input: { list: [0, 1, 2, 3, 4] } });
    expect(r.status).toBe("succeeded");
    expect(r.output).toEqual({ results: [0, 10, null, 30, 40], errors: [{ index: 2, error: expect.stringMatching(/bad item/) }], count: 5 });
    const children = db.select().from(schema.runs).where(eq(schema.runs.parentRunId, r.runId)).all();
    expect(children).toHaveLength(5);
    const step = stepsOf(r.runId).find((s) => s.nodeId === "fe")!;
    expect(new Set(children.map((c) => c.parentStepId))).toEqual(new Set([step.id]));
  });

  it("fails on the first bad item unless told to keep going", async () => {
    const child = childWorkflow();
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("fe", "for_each", { items: "[1,2,3]", workflowId: child, concurrency: 1 })],
      edges: [edge("t", "fe")],
    });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/Item 1: .*bad item/);
  });

  it("rejects items that aren't a list", async () => {
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("fe", "for_each", { items: "{{input.text}}", workflowId: childWorkflow() })],
      edges: [edge("t", "fe")],
    });
    const r = await runWorkflow({ workflowId: wf, input: { text: "not json" } });
    expect(r.error).toMatch(/array/);
  });

  it("runs another workflow as a step", async () => {
    const child = childWorkflow();
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("rw", "run_workflow", { workflowId: child, input: '{"item": {{input.n}}}' }), node("o", "output", { name: "x", value: "{{prev}}" })],
      edges: [edge("t", "rw"), edge("rw", "o")],
    });
    const r = await runWorkflow({ workflowId: wf, input: { n: 4 } });
    expect(r.output).toBe(40);
    const step = stepsOf(r.runId).find((s) => s.nodeId === "rw")!;
    const kid = db.select().from(schema.runs).where(eq(schema.runs.parentRunId, r.runId)).get()!;
    expect(kid.parentStepId).toBe(step.id);
  });

  it("refuses to run itself", async () => {
    const id = nanoid();
    db.insert(schema.workflows)
      .values({ id, agentId, name: "self", graph: { nodes: [node("t", "trigger"), node("rw", "run_workflow", { workflowId: id })], edges: [edge("t", "rw")] } })
      .run();
    const r = await runWorkflow({ workflowId: id });
    expect(r.error).toMatch(/can't run itself/);
  });
});

describe("delay", () => {
  it("waits, and stops when the run is cancelled", async () => {
    const short = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("d", "delay", { seconds: 0.05 })], edges: [edge("t", "d")] });
    const r = await runWorkflow({ workflowId: short });
    expect((r.output as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(40);

    const long = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("d", "delay", { seconds: 300 })], edges: [edge("t", "d")] });
    const started = Date.now();
    const run = startRun({ workflowId: long });
    setTimeout(() => cancelRun(run.runId), 50);
    const outcome = await run.done;
    expect(outcome.status).toBe("cancelled");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("refuses waits over 30 days and bad dates", async () => {
    const tooLong = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("d", "delay", { seconds: 31 * 86400 })], edges: [edge("t", "d")] });
    expect((await runWorkflow({ workflowId: tooLong })).error).toMatch(/at most 30 days/);
    const bad = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("d", "delay", { mode: "until", until: "soon" })], edges: [edge("t", "d")] });
    expect((await runWorkflow({ workflowId: bad })).error).toMatch(/not a date/);
  });
});

describe("notifications", () => {
  it("sends email, and fails when SMTP isn't set up", async () => {
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("m", "send_email", { to: "a@example.com; b@example.com", subject: "Hi {{input.name}}", body: "<p>Hello</p>", format: "html" })],
      edges: [edge("t", "m")],
    });
    const r = await runWorkflow({ workflowId: wf, input: { name: "Ada" } });
    expect(r.status).toBe("succeeded");
    expect(sent[0]).toMatchObject({ to: "a@example.com, b@example.com", subject: "Hi Ada", text: "Hello", html: "<p>Hello</p>" });

    smtpConfigured = false;
    const r2 = await runWorkflow({ workflowId: wf, input: { name: "Ada" } });
    expect(r2.error).toMatch(/Email is not set up/);
    expect(() => parseRecipients("nope")).toThrow(/Not an email/);
  });

  it("builds each chat service's payload", () => {
    expect(chatPayload("slack", "hi")).toEqual({ text: "hi" });
    expect((chatPayload("discord", "x".repeat(3000)) as { content: string }).content).toHaveLength(2000);
    expect(JSON.stringify(chatPayload("teams", "hi"))).toContain("AdaptiveCard");
  });

  it("only posts chat messages to the service's own hosts, never the private network", async () => {
    await expect(checkWebhookUrl("slack", "https://evil.example/services/x")).rejects.toThrow(/isn't a Slack webhook URL/);
    await expect(checkWebhookUrl("slack", "http://hooks.slack.com/services/x")).rejects.toThrow(/https/);
    await expect(checkWebhookUrl("discord", "https://discord.com.evil.example/api/webhooks/1")).rejects.toThrow(/isn't a Discord/);
    await expect(checkWebhookUrl("generic", "http://127.0.0.1:8080/hook")).rejects.toThrow(/private network/);
    await expect(checkWebhookUrl("generic", "http://169.254.169.254/latest")).rejects.toThrow(/private/);
    await expect(checkWebhookUrl("generic", "not a url")).rejects.toThrow(/not a valid URL/);
    expect((await checkWebhookUrl("generic", "https://93.184.216.34/hook")).hostname).toBe("93.184.216.34");
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("c", "chat_message", { service: "generic", webhookUrl: "http://10.0.0.7/hook", text: "hi" })], edges: [edge("t", "c")] });
    expect((await runWorkflow({ workflowId: wf })).error).toMatch(/private network/);
  });

  it("limits who the agent's send_email tool can write to", async () => {
    const email = `${nanoid(6).toLowerCase()}@team.example`;
    db.insert(schema.users).values({ id: nanoid(), email, passwordHash: "x" }).run();
    expect(recipientAllowed(email, "")).toBe(true);
    expect(recipientAllowed("stranger@else.example", "")).toBe(false);
    expect(recipientAllowed("x@acme.com", "@acme.com, boss@other.com")).toBe(true);
    expect(recipientAllowed("boss@other.com", "@acme.com, boss@other.com")).toBe(true);
    expect(recipientAllowed("x@evil.com", "@acme.com")).toBe(false);

    const [tool] = buildTools({ tools: ["send_email"], emailAllowlist: "@acme.com", run: {} as never });
    expect(await tool.invoke({ to: "x@evil.com", subject: "s", body: "b" })).toMatch(/not allowed/);
    expect(await tool.invoke({ to: "x@acme.com", subject: "s", body: "b" })).toMatch(/"delivered":true/);
    expect(sent.at(-1)?.to).toBe("x@acme.com");
  });
});
