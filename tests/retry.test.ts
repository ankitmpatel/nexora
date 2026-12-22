import { beforeEach, describe, expect, it, vi } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { eq } from "drizzle-orm";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({ getChatModel: () => fakeModel, ProviderConfigError: class extends Error {} }));

const { runWorkflow, retryRun, retryInfo, rerunRun, RunRetryError } = await import("@/engine/run");
const { verifyAudit } = await import("@/engine/audit");
const { getCheckpointer } = await import("@/lib/llm/checkpointer");
const { db, schema } = await import("@/db/client");
const repo = await import("@/lib/repo");

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
  fakeModel = new ScriptedChatModel([new AIMessage("summary")]);
});

const runOf = (id: string) => db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()!;
const stepsOf = (id: string) => db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, id)).all();
const hasCheckpoint = async (id: string) => !!(await getCheckpointer().getTuple({ configurable: { thread_id: `run:${id}` } }));

/** trigger → llm "sum" → code "fmt" (whose code is given) → output */
function pipeline(code: string): WorkflowGraph {
  return {
    nodes: [
      node("t", "trigger"),
      node("sum", "llm", { prompt: "{{input.text}}" }),
      node("fmt", "transform", { code }),
      node("o", "output", { name: "result", value: "{{prev.line}}" }),
    ],
    edges: [edge("t", "sum"), edge("sum", "fmt"), edge("fmt", "o")],
  };
}

