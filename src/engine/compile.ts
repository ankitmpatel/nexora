import { END, START, StateGraph, isGraphInterrupt, type BaseCheckpointSaver, type GraphInterrupt, type LangGraphRunnableConfig, type StateSnapshot } from "@langchain/langgraph";
import { nanoid } from "nanoid";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { WorkflowGraph, WorkflowNode } from "./types";
import { WorkflowState, type WorkflowStateType, type WorkflowStateUpdate } from "./state";
import { getNodeDefinition } from "./registry";
import { commonFields, defaultConfig, errorMode, isBranching, nodeOutputs, retryCount } from "./nodes/meta";
import { sleep } from "./nodes/flow";
import { resolveConfig, unresolvedRefs, type TemplateScope } from "./template";
import { reachableFrom, validateGraph } from "./validate";
import type { NodeExecContext, NodeResult, RunContext } from "./context";
import { digest } from "./audit";
import { emptyTotals, toStepUsage, usageColumns, type UsageTotals } from "./trace";
import type { WaitRequest } from "./waits";

/** LangGraph node names: avoid ':' and '|' (used in checkpoint namespaces) and state channel names. */
export const lgName = (nodeId: string) => `n_${nodeId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
export const NODE_TAG_PREFIX = "wf:";

let seq = 0;

export class GraphValidationError extends Error {
  constructor(public issues: { message: string; nodeId?: string }[]) {
    super(issues.map((i) => i.message).join("\n"));
  }
}

function truncateForLog(v: unknown, max = 20000): unknown {
  try {
    const s = JSON.stringify(v);
    if (s === undefined) return null;
    return s.length > max ? { truncated: true, preview: s.slice(0, max) } : v;
  } catch {
    return String(v);
  }
}

/** Pick the upstream node that most recently produced output: that is what fired this node. */
function prevOutput(node: WorkflowNode, graph: WorkflowGraph, state: WorkflowStateType): unknown {
  let best: string | undefined;
  for (const e of graph.edges) {
    if (e.target !== node.id || !(e.source in state.outputs)) continue;
    if (!best || (state.outputSeq[e.source] ?? 0) > (state.outputSeq[best] ?? 0)) best = e.source;
  }
  return best ? state.outputs[best] : state.input;
}

function makeNodeFn(node: WorkflowNode, graph: WorkflowGraph) {
  const def = getNodeDefinition(node.type);
  // Notes are documentation: never template-resolve them (they often contain example {{paths}}).
  const rawKeys = new Set([...def.meta.fields.filter((f) => f.raw).map((f) => f.key), "notes"]);

  return async (state: WorkflowStateType, config: LangGraphRunnableConfig): Promise<WorkflowStateUpdate> => {
    const run = config.configurable?.wfRun as RunContext;
    const scope: TemplateScope = {
      input: state.input,
      prev: prevOutput(node, graph, state),
      nodes: state.outputs,
      vars: state.vars,
      run: { id: run.runId, sessionId: run.sessionId },
    };
    const rawConfig = { ...defaultConfig(node.type), ...(node.data?.config ?? {}) };
    // A resumed Approval step continues the step it paused in rather than starting a new one.
    const resumed = run.resumeSteps?.get(node.id);
    if (resumed) run.resumeSteps!.delete(node.id);
    const stepId = resumed?.stepId ?? nanoid();
    const startedAt = resumed?.startedAt ?? Date.now();

    let resolved: Record<string, unknown>;
    let result: NodeResult;
    const ctx: Omit<NodeExecContext, "lc"> = { run, node, graph, state, scope, stepId, resumed: !!resumed };
    try {
      resolved = resolveConfig(rawConfig, scope, rawKeys);
    } catch (e) {
      resolved = rawConfig;
      void e;
    }
    const warnings = unresolvedRefs(rawConfig, scope, rawKeys).map((ref) => `{{${ref}}} resolved to nothing. Check the path against the upstream node's output.`);
    if (resumed) {
      db.update(schema.runSteps).set({ status: "running" }).where(eq(schema.runSteps.id, stepId)).run();
    } else {
      db.insert(schema.runSteps)
        .values({ id: stepId, runId: run.runId, nodeId: node.id, nodeType: node.type, status: "running", input: truncateForLog({ prev: scope.prev, config: resolved, ...(warnings.length ? { warnings } : {}) }), startedAt })
        .run();
    }
    run.emit({ type: "node_started", nodeId: node.id, nodeType: node.type, stepId, input: truncateForLog({ prev: scope.prev }, 4000), at: startedAt });
    for (const message of warnings) run.emit({ type: "node_warning", nodeId: node.id, message, at: startedAt });
    run.audit?.append("step.started", { nodeType: node.type, label: node.data?.label ?? null, prev: digest(scope.prev), config: digest(resolved), ...(warnings.length ? { warnings } : {}) }, { stepId, nodeId: node.id });

    /** Tokens and cost so far, from the tracer; executors that report usage themselves are the fallback. */
    const usageNow = (reported?: NodeResult["usage"]): UsageTotals => {
      const traced = run.tracer.stepTotals(stepId);
      if (traced?.llmCalls) return traced;
      const t = emptyTotals();
      if (reported) {
        t.inputTokens = reported.inputTokens ?? 0;
        t.outputTokens = reported.outputTokens ?? 0;
      }
      return t;
    };

    const mode = errorMode(rawConfig);
    const retries = commonFields(node.type).some((f) => f.key === "retries") ? retryCount(rawConfig) : 0;
    const firstDelay = Number(rawConfig.retryDelayMs) >= 0 ? Number(rawConfig.retryDelayMs) : 1000;
    let attempts = 0;
    try {
      for (;;) {
        attempts++;
        try {
          if (run.signal?.aborted) throw new Error("Run cancelled");
          result = await def.execute(
            {
              ...ctx,
              // Only the first attempt continues from the pause; a retry starts the step afresh.
              resumed: ctx.resumed && attempts === 1,
              lc: {
                callbacks: config.callbacks,
                signal: run.signal,
                tags: [`${NODE_TAG_PREFIX}${node.id}`],
                metadata: { wf_node: node.id, wf_run: run.runId, wf_step: stepId },
              },
            },
            resolved,
          );
          break;
        } catch (err) {
          if (isGraphInterrupt(err) || attempts > retries || run.signal?.aborted) throw err;
          const waitMs = Math.min(60_000, firstDelay * 2 ** (attempts - 1));
          const message = err instanceof Error ? err.message : String(err);
          run.emit({ type: "node_warning", nodeId: node.id, message: `Attempt ${attempts} failed: ${message}. Retrying in ${waitMs < 1000 ? `${waitMs}ms` : `${(waitMs / 1000).toFixed(1)}s`}.`, at: Date.now() });
          run.audit?.append("step.retry", { attempt: attempts, error: message, waitMs }, { stepId, nodeId: node.id });
          await sleep(waitMs, run.signal);
        }
      }
    } catch (err) {
      if (isGraphInterrupt(err)) {
        // The step paused the run (Approval, a question, a sub-run, a long Delay): not a failure.
        // LangGraph saves the state and stops. Keep what the step used so far: it counts on from there.
        const value = (err as GraphInterrupt).interrupts?.[0]?.value as WaitRequest | undefined;
        const message = waitMessage(value);
        const usage = usageNow();
        db.update(schema.runSteps)
          .set({ status: "waiting", ...(usage.llmCalls ? { ...usageColumns(usage), models: usage.models } : {}) })
          .where(eq(schema.runSteps.id, stepId))
          .run();
        run.emit({ type: "node_waiting", nodeId: node.id, stepId, message, at: Date.now() });
        run.audit?.append("step.waiting", { kind: value?.kind ?? "approval", message: digest(message) }, { stepId, nodeId: node.id });
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      if (mode !== "fail" && !run.signal?.aborted) {
        result = { output: { error: message, ...(attempts > 1 ? { attempts } : {}) }, ...(mode === "route" ? { route: "error" } : {}) };
      } else {
        // Calls made before the failure still cost money: keep their tokens on the step.
        const usage = usageNow();
        db.update(schema.runSteps)
          .set({ status: "failed", error: message, finishedAt: Date.now(), ...(usage.llmCalls ? { ...usageColumns(usage), models: usage.models } : {}) })
          .where(eq(schema.runSteps.id, stepId))
          .run();
        run.emit({ type: "node_failed", nodeId: node.id, stepId, error: message, at: Date.now(), ...(usage.llmCalls ? { usage: toStepUsage(usage) } : {}) });
        run.audit?.append("step.failed", { error: message, durationMs: Date.now() - startedAt, ...(usage.llmCalls ? { usage: toStepUsage(usage) } : {}) }, { stepId, nodeId: node.id });
        throw err instanceof Error ? Object.assign(err, { nodeId: node.id }) : new Error(message);
      }
    }

    // In "go to the error output" mode a node without its own routing takes its normal output on success.
    if (mode === "route" && result.route === undefined) result.route = nodeOutputs(node.type, rawConfig)[0];

    const finishedAt = Date.now();
    const usage = usageNow(result.usage);
    const hasUsage = usage.llmCalls > 0 || usage.inputTokens > 0 || usage.outputTokens > 0;
    db.update(schema.runSteps)
      .set({
        status: "succeeded",
        output: truncateForLog(result.output),
        ...(hasUsage ? { ...usageColumns(usage), models: usage.models.length ? usage.models : null } : {}),
        finishedAt,
      })
      .where(eq(schema.runSteps.id, stepId))
      .run();
    run.emit({ type: "node_finished", nodeId: node.id, stepId, output: truncateForLog(result.output, 8000), at: finishedAt, durationMs: finishedAt - startedAt, ...(hasUsage ? { usage: toStepUsage(usage) } : {}) });
    run.audit?.append(
      "step.finished",
      { output: digest(result.output), durationMs: finishedAt - startedAt, ...(attempts > 1 ? { attempts } : {}), ...(result.route !== undefined ? { route: result.route } : {}), ...(hasUsage ? { usage: toStepUsage(usage), models: usage.models } : {}) },
      { stepId, nodeId: node.id },
    );

    const update: WorkflowStateUpdate = {
      outputs: { [node.id]: result.output },
      outputSeq: { [node.id]: ++seq },
      visits: { [node.id]: 1 },
    };
    if (result.route !== undefined) update.route = { [node.id]: result.route };
    if (result.vars) update.vars = result.vars;
    if (result.results) update.results = result.results;
    return update;
  };
}

