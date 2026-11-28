import { and, desc, eq, sql } from "drizzle-orm";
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