describe("retry from the failed step", () => {
  it("continues the same run without running finished steps again", async () => {
    // The model fails on its first call only: a transient error.
    let calls = 0;
    fakeModel = new ScriptedChatModel([
      () => {
        if (++calls === 1) throw new Error("503 overloaded");
        return new AIMessage("summary");
      },
    ]);
    const graph: WorkflowGraph = {
      nodes: [node("t", "trigger"), node("pre", "transform", { code: "return { n: 1 }" }), node("sum", "llm", { prompt: "go" }), node("o", "output", { name: "result", value: "{{nodes.sum.text}}" })],
      edges: [edge("t", "pre"), edge("pre", "sum"), edge("sum", "o")],
    };
    const wf = makeWorkflow(agentId, graph);
    const first = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    expect(first.status).toBe("failed");
    expect(await hasCheckpoint(first.runId)).toBe(true);
    expect(await retryInfo(runOf(first.runId))).toEqual({ ok: true });

    const outcome = await (await retryRun(first.runId)).done;
    expect(outcome).toMatchObject({ runId: first.runId, status: "succeeded", output: "summary" });
    expect(runOf(first.runId)).toMatchObject({ status: "succeeded", error: null });
    // "pre" ran once; "sum" failed once and then succeeded, in its own step row.
    const steps = stepsOf(first.runId).map((s) => `${s.nodeId}:${s.status}`);
    expect(steps.filter((s) => s.startsWith("pre"))).toEqual(["pre:succeeded"]);
    expect(steps.filter((s) => s.startsWith("sum")).sort()).toEqual(["sum:failed", "sum:succeeded"]);
    // Finished: the checkpoint is gone.
    expect(await hasCheckpoint(first.runId)).toBe(false);
  });

  it("from the editor, picks up a fixed setting without calling the model again", async () => {
    const wf = makeWorkflow(agentId, pipeline("throw new Error('typo in fmt')"));
    const first = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    expect(first.error).toMatch(/typo in fmt/);
    expect(fakeModel.calls).toHaveLength(1);

    // The same graph would fail the same way.
    repo.setDraft(wf, pipeline("return { line: 'ok: ' + prev.text }"), 0, null);
    const outcome = await (await retryRun(first.runId, { from: "editor" })).done;
    expect(outcome).toMatchObject({ status: "succeeded", output: "ok: summary" });
    expect(fakeModel.calls).toHaveLength(1);
    // The run now records the draft it finished on.
    expect(runOf(first.runId)).toMatchObject({ isDraft: true, workflowVersion: null });
  });

  it("refuses to continue on a graph whose steps or connections changed", async () => {
    const wf = makeWorkflow(agentId, pipeline("throw new Error('x')"));
    const first = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    const changed = pipeline("return { line: 'y' }");
    changed.nodes.push(node("extra", "transform", { code: "return 1" }));
    changed.edges.push(edge("fmt", "extra"));
    repo.setDraft(wf, changed, 0, null);
    await expect(retryRun(first.runId, { from: "editor" })).rejects.toThrow(/changed since this run/);
    // Nothing was claimed: the run is still failed and can be retried another way.
    expect(runOf(first.runId).status).toBe("failed");
  });

  it("parallel branches that finished aren't run again", async () => {
    // b fails after one retry 50 ms later, so a (same step, in parallel) has finished by then: its result is
    // kept with the checkpoint and reused. (A branch still going when another fails is run again on retry.)
    const graph: WorkflowGraph = {
      nodes: [node("t", "trigger"), node("a", "llm", { prompt: "a" }), node("b", "transform", { code: "throw new Error('b broke')", retries: 1, retryDelayMs: 50 }), node("m", "merge", { mode: "all" }), node("o", "output", { name: "result", value: "{{nodes.a.text}} {{nodes.b.ok}}" })],
      edges: [edge("t", "a"), edge("t", "b"), edge("a", "m"), edge("b", "m"), edge("m", "o")],
    };
    const wf = makeWorkflow(agentId, graph);
    const first = await runWorkflow({ workflowId: wf });
    expect(first.status).toBe("failed");
    const fixed = structuredClone(graph);
    fixed.nodes[2] = node("b", "transform", { code: "return { ok: 'fine' }" });
    repo.setDraft(wf, fixed, 0, null);
    const outcome = await (await retryRun(first.runId, { from: "editor" })).done;
    expect(outcome).toMatchObject({ status: "succeeded", output: "summary fine" });
    expect(fakeModel.calls).toHaveLength(1);
    expect(stepsOf(first.runId).filter((st) => st.nodeId === "a")).toHaveLength(1);
  });

  it("keeps the audit chain valid across the retry", async () => {
    const wf = makeWorkflow(agentId, pipeline("throw new Error('x')"));
    db.update(schema.workflows).set({ auditEnabled: true }).where(eq(schema.workflows.id, wf)).run();
    const first = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    expect(verifyAudit(first.runId).ok).toBe(true);
    repo.setDraft(wf, pipeline("return { line: 'ok' }"), 0, null);
    await (await retryRun(first.runId, { from: "editor", actor: { type: "user", label: "ada@example.com" } })).done;
    expect(verifyAudit(first.runId).ok).toBe(true);
    const types = db.select({ type: schema.runAudit.type }).from(schema.runAudit).where(eq(schema.runAudit.runId, first.runId)).all().map((e) => e.type);
    expect(types).toContain("run.retried");
    expect(types.at(-1)).toBe("run.finished");
  });

  it("explains why a run can't be retried", async () => {
    const ok = makeWorkflow(agentId, pipeline("return { line: 'fine' }"));
    const done = await runWorkflow({ workflowId: ok, input: { text: "hi" } });
    expect(await retryInfo(runOf(done.runId))).toMatchObject({ ok: false, reason: expect.stringMatching(/Only failed runs/) });
    await expect(retryRun(done.runId)).rejects.toBeInstanceOf(RunRetryError);

    // A failed run from before checkpoints were kept.
    const wf = makeWorkflow(agentId, pipeline("throw new Error('x')"));
    const failed = await runWorkflow({ workflowId: wf, input: { text: "hi" } });
    await getCheckpointer().deleteThread(`run:${failed.runId}`);
    expect(await retryInfo(runOf(failed.runId))).toMatchObject({ ok: false, reason: expect.stringMatching(/Re-run it instead/) });

    // A sub-run: retry the run that started it.
    db.update(schema.runs).set({ parentRunId: done.runId }).where(eq(schema.runs.id, failed.runId)).run();
    expect(await retryInfo(runOf(failed.runId))).toMatchObject({ ok: false, reason: expect.stringMatching(/started by another run/) });
  });

  it("a sub-run that fails doesn't keep a checkpoint", async () => {
    const child = makeWorkflow(agentId, pipeline("throw new Error('child broke')"));
    const parent = makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("rw", "run_workflow", { workflowId: child, input: "{{input}}" })], edges: [edge("t", "rw")] });
    const r = await runWorkflow({ workflowId: parent, input: { text: "hi" } });
    expect(r.status).toBe("failed");
    const kid = db.select().from(schema.runs).where(eq(schema.runs.parentRunId, r.runId)).get()!;
    expect(kid.status).toBe("failed");
    await vi.waitFor(async () => expect(await hasCheckpoint(kid.id)).toBe(false));
    expect(await hasCheckpoint(r.runId)).toBe(true);
  });
});

describe("re-run", () => {
  it("starts a new run with the same input and session", async () => {
    const wf = makeWorkflow(agentId, pipeline("return { line: input.text + '!' }"));
    const first = await runWorkflow({ workflowId: wf, input: { text: "hello" }, sessionId: "s1" });
    const again = rerunRun(first.runId, { actor: { type: "user", label: "ada@example.com" } });
    expect(again.runId).not.toBe(first.runId);
    expect(await again.done).toMatchObject({ status: "succeeded", output: "hello!" });
    expect(runOf(again.runId)).toMatchObject({ input: { text: "hello" }, sessionId: "s1", trigger: "manual", workflowVersion: 1 });
  });

  it("re-runs a draft run on the current draft, unless drafts aren't allowed", async () => {
    const wf = makeWorkflow(agentId, pipeline("return { line: 'published' }"));
    repo.setDraft(wf, pipeline("return { line: 'draft' }"), 0, null);
    const first = await runWorkflow({ workflowId: wf, input: { text: "x" }, draft: true });
    expect(first.output).toBe("draft");
    expect(await rerunRun(first.runId).done).toMatchObject({ output: "draft" });
    expect(await rerunRun(first.runId, { allowDraft: false }).done).toMatchObject({ output: "published" });
  });
});