/** What a paused step is waiting for, in words. */
export function waitMessage(v: WaitRequest | undefined): string {
  if (!v) return "";
  if (v.kind === "subrun") return v.children.length === 1 ? "Waiting for a sub-workflow run to finish" : `Waiting for ${v.children.length} sub-workflow runs to finish`;
  if (v.kind === "timer") return `Waiting until ${new Date(v.until).toISOString()}`;
  return v.message;
}

/** Graphs that may pause (Approval, a sub-run that pauses, a long Delay, an agent asking a person) run with a checkpointer. */
export function canGraphPause(graph: WorkflowGraph): boolean {
  return graph.nodes.some(
    (n) => ["approval", "run_workflow", "for_each", "delay"].includes(n.type) || (n.type === "agent" && ((n.data?.config?.tools as string[] | undefined) ?? []).includes("ask_human")),
  );
}

/**
 * Compile a canvas graph into a LangGraph StateGraph.
 * - plain edges → addEdge (fan-out runs branches in parallel)
 * - Condition nodes → addConditionalEdges on the chosen handle
 * - Merge(all) → addEdge([sources], merge) so it waits for every branch
 * - cycles are allowed, bounded by recursionLimit at invoke time
 */
export function compileWorkflow(graph: WorkflowGraph, opts: { checkpointer?: BaseCheckpointSaver } = {}) {
  const errors = validateGraph(graph).filter((i) => i.level === "error");
  if (errors.length) throw new GraphValidationError(errors);

  const trigger = graph.nodes.find((n) => n.type === "trigger")!;
  const reach = reachableFrom(graph, trigger.id);
  const nodes = graph.nodes.filter((n) => reach.has(n.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = graph.edges.filter((e) => byId.has(e.source) && byId.has(e.target));

  // StateGraph's generics track node names statically; our names are dynamic.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sg = new StateGraph(WorkflowState) as any;
  for (const n of nodes) sg.addNode(lgName(n.id), makeNodeFn(n, graph));
  sg.addEdge(START, lgName(trigger.id));

  const isJoin = (id: string) => byId.get(id)?.type === "merge" && (byId.get(id)?.data?.config?.mode ?? "all") === "all";

  for (const n of nodes) {
    const out = edges.filter((e) => e.source === n.id);

    if (isBranching(n.type, n.data?.config)) {
      const handles = nodeOutputs(n.type, n.data?.config);
      const byHandle = new Map<string, string[]>();
      for (const h of handles) byHandle.set(h, []);
      for (const e of out) byHandle.get(e.sourceHandle ?? handles[0])?.push(lgName(e.target));
      const destinations = [...new Set(out.map((e) => lgName(e.target))), END];
      sg.addConditionalEdges(
        lgName(n.id),
        (state: WorkflowStateType) => {
          const targets = byHandle.get(state.route[n.id]) ?? [];
          return targets.length ? targets : END;
        },
        destinations,
      );
      continue;
    }

    const plainTargets = [...new Set(out.filter((e) => !isJoin(e.target)).map((e) => e.target))];
    for (const t of plainTargets) sg.addEdge(lgName(n.id), lgName(t));
    if (out.length === 0) sg.addEdge(lgName(n.id), END);
  }

  for (const m of nodes.filter((n) => isJoin(n.id))) {
    const sources = [...new Set(edges.filter((e) => e.target === m.id).map((e) => lgName(e.source)))];
    if (sources.length) sg.addEdge(sources, lgName(m.id));
  }

  return sg.compile(opts.checkpointer ? { checkpointer: opts.checkpointer } : undefined) as {
    streamEvents: (input: unknown, config: Record<string, unknown>) => AsyncIterable<StreamEventLike>;
    invoke: (input: unknown, config: Record<string, unknown>) => Promise<WorkflowStateType>;
    getState: (config: Record<string, unknown>) => Promise<StateSnapshot>;
  };
}

export interface StreamEventLike {
  event: string;
  name: string;
  run_id: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  data: { input?: unknown; output?: unknown; chunk?: unknown };
}
