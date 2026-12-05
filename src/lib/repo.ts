import { and, desc, eq, gte, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { defaultConfig } from "@/engine/nodes/meta";
import type { WorkflowGraph } from "@/engine/types";
import { HttpError, notFound } from "./api";

export function listAgents() {
  return db
    .select({
      id: schema.agents.id,
      name: schema.agents.name,
      description: schema.agents.description,
      defaultProvider: schema.agents.defaultProvider,
      defaultModel: schema.agents.defaultModel,
      updatedAt: schema.agents.updatedAt,
      workflowCount: sql<number>`(select count(*) from workflows w where w.agent_id = ${schema.agents.id})`,
    })
    .from(schema.agents)
    .orderBy(desc(schema.agents.updatedAt))
    .all();
}

export function getAgent(id: string) {
  const agent = db.select().from(schema.agents).where(eq(schema.agents.id, id)).get();
  if (!agent) throw notFound("Agent not found");
  return agent;
}

export function listWorkflows(agentId?: string) {
  const q = db
    .select({
      id: schema.workflows.id,
      agentId: schema.workflows.agentId,
      name: schema.workflows.name,
      description: schema.workflows.description,
      enabled: schema.workflows.enabled,
      updatedAt: schema.workflows.updatedAt,
      graph: schema.workflows.graph,
      lastRunStatus: sql<string | null>`(select status from runs r where r.workflow_id = ${schema.workflows.id} order by started_at desc limit 1)`,
      runCount: sql<number>`(select count(*) from runs r where r.workflow_id = ${schema.workflows.id})`,
    })
    .from(schema.workflows);
  const rows = (agentId ? q.where(eq(schema.workflows.agentId, agentId)) : q).orderBy(desc(schema.workflows.updatedAt)).all();
  return rows.map(({ graph, ...r }) => ({
    ...r,
    nodeCount: graph.nodes.length,
    triggerMode: String(graph.nodes.find((n) => n.type === "trigger")?.data?.config?.mode ?? "manual"),
  }));
}

export function getWorkflow(id: string) {
  const wf = db.select().from(schema.workflows).where(eq(schema.workflows.id, id)).get();
  if (!wf) throw notFound("Workflow not found");
  return wf;
}

export function newWorkflowGraph(): WorkflowGraph {
  const t = `trigger_${nanoid(6)}`;
  const o = `output_${nanoid(6)}`;
  return {
    nodes: [
      { id: t, type: "trigger", position: { x: 0, y: 100 }, data: { config: defaultConfig("trigger") } },
      { id: o, type: "output", position: { x: 400, y: 100 }, data: { config: defaultConfig("output") } },
    ],
    edges: [{ id: `e_${t}_${o}`, source: t, target: o, sourceHandle: null }],
  };
}

export function createWorkflow(agentId: string, name: string, description = "", graph?: WorkflowGraph) {
  getAgent(agentId);
  const id = nanoid();
  db.insert(schema.workflows).values({ id, agentId, name, description, graph: graph ?? newWorkflowGraph() }).run();
  touchAgent(agentId);
  return getWorkflow(id);
}

export function touchAgent(agentId: string) {
  db.update(schema.agents).set({ updatedAt: Date.now() }).where(eq(schema.agents.id, agentId)).run();
}

export function listRuns(workflowId: string, limit = 50) {
  return db
    .select({
      id: schema.runs.id,
      status: schema.runs.status,
      trigger: schema.runs.trigger,
      sessionId: schema.runs.sessionId,
      error: schema.runs.error,
      startedAt: schema.runs.startedAt,
      finishedAt: schema.runs.finishedAt,
      inputTokens: schema.runs.inputTokens,
      outputTokens: schema.runs.outputTokens,
      llmCalls: schema.runs.llmCalls,
      costUsd: schema.runs.costUsd,
      costIncomplete: schema.runs.costIncomplete,
      traced: schema.runs.traced,
      audited: schema.runs.audited,
    })
    .from(schema.runs)
    .where(eq(schema.runs.workflowId, workflowId))
    .orderBy(desc(schema.runs.startedAt))
    .limit(limit)
    .all();
}

export function getRun(id: string) {
  const run = db.select().from(schema.runs).where(eq(schema.runs.id, id)).get();
  if (!run) throw notFound("Run not found");
  const steps = db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, id)).orderBy(schema.runSteps.startedAt).all();
  return { run, steps };
}

/** A run with its trace: spans (traced runs only), sub-workflow runs it started, and the run that started it. */
export function getRunTrace(id: string) {
  const { run, steps } = getRun(id);
  const spans = db.select().from(schema.runSpans).where(eq(schema.runSpans.runId, id)).orderBy(schema.runSpans.startedAt).all();
  const children = db
    .select({
      id: schema.runs.id,
      workflowId: schema.runs.workflowId,
      workflowName: schema.workflows.name,
      parentStepId: schema.runs.parentStepId,
      status: schema.runs.status,
      costUsd: schema.runs.costUsd,
      inputTokens: schema.runs.inputTokens,
      outputTokens: schema.runs.outputTokens,
      startedAt: schema.runs.startedAt,
      finishedAt: schema.runs.finishedAt,
    })
    .from(schema.runs)
    .innerJoin(schema.workflows, eq(schema.workflows.id, schema.runs.workflowId))
    .where(eq(schema.runs.parentRunId, id))
    .orderBy(schema.runs.startedAt)
    .all();
  const parent = run.parentRunId
    ? (db
        .select({ id: schema.runs.id, workflowId: schema.runs.workflowId, workflowName: schema.workflows.name })
        .from(schema.runs)
        .innerJoin(schema.workflows, eq(schema.workflows.id, schema.runs.workflowId))
        .where(eq(schema.runs.id, run.parentRunId))
        .get() ?? null)
    : null;
  return { run, steps, spans, children, parent };
}

/** Totals over a workflow's runs since a time (default: the last 30 days), runs started as a sub-workflow included. */
export function workflowUsage(workflowId: string, since = Date.now() - 30 * 86_400_000) {
  return db
    .select({
      runs: sql<number>`count(*)`,
      failed: sql<number>`sum(case when ${schema.runs.status} = 'failed' then 1 else 0 end)`,
      inputTokens: sql<number>`coalesce(sum(${schema.runs.inputTokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${schema.runs.outputTokens}), 0)`,
      llmCalls: sql<number>`coalesce(sum(${schema.runs.llmCalls}), 0)`,
      costUsd: sql<number>`coalesce(sum(${schema.runs.costUsd}), 0)`,
      costIncomplete: sql<number>`max(${schema.runs.costIncomplete})`,
      avgMs: sql<number | null>`avg(${schema.runs.finishedAt} - ${schema.runs.startedAt})`,
    })
    .from(schema.runs)
    .where(and(eq(schema.runs.workflowId, workflowId), gte(schema.runs.startedAt, since)))
    .get()!;
}

export function listSessions(agentId: string) {
  return db.select().from(schema.sessions).where(eq(schema.sessions.agentId, agentId)).orderBy(desc(schema.sessions.lastUsedAt)).all();
}

export function deleteSession(agentId: string, sessionKey: string) {
  db.delete(schema.sessions)
    .where(and(eq(schema.sessions.agentId, agentId), eq(schema.sessions.id, `${agentId}/${sessionKey}`)))
    .run();
}

export function assert(cond: unknown, status: number, message: string): asserts cond {
  if (!cond) throw new HttpError(status, message);
}
