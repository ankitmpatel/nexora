import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";

const { db, schema } = await import("@/db/client");
const repo = await import("@/lib/repo");
const { HttpError } = await import("@/lib/api");

const leaf = (): WorkflowGraph => ({ nodes: [node("t", "trigger"), node("o", "output", { name: "r", value: "x" })], edges: [edge("t", "o")] });
/** trigger → <step> → output */
const calling = (type: string, config: Record<string, unknown>): WorkflowGraph => ({
  nodes: [node("t", "trigger"), node("s", type, config), node("o", "output")],
  edges: [edge("t", "s"), edge("s", "o")],
});

/** makeWorkflow returns the id; the tests want the name too. */
const make = (agent: string, graph: WorkflowGraph) => repo.getWorkflow(makeWorkflow(agent, graph));
const exists = (id: string) => !!db.select().from(schema.workflows).where(eq(schema.workflows.id, id)).get();

function refused(id: string, del: (id: string) => void = repo.deleteWorkflow) {
  try {
    del(id);
  } catch (e) {
    if (e instanceof HttpError) return e;
    throw e;
  }
  throw new Error("expected the delete to be refused");
}

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
});

describe("deleteWorkflow", () => {
  it("deletes a workflow no other workflow calls", () => {
    const wf = make(agentId, leaf());
    repo.deleteWorkflow(wf.id);
    expect(exists(wf.id)).toBe(false);
  });

  it.each([
    ["Run workflow", "run_workflow", (id: string) => ({ workflowId: id })],
    ["For each", "for_each", (id: string) => ({ workflowId: id, items: "[]" })],
    ["an Agent's callable workflows", "agent", (id: string) => ({ tools: ["call_workflow"], workflowIds: [id] })],
  ])("refuses while %s uses it, and names the caller", (_label, type, config) => {
    const target = make(agentId, leaf());
    const caller = make(agentId, calling(type, config(target.id)));
    const err = refused(target.id);
    expect(err.status).toBe(409);
    expect(err.message).toContain(`"${caller.name}" in Test agent`);
    expect(err.details).toEqual({ callers: [{ id: caller.id, name: caller.name, agentId, agentName: "Test agent", draftOnly: false }] });
    expect(exists(target.id)).toBe(true);
  });

  it("counts a caller in another agent, and one that only calls it from its draft", () => {
    const target = make(agentId, leaf());
    const elsewhere = make(makeAgent(), calling("run_workflow", { workflowId: target.id }));
    const drafting = make(agentId, leaf());
    repo.setDraft(drafting.id, calling("run_workflow", { workflowId: target.id }), 0, null);
    const callers = refused(target.id).details as { callers: { id: string; draftOnly: boolean }[] };
    expect(callers.callers.map((c) => [c.id, c.draftOnly]).sort()).toEqual([[drafting.id, true], [elsewhere.id, false]].sort());
  });

  it("ignores callable workflows an Agent node keeps while its Call other workflows tool is off", () => {
    const target = make(agentId, leaf());
    make(agentId, calling("agent", { tools: [], workflowIds: [target.id] }));
    repo.deleteWorkflow(target.id);
    expect(exists(target.id)).toBe(false);
  });

  it("lists the callers on each workflow row", () => {
    const target = make(agentId, leaf());
    const caller = make(agentId, calling("run_workflow", { workflowId: target.id }));
    const rows = repo.listWorkflows(agentId);
    expect(rows.find((r) => r.id === target.id)?.usedBy.map((c) => c.id)).toEqual([caller.id]);
    expect(rows.find((r) => r.id === caller.id)?.usedBy).toEqual([]);
  });
});

describe("deleteAgent", () => {
  const agentExists = (id: string) => !!db.select().from(schema.agents).where(eq(schema.agents.id, id)).get();

  it("deletes an agent whose workflows only call each other", () => {
    const target = make(agentId, leaf());
    const caller = make(agentId, calling("run_workflow", { workflowId: target.id }));
    repo.deleteAgent(agentId);
    expect([agentExists(agentId), exists(target.id), exists(caller.id)]).toEqual([false, false, false]);
  });

  it("refuses while another agent's workflow calls one of its workflows, and names both", () => {
    const target = make(agentId, leaf());
    make(agentId, calling("run_workflow", { workflowId: target.id })); // same agent: doesn't block
    const other = makeAgent();
    db.update(schema.agents).set({ name: "Other agent" }).where(eq(schema.agents.id, other)).run();
    const caller = make(other, calling("agent", { tools: ["call_workflow"], workflowIds: [target.id] }));
    const err = refused(agentId, repo.deleteAgent);
    expect(err.status).toBe(409);
    expect(err.message).toContain(target.name);
    expect(err.message).toContain(`"${caller.name}" in Other agent`);
    expect(err.details).toEqual({
      blockers: [{ workflowId: target.id, workflowName: target.name, callers: [{ id: caller.id, name: caller.name, agentId: other, agentName: "Other agent", draftOnly: false }] }],
    });
    expect([agentExists(agentId), exists(target.id)]).toEqual([true, true]);
  });
});
