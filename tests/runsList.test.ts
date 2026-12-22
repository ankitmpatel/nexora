import { beforeEach, describe, expect, it } from "vitest";
import { nanoid } from "nanoid";
import { eq } from "drizzle-orm";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { Run } from "@/db/schema";

const { db, schema } = await import("@/db/client");
const { listAllRuns, parseRunFilters, runFiltersQuery } = await import("@/lib/runs");

const graph = { nodes: [node("t", "trigger"), node("o", "output")], edges: [edge("t", "o")] };
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

let agent: string;
let wfA: string;
let wfB: string;
let otherAgentWf: string;

function addRun(workflowId: string, values: Partial<Run> = {}) {
  const id = values.id ?? nanoid();
  db.insert(schema.runs)
    .values({ id, workflowId, status: "succeeded", trigger: "manual", startedAt: NOW - HOUR, finishedAt: NOW - HOUR + 500, ...values })
    .run();
  return id;
}

/**
 * The ids listed, counting only this test's workflows: other test files can still be finishing runs in the
 * background (resumes, sub-runs), so the table isn't guaranteed to hold only what this test added.
 */
const mine = (rows: { id: string; workflowId: string }[]) => rows.filter((r) => [wfA, wfB, otherAgentWf].includes(r.workflowId)).map((r) => r.id);
const ids = (f: Record<string, string>, opts: { cursor?: string; limit?: number } = {}) => mine(listAllRuns(parseRunFilters(new URLSearchParams(f)), { ...opts, limit: 200, now: NOW }).runs);

beforeEach(() => {
  // Each test sees only its own runs.
  db.delete(schema.runs).run();
  agent = makeAgent();
  wfA = makeWorkflow(agent, graph);
  wfB = makeWorkflow(agent, graph);
  otherAgentWf = makeWorkflow(makeAgent(), graph);
  // Fixed names: the default ones end in a random id, which a search for "_" or "123" could match.
  for (const [id, name] of [[wfA, "Order sync"], [wfB, "Billing digest"], [otherAgentWf, "Inbox triage"]]) {
    db.update(schema.workflows).set({ name }).where(eq(schema.workflows.id, id)).run();
  }
});

describe("listAllRuns", () => {
  it("lists every workflow's runs newest first, with workflow and agent names", () => {
    const old = addRun(wfA, { startedAt: NOW - 3 * HOUR });
    const mid = addRun(wfB, { startedAt: NOW - 2 * HOUR });
    const recent = addRun(otherAgentWf, { startedAt: NOW - HOUR });
    const { runs } = listAllRuns(parseRunFilters(new URLSearchParams()), { now: NOW });
    expect(mine(runs)).toEqual([recent, mid, old]);
    expect(runs.find((r) => r.id === mid)).toMatchObject({ workflowId: wfB, workflowName: "Billing digest", agentId: agent, agentName: "Test agent" });
  });

  it("filters by status, trigger, workflow, agent and period", () => {
    const failed = addRun(wfA, { status: "failed", error: "boom" });
    const cron = addRun(wfB, { trigger: "cron" });
    const other = addRun(otherAgentWf);
    const old = addRun(wfA, { startedAt: NOW - 10 * 86_400_000 });
    expect(ids({ status: "failed" })).toEqual([failed]);
    expect(ids({ trigger: "cron" })).toEqual([cron]);
    expect(ids({ workflow: wfB })).toEqual([cron]);
    expect(new Set(ids({ agent }))).toEqual(new Set([failed, cron, old]));
    expect(ids({ period: "7d" })).not.toContain(old);
    expect(ids({ period: "7d" })).toContain(other);
  });

  it("counts each status over the other filters, so the tabs stay put when one is picked", () => {
    addRun(wfA, { status: "failed" });
    addRun(wfA, { status: "failed" });
    addRun(wfA, { status: "running", finishedAt: null });
    addRun(wfB, { status: "failed", trigger: "cron" });
    const { counts } = listAllRuns(parseRunFilters(new URLSearchParams({ status: "failed", workflow: wfA })), { now: NOW });
    expect(counts).toMatchObject({ failed: 2, running: 1, succeeded: 0, waiting: 0 });
  });

  it("hides sub-runs unless asked for", () => {
    const parent = addRun(wfA, { trigger: "manual" });
    const child = addRun(wfB, { trigger: "workflow", parentRunId: parent, startedAt: NOW - HOUR + 10 });
    expect(ids({})).toEqual([parent]);
    expect(ids({ sub: "1" })).toEqual([child, parent]);
    expect(listAllRuns(parseRunFilters(new URLSearchParams({ agent })), { now: NOW }).counts.succeeded).toBe(1);
  });

  it("searches run id prefixes, workflow names and errors, taking % and _ literally", () => {
    const byId = addRun(wfA, { id: "abc123xyz" });
    const byError = addRun(wfA, { status: "failed", error: "Rate limit: 100% used" });
    const byName = addRun(wfB);
    expect(ids({ q: "abc1" })).toEqual([byId]);
    expect(ids({ q: "123" })).toEqual([]);
    expect(ids({ q: "100%" })).toEqual([byError]);
    expect(ids({ q: "%" })).toEqual([byError]);
    expect(ids({ q: "_" })).toEqual([]);
    expect(ids({ q: "billing" })).toEqual([byName]);
  });

  it("pages with a cursor, without skipping runs that started in the same millisecond", () => {
    const made = Array.from({ length: 5 }, (_, i) => addRun(wfA, { id: `run${i}`, startedAt: NOW - HOUR }));
    const all: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 5; i++) {
      const page = listAllRuns(parseRunFilters(new URLSearchParams({ workflow: wfA })), { cursor, limit: 2, now: NOW });
      all.push(...page.runs.map((r) => r.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(all).toEqual([...made].sort().reverse());
    expect(all.length).toBe(5);
  });
});

describe("run filters in the URL", () => {
  it("round-trip, leave out defaults, and drop what they don't know", () => {
    const f = parseRunFilters(new URLSearchParams("status=failed&trigger=cron&period=7d&q=%20boom%20&sub=1&agent=a1&workflow=w1"));
    expect(f).toEqual({ status: "failed", trigger: "cron", period: "7d", q: "boom", subRuns: true, agentId: "a1", workflowId: "w1" });
    expect(parseRunFilters(new URLSearchParams(runFiltersQuery(f)))).toEqual(f);
    expect(runFiltersQuery(parseRunFilters(new URLSearchParams("status=nope&period=forever&sub=yes")))).toBe("");
  });
});
