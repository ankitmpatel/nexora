import { describe, it, expect, vi, beforeEach } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { eq } from "drizzle-orm";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({ getChatModel: () => fakeModel, ProviderConfigError: class extends Error {} }));
const sent: { to: string; subject: string; text: string }[] = [];
vi.mock("@/lib/auth/mail", () => ({
  sendMail: async (msg: { to: string; subject: string; text: string }) => {
    sent.push(msg);
    return { delivered: true };
  },
}));

const { runWorkflow } = await import("@/engine/run");
const { decideApproval, expireApprovals, listApprovals } = await import("@/engine/approvals");
const { verifyAudit } = await import("@/engine/audit");
const { inspectApprovalLink, decideByLink } = await import("@/lib/approvalLinks");
const { db, schema } = await import("@/db/client");

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
  fakeModel = new ScriptedChatModel([new AIMessage("draft reply")]);
  sent.length = 0;
});

/** trigger → llm draft → approval → (approved: output "sent: …" | rejected: output "dropped") */
function approvalGraph(config: Record<string, unknown> = {}): WorkflowGraph {
  return {
    nodes: [
      node("t", "trigger"),
      node("draft", "llm", { prompt: "{{input.text}}" }),
      node("ok", "approval", { message: "Send this? {{prev.text}}", ...config }),
      node("send", "output", { name: "result", value: "sent: {{nodes.draft.text}} ({{nodes.ok.by}}: {{nodes.ok.comment}})" }),
      node("drop", "output", { name: "result", value: "dropped{{nodes.ok.expired}}" }),
    ],
    edges: [edge("t", "draft"), edge("draft", "ok"), edge("ok", "send", "approved"), edge("ok", "drop", "rejected")],
  };
}

const runOf = (id: string) => db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()!;
const stepsOf = (id: string) => db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, id)).all();

