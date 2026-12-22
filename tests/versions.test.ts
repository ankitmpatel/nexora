import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";
import { diffGraphs, sameGraph, summarizeDiff } from "@/engine/diff";
import { validateGraph } from "@/engine/validate";

const { runWorkflow } = await import("@/engine/run");
const { db, schema } = await import("@/db/client");
const repo = await import("@/lib/repo");
const { HttpError } = await import("@/lib/api");

/** trigger → output "<value>" */
const simple = (value: string): WorkflowGraph => ({
  nodes: [node("t", "trigger"), node("o", "output", { name: "result", value })],
  edges: [edge("t", "o")],
});

const moved = (g: WorkflowGraph, id: string): WorkflowGraph => ({
  ...g,
  nodes: g.nodes.map((n) => (n.id === id ? { ...n, position: { x: n.position.x + 40, y: n.position.y } } : n)),
});

/** The HttpError a call throws, so its status and details can be checked. */
function thrown(fn: () => unknown): InstanceType<typeof HttpError> {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e;
    throw e;
  }
  throw new Error("expected an HttpError");
}

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
});

describe("diffGraphs", () => {
  it("names added, removed and changed steps, and counts connections", () => {
    const before: WorkflowGraph = {
      nodes: [node("t", "trigger"), node("a", "llm", { prompt: "hi" }), node("b", "output")],
      edges: [edge("t", "a"), edge("a", "b")],
    };
    const after: WorkflowGraph = {
      nodes: [node("t", "trigger"), { ...node("a", "llm", { prompt: "hello" }), data: { label: "Greeter", config: { prompt: "hello" } } }, node("c", "output")],
      edges: [edge("t", "a"), edge("a", "c")],
    };
    const d = diffGraphs(before, after);
    expect(d.nodesAdded.map((n) => n.id)).toEqual(["c"]);
    expect(d.nodesRemoved.map((n) => n.id)).toEqual(["b"]);
    expect(d.nodesChanged).toEqual([{ id: "a", type: "llm", label: "Greeter", fields: ["label", "prompt"] }]);
    expect([d.edgesAdded, d.edgesRemoved]).toEqual([1, 1]);
    expect(d.same).toBe(false);
    expect(summarizeDiff(d)).toBe("1 step added, 1 step removed, 1 step changed, 1 connection added, 1 connection removed");
  });

  it("matches edges by what they connect, and treats a move as layout only", () => {
    const g = simple("x");
    const redrawn: WorkflowGraph = { ...moved(g, "o"), edges: [{ ...g.edges[0], id: "a-new-id" }] };
    const d = diffGraphs(g, redrawn);
    expect(d.same).toBe(true);
    expect(d.layoutChanged).toBe(true);
    expect(summarizeDiff(d)).toBe("Layout only");
    expect(sameGraph(g, redrawn)).toBe(false);
    expect(sameGraph(g, { nodes: [...g.nodes].reverse(), edges: g.edges })).toBe(true);
  });

  it("ignores key order in settings", () => {
    const a = simple("x");
    const b: WorkflowGraph = { ...a, nodes: [a.nodes[0], node("o", "output", { value: "x", name: "result" })] };
    expect(sameGraph(a, b)).toBe(true);
  });
});

