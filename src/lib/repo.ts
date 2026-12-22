import { and, desc, eq, gte, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { NODE_META_MAP, defaultConfig, isFieldVisible } from "@/engine/nodes/meta";
import type { WorkflowGraph } from "@/engine/types";
import { sameGraph } from "@/engine/diff";
import { validateGraph } from "@/engine/validate";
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
      workflowCount: sql<number>`(select count(*) from workflows w where w.agent_id = agents.id)`,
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

/** The workflows a graph runs: Run workflow and For each nodes, and an Agent node's callable workflows (when that tool is on). */
function calledWorkflowIds(graph: WorkflowGraph | null | undefined): Set<string> {
  const ids = new Set<string>();
  for (const node of graph?.nodes ?? []) {
    const meta = NODE_META_MAP[node.type];
    const config = node.data?.config ?? {};
    for (const f of meta?.fields ?? []) {
      if ((f.kind !== "workflow" && f.kind !== "workflows") || !isFieldVisible(f, config, meta)) continue;
      for (const v of ([] as unknown[]).concat(config[f.key] ?? [])) if (typeof v === "string" && v.trim()) ids.add(v.trim());
    }
  }
  return ids;
}

export interface WorkflowCaller {
  id: string;
  name: string;
  agentId: string;
  /** Every agent starts with a "Main workflow", so callers are told apart by their agent. */
  agentName: string;
  /** Only the unpublished draft calls it; the published version doesn't. */
  draftOnly: boolean;
}

/** For every workflow some other workflow calls, in its published graph or its draft: the workflows that call it. */
export function workflowCallers(): Map<string, WorkflowCaller[]> {
  const rows = db
    .select({
      id: schema.workflows.id,
      name: schema.workflows.name,
      agentId: schema.workflows.agentId,
      agentName: schema.agents.name,
      graph: schema.workflows.graph,
      draftGraph: schema.workflows.draftGraph,
    })
    .from(schema.workflows)
    .innerJoin(schema.agents, eq(schema.agents.id, schema.workflows.agentId))
    .all();
  const callers = new Map<string, WorkflowCaller[]>();
  for (const wf of rows) {
    const published = calledWorkflowIds(wf.graph);
    const drafted = calledWorkflowIds(wf.draftGraph);
    for (const target of new Set([...published, ...drafted])) {
      if (target === wf.id) continue;
      const list = callers.get(target) ?? [];
      list.push({ id: wf.id, name: wf.name, agentId: wf.agentId, agentName: wf.agentName, draftOnly: !published.has(target) });
      callers.set(target, list);
    }
  }
  return callers;
}

/** Delete a workflow, its versions and its runs. Refused (409) while another workflow still calls it. */
export function deleteWorkflow(id: string) {
  getWorkflow(id);
  const callers = workflowCallers().get(id) ?? [];
  if (callers.length) {
    const names = callers.map((c) => `"${c.name}" in ${c.agentName}${c.draftOnly ? " (draft)" : ""}`).join(", ");
    throw new HttpError(409, `This workflow is used by ${names}. Remove it from ${callers.length === 1 ? "that workflow" : "those workflows"} first.`, { callers });
  }
  db.delete(schema.workflows).where(eq(schema.workflows.id, id)).run();
}

export interface AgentDeleteBlocker {
  /** One of the agent's workflows… */
  workflowId: string;
  workflowName: string;
  /** …and the workflows of other agents that call it. */
  callers: WorkflowCaller[];
}

/** Delete an agent with its workflows, runs and sessions. Refused (409) while another agent's workflow calls one of its workflows. */
export function deleteAgent(id: string) {
  getAgent(id);
  const callers = workflowCallers();
  const blockers: AgentDeleteBlocker[] = [];
  for (const wf of db.select({ id: schema.workflows.id, name: schema.workflows.name }).from(schema.workflows).where(eq(schema.workflows.agentId, id)).all()) {
    // Calls between the agent's own workflows don't count: they're deleted together.
    const outside = (callers.get(wf.id) ?? []).filter((c) => c.agentId !== id);
    if (outside.length) blockers.push({ workflowId: wf.id, workflowName: wf.name, callers: outside });
  }
  if (blockers.length) {
    const names = blockers.map((b) => `"${b.workflowName}" (used by ${b.callers.map((c) => `"${c.name}" in ${c.agentName}`).join(", ")})`).join(", ");
    throw new HttpError(409, `Workflows of other agents use ${names}. Remove ${blockers.length === 1 ? "it" : "them"} from those workflows first.`, { blockers });
  }
  db.delete(schema.agents).where(eq(schema.agents.id, id)).run();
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
      version: schema.workflows.version,
      hasDraft: sql<number>`(workflows.draft_graph_json is not null)`,
      graph: schema.workflows.graph,
      lastRunStatus: sql<string | null>`(select status from runs r where r.workflow_id = workflows.id order by started_at desc limit 1)`,
      runCount: sql<number>`(select count(*) from runs r where r.workflow_id = workflows.id)`,
    })
    .from(schema.workflows);
  const rows = (agentId ? q.where(eq(schema.workflows.agentId, agentId)) : q).orderBy(desc(schema.workflows.updatedAt)).all();
  const callers = workflowCallers();
  return rows.map(({ graph, hasDraft, ...r }) => ({
    ...r,
    hasDraft: !!hasDraft,
    usedBy: callers.get(r.id) ?? [],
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

/** Insert a workflow, published as version 1 (a row in workflow_versions keeps that graph). */
export function insertWorkflow(values: { id?: string; agentId: string; name: string; description?: string; graph: WorkflowGraph; recursionLimit?: number }) {
  const id = values.id ?? nanoid();
  db.transaction((tx) => {
    tx.insert(schema.workflows)
      .values({ ...values, id, version: 1 })
      .run();
    tx.insert(schema.workflowVersions).values({ id: nanoid(), workflowId: id, version: 1, graph: values.graph }).run();
  });
  return id;
}

export function createWorkflow(agentId: string, name: string, description = "", graph?: WorkflowGraph) {
  getAgent(agentId);
  const id = insertWorkflow({ agentId, name, description, graph: graph ?? newWorkflowGraph() });
  touchAgent(agentId);
  return getWorkflow(id);
}

// ---- drafts and versions ----
//
// `workflows.graph` is the published graph: triggers, the run API and sub-workflow calls only ever use it.
// The editor works on `draftGraph` (null = no unpublished changes). Every change to the draft names the
// `draftRevision` it was based on, so two editors can't silently overwrite each other.

type Workflow = typeof schema.workflows.$inferSelect;

/** What the editor shows: the draft when there is one, else the published graph. */
export const editorGraph = (wf: Pick<Workflow, "graph" | "draftGraph">) => wf.draftGraph ?? wf.graph;

/** The draft's state, as the editor needs it after any change. */
export function draftState(wf: Workflow) {
  return { version: wf.version, draftRevision: wf.draftRevision, hasDraft: wf.draftGraph !== null, draftUpdatedBy: wf.draftUpdatedBy };
}

/** What the editor needs after loading or changing a workflow: the graph it shows, its issues, and the draft's state. */
export function editorView(wf: Workflow) {
  const graph = editorGraph(wf);
  return { workflow: wf, graph, issues: validateGraph(graph), draft: draftState(wf) };
}

/** 409 for a change based on an old revision. `details` tells the editor who changed it and to what. */
function staleDraft(id: string): HttpError {
  const wf = getWorkflow(id);
  return new HttpError(409, wf.draftUpdatedBy ? `This workflow was changed elsewhere by ${wf.draftUpdatedBy}.` : "This workflow was changed elsewhere.", {
    code: "stale_draft",
    ...draftState(wf),
  });
}

/**
 * Write the draft if it's still at `baseRevision`. A graph equal to the published one clears the draft.
 * Throws 409 (stale_draft) when someone else changed it first.
 */
export function setDraft(id: string, graph: WorkflowGraph | null, baseRevision: number, by: string | null) {
  const wf = getWorkflow(id);
  const draft = graph && !sameGraph(graph, wf.graph) ? graph : null;
  const res = db
    .update(schema.workflows)
    .set({ draftGraph: draft, draftRevision: sql`${schema.workflows.draftRevision} + 1`, draftUpdatedBy: by, updatedAt: Date.now() })
    .where(and(eq(schema.workflows.id, id), eq(schema.workflows.draftRevision, baseRevision)))
    .run();
  if (res.changes !== 1) throw staleDraft(id);
  return getWorkflow(id);
}

export const discardDraft = (id: string, baseRevision: number, by: string | null) => setDraft(id, null, baseRevision, by);

/**
 * Make the draft the published graph, as a new version. Refuses a stale revision (409), no draft (409)
 * and a draft with errors (422). The caller refreshes the schedules.
 */
export function publishDraft(id: string, opts: { baseRevision: number; note?: string; by: string | null }) {
  const wf = getWorkflow(id);
  if (wf.draftRevision !== opts.baseRevision) throw staleDraft(id);
  const draft = wf.draftGraph;
  if (!draft) throw new HttpError(409, "There are no unpublished changes.", { code: "no_draft" });
  const errors = validateGraph(draft).filter((i) => i.level === "error");
  if (errors.length) throw new HttpError(422, "Fix the errors before publishing.", errors);

  const version = wf.version + 1;
  db.transaction((tx) => {
    const res = tx
      .update(schema.workflows)
      .set({ graph: draft, draftGraph: null, version, draftRevision: wf.draftRevision + 1, draftUpdatedBy: opts.by, updatedAt: Date.now() })
      .where(and(eq(schema.workflows.id, id), eq(schema.workflows.draftRevision, opts.baseRevision)))
      .run();
    if (res.changes !== 1) throw staleDraft(id);
    tx.insert(schema.workflowVersions)
      .values({ id: nanoid(), workflowId: id, version, graph: draft, note: (opts.note ?? "").trim().slice(0, 500), publishedBy: opts.by })
      .run();
  });
  touchAgent(wf.agentId);
  return getWorkflow(id);
}

/** Every kept version, newest first, with how many runs used it. */
export function listVersions(workflowId: string) {
  getWorkflow(workflowId);
  const v = schema.workflowVersions;
  return db
    .select({
      version: v.version,
      note: v.note,
      publishedBy: v.publishedBy,
      createdAt: v.createdAt,
      runCount: sql<number>`(select count(*) from runs r where r.workflow_id = workflow_versions.workflow_id and r.workflow_version = workflow_versions.version and r.is_draft = 0)`,
    })
    .from(v)
    .where(eq(v.workflowId, workflowId))
    .orderBy(desc(v.version))
    .all();
}

export function getVersion(workflowId: string, version: number) {
  const row = db
    .select()
    .from(schema.workflowVersions)
    .where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.version, version)))
    .get();
  if (!row) throw notFound(`Version ${version} isn't kept`);
  return row;
}

/** Copy a version's graph into the draft. Nothing goes live until it's published. */
export function restoreVersion(id: string, version: number, baseRevision: number, by: string | null) {
  return setDraft(id, getVersion(id, version).graph, baseRevision, by);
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
      workflowVersion: schema.runs.workflowVersion,
      isDraft: schema.runs.isDraft,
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