describe("approval", () => {
  it("pauses the run, then finishes on the approved branch", async () => {
    const wf = makeWorkflow(agentId, approvalGraph({ notifyEmail: "lead@example.com" }));
    db.update(schema.workflows).set({ auditEnabled: true }).where(eq(schema.workflows.id, wf)).run();
    const paused = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    expect(paused.status).toBe("waiting");
    expect(runOf(paused.runId).status).toBe("waiting");
    expect(verifyAudit(paused.runId).ok).toBe(true);

    const [pending] = listApprovals({ runId: paused.runId });
    expect(pending).toMatchObject({ status: "pending", nodeId: "ok", message: "Send this? draft reply" });
    await vi.waitFor(() => expect(sent[0]?.to).toBe("lead@example.com"));
    expect(sent[0].text).toMatch(/\/approve\/[\w-]+/);

    const r = await decideApproval(pending.id, { approved: true, by: "Ada", comment: "looks good" });
    expect(r.resumed).toBe(true);
    const outcome = await r.done!;
    expect(outcome.status).toBe("succeeded");
    expect(outcome.output).toBe("sent: draft reply (Ada: looks good)");

    // The LLM ran once: resuming doesn't repeat steps before the pause.
    expect(fakeModel.calls).toHaveLength(1);
    // The approval step's row is reused, not duplicated.
    const steps = stepsOf(paused.runId);
    expect(steps.filter((s) => s.nodeId === "ok")).toHaveLength(1);
    expect(steps.every((s) => s.status === "succeeded")).toBe(true);
    expect(runOf(paused.runId).status).toBe("succeeded");
    expect(verifyAudit(paused.runId).ok).toBe(true);
    await expect(decideApproval(pending.id, { approved: false, by: "Bob" })).rejects.toThrow(/already approved/);
  });

  it("takes the rejected branch", async () => {
    const wf = makeWorkflow(agentId, approvalGraph());
    const paused = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    const [pending] = listApprovals({ runId: paused.runId });
    const r = await decideApproval(pending.id, { approved: false, by: "Ada" });
    expect((await r.done!).output).toBe("dropped");
  });

  it("rejects when time runs out", async () => {
    const wf = makeWorkflow(agentId, approvalGraph({ timeoutHours: 1 }));
    const paused = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    expect(await expireApprovals(Date.now() + 30 * 60_000)).toBe(0);
    expect(await expireApprovals(Date.now() + 2 * 3_600_000)).toBe(1);
    await vi.waitFor(() => expect(runOf(paused.runId).status).toBe("succeeded"));
    expect(runOf(paused.runId).output).toBe("droppedtrue");
  });

  it("waits for every parallel approval before resuming", async () => {
    // Merge "any": a Merge "all" can't take inputs straight from branching outputs.
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("a", "approval", { message: "A" }), node("b", "approval", { message: "B" }), node("m", "merge", { mode: "any" }), node("o", "output", { name: "r", value: "{{nodes.a.approved}}/{{nodes.b.approved}}" })],
      edges: [edge("t", "a"), edge("t", "b"), edge("a", "m", "approved"), edge("b", "m", "approved"), edge("m", "o")],
    });
    const paused = await runWorkflow({ workflowId: wf });
    expect(paused.status).toBe("waiting");
    const pending = listApprovals({ runId: paused.runId });
    expect(pending.map((p) => p.message).sort()).toEqual(["A", "B"]);
    const first = await decideApproval(pending[0].id, { approved: true, by: "x" });
    expect(first.resumed).toBe(false);
    const second = await decideApproval(pending[1].id, { approved: true, by: "y" });
    expect(second.resumed).toBe(true);
    const outcome = await second.done!;
    expect(outcome.status).toBe("succeeded");
  });

  it("can be cancelled while waiting", async () => {
    const { cancelWaitingRun } = await import("@/engine/run");
    const wf = makeWorkflow(agentId, approvalGraph());
    db.update(schema.workflows).set({ auditEnabled: true }).where(eq(schema.workflows.id, wf)).run();
    const paused = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    expect(cancelWaitingRun(paused.runId)).toBe(true);
    expect(runOf(paused.runId).status).toBe("cancelled");
    expect(listApprovals({ runId: paused.runId })[0].status).toBe("cancelled");
    expect(verifyAudit(paused.runId).ok).toBe(true);
    expect(cancelWaitingRun(paused.runId)).toBe(false);
  });

  it("resumes from the graph it started with, even if the workflow is edited", async () => {
    const wf = makeWorkflow(agentId, approvalGraph());
    const paused = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    db.update(schema.workflows).set({ graph: { nodes: [node("t", "trigger")], edges: [] } }).where(eq(schema.workflows.id, wf)).run();
    const [pending] = listApprovals({ runId: paused.runId });
    const outcome = await (await decideApproval(pending.id, { approved: true, by: "Ada" })).done!;
    expect(outcome.output).toBe("sent: draft reply (Ada: )");
  });
});

/** Wait until a run reaches one of these statuses (resumes of parents happen in the background). */
const settled = (id: string, status = "succeeded") => vi.waitFor(() => expect(runOf(id).status).toBe(status), { timeout: 5000 });
const childrenOf = (id: string) => db.select().from(schema.runs).where(eq(schema.runs.parentRunId, id)).all();