describe("drafts and versions", () => {
  it("a new workflow is published as version 1, with no draft", () => {
    const wf = repo.getWorkflow(repo.createWorkflow(agentId, "New").id);
    expect(wf.version).toBe(1);
    expect(wf.draftGraph).toBeNull();
    expect(repo.listVersions(wf.id)).toMatchObject([{ version: 1, runCount: 0 }]);
    expect(repo.getVersion(wf.id, 1).graph).toEqual(wf.graph);
  });

  it("saving changes the draft only; runs keep using the published graph", async () => {
    const id = makeWorkflow(agentId, simple("published"));
    const wf = repo.setDraft(id, simple("draft"), 0, "ada@example.com");
    expect(wf.draftRevision).toBe(1);
    expect(wf.draftGraph).toEqual(simple("draft"));
    expect(wf.graph).toEqual(simple("published"));
    expect(wf.version).toBe(1);

    const r = await runWorkflow({ workflowId: id });
    expect(JSON.stringify(r.output)).toContain("published");
    const run = db.select().from(schema.runs).where(eq(schema.runs.id, r.runId)).get()!;
    expect(run.workflowVersion).toBe(1);
    expect(run.isDraft).toBe(false);
  });

  it("refuses a save based on an old revision, and says who changed it", () => {
    const id = makeWorkflow(agentId, simple("v1"));
    repo.setDraft(id, simple("mine"), 0, "ada@example.com");
    const err = thrown(() => repo.setDraft(id, simple("theirs"), 0, "bob@example.com"));
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/ada@example.com/);
    expect(err.details).toMatchObject({ code: "stale_draft", draftRevision: 1, hasDraft: true });
    expect(repo.getWorkflow(id).draftGraph).toEqual(simple("mine"));
  });

  it("a draft equal to the published graph is no draft", () => {
    const id = makeWorkflow(agentId, simple("v1"));
    repo.setDraft(id, simple("changed"), 0, null);
    const wf = repo.setDraft(id, simple("v1"), 1, null);
    expect(wf.draftGraph).toBeNull();
    expect(wf.draftRevision).toBe(2);
    // Moving a step is a change worth keeping, though it changes nothing a run does.
    expect(repo.setDraft(id, moved(simple("v1"), "o"), 2, null).draftGraph).not.toBeNull();
  });

  it("publishing makes the draft live as a new version", async () => {
    const id = makeWorkflow(agentId, simple("v1"));
    repo.setDraft(id, simple("v2"), 0, "ada@example.com");
    const wf = repo.publishDraft(id, { baseRevision: 1, note: "  Say v2  ", by: "ada@example.com" });
    expect(wf).toMatchObject({ version: 2, draftGraph: null, draftRevision: 2 });
    expect(wf.graph).toEqual(simple("v2"));
    expect(repo.getVersion(id, 2)).toMatchObject({ note: "Say v2", publishedBy: "ada@example.com" });

    await runWorkflow({ workflowId: id });
    expect(repo.listVersions(id).map((v) => [v.version, v.runCount])).toEqual([
      [2, 1],
      [1, 0],
    ]);
  });

  it("refuses to publish a stale revision, no draft, or a draft with errors", () => {
    const id = makeWorkflow(agentId, simple("v1"));
    expect(thrown(() => repo.publishDraft(id, { baseRevision: 0, by: null })).details).toMatchObject({ code: "no_draft" });

    repo.setDraft(id, simple("v2"), 0, null);
    expect(thrown(() => repo.publishDraft(id, { baseRevision: 0, by: null })).status).toBe(409);

    const broken: WorkflowGraph = { nodes: [node("o", "output", { name: "result", value: "x" })], edges: [] };
    expect(validateGraph(broken).some((i) => i.level === "error")).toBe(true);
    repo.setDraft(id, broken, 1, null);
    expect(thrown(() => repo.publishDraft(id, { baseRevision: 2, by: null })).status).toBe(422);
    expect(repo.getWorkflow(id)).toMatchObject({ version: 1, graph: simple("v1") });
  });

  it("restoring a version puts it in the draft without changing what runs", () => {
    const id = makeWorkflow(agentId, simple("v1"));
    repo.setDraft(id, simple("v2"), 0, null);
    repo.publishDraft(id, { baseRevision: 1, by: null });

    const wf = repo.restoreVersion(id, 1, 2, "ada@example.com");
    expect(wf.draftGraph).toEqual(simple("v1"));
    expect(wf.graph).toEqual(simple("v2"));
    expect(wf.version).toBe(2);
    // Restoring the published version leaves no draft.
    expect(repo.restoreVersion(id, 2, 3, null).draftGraph).toBeNull();
    expect(thrown(() => repo.restoreVersion(id, 9, 4, null)).status).toBe(404);
  });

  it("discarding drops the draft", () => {
    const id = makeWorkflow(agentId, simple("v1"));
    repo.setDraft(id, simple("v2"), 0, null);
    expect(repo.discardDraft(id, 1, null)).toMatchObject({ draftGraph: null, draftRevision: 2, version: 1 });
  });

  it("a draft run runs the draft, keeps its graph, and names no version", async () => {
    const id = makeWorkflow(agentId, simple("published"));
    repo.setDraft(id, simple("draft"), 0, null);
    const r = await runWorkflow({ workflowId: id, draft: true });
    expect(JSON.stringify(r.output)).toContain("draft");
    const run = db.select().from(schema.runs).where(eq(schema.runs.id, r.runId)).get()!;
    expect(run).toMatchObject({ isDraft: true, workflowVersion: null, graphSnapshot: simple("draft") });
    expect(repo.listVersions(id)[0].runCount).toBe(0);
  });

  it("asking for the draft when there is none runs the published version", async () => {
    const id = makeWorkflow(agentId, simple("published"));
    const r = await runWorkflow({ workflowId: id, draft: true });
    expect(JSON.stringify(r.output)).toContain("published");
    expect(db.select().from(schema.runs).where(eq(schema.runs.id, r.runId)).get()).toMatchObject({ isDraft: false, workflowVersion: 1, graphSnapshot: null });
  });

  it("lists show which workflows have unpublished changes", () => {
    const id = makeWorkflow(agentId, simple("v1"));
    expect(repo.listWorkflows(agentId).find((w) => w.id === id)).toMatchObject({ hasDraft: false, version: 1 });
    repo.setDraft(id, simple("v2"), 0, null);
    expect(repo.listWorkflows(agentId).find((w) => w.id === id)?.hasDraft).toBe(true);
  });

  it("lists count each workflow's own runs and each agent's own workflows", async () => {
    const id = makeWorkflow(agentId, simple("v1"));
    makeWorkflow(agentId, simple("other"));
    await runWorkflow({ workflowId: id });
    await runWorkflow({ workflowId: id });
    expect(repo.listWorkflows(agentId).find((w) => w.id === id)).toMatchObject({ runCount: 2, lastRunStatus: "succeeded" });
    expect(repo.listAgents().find((a) => a.id === agentId)?.workflowCount).toBe(2);
  });

  it("deleting a workflow deletes its versions", () => {
    const id = makeWorkflow(agentId, simple("v1"));
    db.delete(schema.workflows).where(eq(schema.workflows.id, id)).run();
    expect(db.select().from(schema.workflowVersions).where(eq(schema.workflowVersions.workflowId, id)).all()).toEqual([]);
  });
});
