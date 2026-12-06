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
    expect(sent[0].text).toContain(`/runs/${paused.runId}`);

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

  it("refuses to pause inside a sub-workflow", async () => {
    const child = makeWorkflow(agentId, approvalGraph());
    const parent = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("rw", "run_workflow", { workflowId: child })], edges: [edge("t", "rw")] });
    const r = await runWorkflow({ workflowId: parent, input: { text: "hi" } });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/Approval steps only work in a workflow that isn't run by another/);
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