describe("pausing inside sub-workflows", () => {
  it("Run workflow waits for a sub-run that pauses, then continues with its output", async () => {
    const child = makeWorkflow(agentId, approvalGraph());
    const parent = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("rw", "run_workflow", { workflowId: child, input: "{{input}}" }), node("o", "output", { name: "r", value: "parent got: {{prev}}" })],
      edges: [edge("t", "rw"), edge("rw", "o")],
    });
    const paused = await runWorkflow({ workflowId: parent, input: { text: "hi" } });
    expect(paused.status).toBe("waiting");
    const [sub] = childrenOf(paused.runId);
    expect(sub.status).toBe("waiting");
    expect(stepsOf(paused.runId).find((s) => s.nodeId === "rw")?.status).toBe("waiting");

    const [pending] = listApprovals({ runId: sub.id });
    const r = await decideApproval(pending.id, { approved: true, by: "Ada" });
    expect((await r.done!).status).toBe("succeeded");
    await settled(paused.runId);
    expect(runOf(paused.runId).output).toBe("parent got: sent: draft reply (Ada: )");
    // Still one row for the Run workflow step, and the sub-run's call counted once.
    expect(stepsOf(paused.runId).filter((s) => s.nodeId === "rw")).toHaveLength(1);
    expect(fakeModel.calls).toHaveLength(1);
  });

  it("For each keeps finished items and waits for the ones that paused", async () => {
    const child = makeWorkflow(agentId, {
      nodes: [
        node("t", "trigger"),
        node("sw", "switch", { value: "{{input.item}}", cases: "b" }),
        node("ok", "approval", { message: "Item {{input.item}}?" }),
        node("yes", "output", { name: "r", value: "approved {{input.item}}" }),
        node("no", "output", { name: "r", value: "rejected {{input.item}}" }),
        node("auto", "output", { name: "r", value: "auto {{input.item}}" }),
      ],
      edges: [edge("t", "sw"), edge("sw", "ok", "b"), edge("sw", "auto", "default"), edge("ok", "yes", "approved"), edge("ok", "no", "rejected")],
    });
    const parent = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("fe", "for_each", { workflowId: child, items: '["a","b","c"]', concurrency: 2 })],
      edges: [edge("t", "fe")],
    });
    const paused = await runWorkflow({ workflowId: parent });
    expect(paused.status).toBe("waiting");
    const subs = childrenOf(paused.runId);
    expect(subs.map((s) => s.status).sort()).toEqual(["succeeded", "succeeded", "waiting"]);

    const waiting = subs.find((s) => s.status === "waiting")!;
    const [pending] = listApprovals({ runId: waiting.id });
    expect(pending.message).toBe("Item b?");
    await decideApproval(pending.id, { approved: true, by: "Ada" });
    await settled(paused.runId);
    expect(runOf(paused.runId).output).toEqual({ results: ["auto a", "approved b", "auto c"], errors: [], count: 3 });
  });

  it("an agent's tool can't start a sub-run that would pause", async () => {
    const child = makeWorkflow(agentId, approvalGraph());
    const toolName = `workflow_wf_${child.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`.slice(0, 49);
    fakeModel = new ScriptedChatModel([new AIMessage({ content: "", tool_calls: [{ id: "c1", name: toolName, args: { input: "hi" } }] }), new AIMessage("done")]);
    const parent = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("a", "agent", { prompt: "go", tools: ["call_workflow"], workflowIds: [child] })],
      edges: [edge("t", "a")],
    });
    const r = await runWorkflow({ workflowId: parent });
    expect(r.status).toBe("succeeded");
    const [sub] = childrenOf(r.runId);
    expect(sub.status).toBe("failed");
    expect(sub.error).toMatch(/can't pause/);
  });

  it("a retry after the sub-run failed starts a new sub-run", async () => {
    const child = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("ok", "approval", { message: "go?" }), node("boom", "transform", { code: 'throw new Error("boom")' })],
      edges: [edge("t", "ok"), edge("ok", "boom", "approved")],
    });
    const parent = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("rw", "run_workflow", { workflowId: child, retries: 1, retryDelayMs: 0 })], edges: [edge("t", "rw")] });
    const paused = await runWorkflow({ workflowId: parent });
    const [first] = childrenOf(paused.runId);
    await decideApproval(listApprovals({ runId: first.id })[0].id, { approved: true, by: "Ada" });
    // The first sub-run fails; the retry starts a second one, which pauses at its approval again.
    await vi.waitFor(() => expect(childrenOf(paused.runId)).toHaveLength(2), { timeout: 5000 });
    await settled(paused.runId, "waiting");
    expect(runOf(first.id).status).toBe("failed");
    const second = childrenOf(paused.runId).find((c) => c.id !== first.id)!;
    expect(runOf(second.id).status).toBe("waiting");
  });

  it("cancelling a waiting parent cancels its waiting sub-run", async () => {
    const { cancelWaitingRun } = await import("@/engine/run");
    const child = makeWorkflow(agentId, approvalGraph());
    const parent = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("rw", "run_workflow", { workflowId: child })], edges: [edge("t", "rw")] });
    const paused = await runWorkflow({ workflowId: parent, input: { text: "hi" } });
    const [sub] = childrenOf(paused.runId);
    expect(cancelWaitingRun(paused.runId)).toBe(true);
    expect(runOf(sub.id).status).toBe("cancelled");
    expect(listApprovals({ runId: sub.id })[0].status).toBe("cancelled");
  });
});

describe("long delays", () => {
  it("pause the run and resume when the time comes", async () => {
    const { wakeDueRuns } = await import("@/engine/run");
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("d", "delay", { seconds: 3600 }), node("o", "output", { name: "r", value: "waited" })], edges: [edge("t", "d"), edge("d", "o")] });
    const paused = await runWorkflow({ workflowId: wf });
    expect(paused.status).toBe("waiting");
    const wakeAt = runOf(paused.runId).wakeAt!;
    expect(wakeAt).toBeGreaterThan(Date.now() + 3_500_000);
    expect(await wakeDueRuns(Date.now())).toBe(0);

    // Pretend the hour passed.
    db.update(schema.runs).set({ wakeAt: Date.now() - 1 }).where(eq(schema.runs.id, paused.runId)).run();
    vi.useFakeTimers({ toFake: ["Date"], now: wakeAt + 1000 });
    try {
      expect(await wakeDueRuns()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    await settled(paused.runId);
    expect(runOf(paused.runId).output).toBe("waited");
    const d = stepsOf(paused.runId).find((s) => s.nodeId === "d")!;
    expect((d.output as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(3_600_000);
  });

  it("refuse more than 30 days", async () => {
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("d", "delay", { seconds: 31 * 86400 })], edges: [edge("t", "d")] });
    const r = await runWorkflow({ workflowId: wf });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/at most 30 days/);
  });
});

describe("ask_human", () => {
  const ask = (id: string, question: string) => new AIMessage({ content: "", tool_calls: [{ id, name: "ask_human", args: { question } }] });
  const agentGraph = (config: Record<string, unknown> = {}): WorkflowGraph => ({
    nodes: [node("t", "trigger"), node("a", "agent", { prompt: "Pick a color", tools: ["ask_human"], ...config })],
    edges: [edge("t", "a")],
  });

  it("pauses until someone answers, then the agent carries on with the answer", async () => {
    fakeModel = new ScriptedChatModel([ask("c1", "Which color?"), ask("c2", "Light or dark?"), new AIMessage("dark blue it is")]);
    const wf = makeWorkflow(agentId, agentGraph());
    const paused = await runWorkflow({ workflowId: wf });
    expect(paused.status).toBe("waiting");
    const [q1] = listApprovals({ runId: paused.runId });
    expect(q1).toMatchObject({ kind: "question", message: "Which color?", status: "pending" });
    await expect(decideApproval(q1.id, { answer: "  ", by: "Ada" })).rejects.toThrow(/Type an answer/);

    // The agent asks again: the run pauses a second time, in the same step.
    const again = await (await decideApproval(q1.id, { answer: "blue", by: "Ada" })).done!;
    expect(again.status).toBe("waiting");
    const q2 = listApprovals({ runId: paused.runId, status: "pending" })[0];
    expect(q2.message).toBe("Light or dark?");

    const outcome = await (await decideApproval(q2.id, { answer: "dark", by: "Bob" })).done!;
    expect(outcome.status).toBe("succeeded");
    expect(outcome.output).toMatchObject({ text: "dark blue it is" });
    const toolResults = fakeModel.calls.at(-1)!.filter((m) => m.getType() === "tool").map((m) => m.content);
    expect(toolResults).toEqual(["Ada answered: blue", "Bob answered: dark"]);
    expect(fakeModel.calls).toHaveLength(3);
    expect(stepsOf(paused.runId).filter((s) => s.nodeId === "a")).toHaveLength(1);
  });

  it("closes a question a cancelled run left open in the agent's memory", async () => {
    const { cancelWaitingRun } = await import("@/engine/run");
    fakeModel = new ScriptedChatModel([ask("c1", "Which color?"), new AIMessage("fine")]);
    const wf = makeWorkflow(agentId, agentGraph({ useMemory: true, memoryKey: "colors" }));
    const paused = await runWorkflow({ workflowId: wf, sessionId: "s-colors" });
    expect(paused.status).toBe("waiting");
    cancelWaitingRun(paused.runId);

    const next = await runWorkflow({ workflowId: wf, sessionId: "s-colors" });
    expect(next.status).toBe("succeeded");
    // The open tool call got a result before the new task, so the conversation stays valid.
    const msgs = fakeModel.calls.at(-1)!;
    const closed = msgs.findIndex((m) => m.getType() === "tool" && String(m.content).includes("the run that asked this was stopped"));
    expect(closed).toBeGreaterThan(0);
    expect(msgs.slice(closed + 1).some((m) => m.getType() === "human")).toBe(true);
  });

  it("tells the agent when no one answered in time", async () => {
    fakeModel = new ScriptedChatModel([ask("c1", "Which color?"), new AIMessage("went with red")]);
    const wf = makeWorkflow(agentId, agentGraph({ askTimeoutHours: 1 }));
    const paused = await runWorkflow({ workflowId: wf });
    await expireApprovals(Date.now() + 2 * 3_600_000);
    await settled(paused.runId);
    expect(String(fakeModel.calls.at(-1)!.at(-1)!.content)).toMatch(/No one answered in time/);
  });
});

describe("approval links", () => {
  const tokenIn = (text: string) => decodeURIComponent(text.match(/\/approve\/([\w%-]+)/)![1]);

  it("let each emailed approver decide once, without signing in", async () => {
    const wf = makeWorkflow(agentId, approvalGraph({ notifyEmail: "a@example.com, b@example.com" }));
    await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    const [ta, tb] = sent.map((m) => tokenIn(m.text));
    expect(ta).not.toBe(tb);
    expect(inspectApprovalLink(ta)).toMatchObject({ kind: "approval", state: "pending", email: sent[0].to, message: "Send this? draft reply" });
    expect(inspectApprovalLink("nope")).toBeNull();

    const r = await decideByLink(ta, { approved: true, comment: "ok" });
    expect(r.resumed).toBe(true);
    expect((await r.done!).output).toBe(`sent: draft reply (${sent[0].to} (email link): ok)`);
    await expect(decideByLink(ta, { approved: true })).rejects.toThrow(/already used/);
    expect(inspectApprovalLink(tb)).toMatchObject({ state: "decided", status: "approved" });
    await expect(decideByLink(tb, { approved: false })).rejects.toThrow(/already approved/);
  });

  it("answer questions too, and an empty answer doesn't use up the link", async () => {
    fakeModel = new ScriptedChatModel([new AIMessage({ content: "", tool_calls: [{ id: "c1", name: "ask_human", args: { question: "Budget?" } }] }), new AIMessage("ok")]);
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("a", "agent", { prompt: "plan", tools: ["ask_human"], askEmail: "boss@example.com" })], edges: [edge("t", "a")] });
    const paused = await runWorkflow({ workflowId: wf });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].subject).toMatch(/Question from/);
    const token = tokenIn(sent[0].text);
    expect(inspectApprovalLink(token)).toMatchObject({ kind: "question", message: "Budget?" });
    await expect(decideByLink(token, { answer: "" })).rejects.toThrow(/Type an answer/);
    const r = await decideByLink(token, { answer: "$500" });
    expect((await r.done!).status).toBe("succeeded");
    expect(listApprovals({ runId: paused.runId })[0]).toMatchObject({ status: "answered", answer: "$500", decidedBy: "boss@example.com (email link)" });
  });
});
