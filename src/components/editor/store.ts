"use client";

import { create } from "zustand";
import type { Edge, Node } from "@xyflow/react";
import type { GraphIssue } from "@/engine/validate";
import type { PendingApproval, RunEvent, StepUsage, WorkflowGraph } from "@/engine/types";
import { formatTokens, formatUsd } from "@/components/ui";

export interface FlowNodeData extends Record<string, unknown> {
  label?: string;
  config: Record<string, unknown>;
}
export type FlowNode = Node<FlowNodeData>;

export type NodeRunStatus = "running" | "waiting" | "succeeded" | "failed";

export interface LogEntry {
  at: number;
  kind: "info" | "node" | "tool" | "warn" | "error" | "done";
  nodeId?: string;
  text: string;
  detail?: unknown;
}

export interface RunView {
  runId?: string;
  status: "idle" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  /** Approval steps a paused run is waiting on. */
  approvals?: PendingApproval[];
  /** While waiting: sub-runs it waits for, and when a long Delay ends. */
  subruns?: string[];
  wakeAt?: number | null;
  nodeStatus: Record<string, NodeRunStatus>;
  outputs: Record<string, unknown>;
  errors: Record<string, string>;
  warnings: Record<string, string[]>;
  tokens: Record<string, string>;
  durations: Record<string, number>;
  /** Tokens and cost per node, summed over loop iterations. */
  usage: Record<string, StepUsage>;
  /** Whole run: the sum of finished nodes while running, then the run's own total. */
  total?: StepUsage;
  log: LogEntry[];
  output?: unknown;
  error?: string;
}

const emptyRun = (): RunView => ({ status: "idle", nodeStatus: {}, outputs: {}, errors: {}, warnings: {}, tokens: {}, durations: {}, usage: {}, log: [] });

export function addUsage(a: StepUsage | undefined, b: StepUsage): StepUsage {
  if (!a) return b;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    llmCalls: a.llmCalls + b.llmCalls,
    costUsd: a.costUsd === null && b.costUsd === null ? null : (a.costUsd ?? 0) + (b.costUsd ?? 0),
    costIncomplete: a.costIncomplete || b.costIncomplete,
  };
}

/** "1.2k→300 tok · $0.0066" */
export function usageLabel(u: StepUsage | undefined) {
  if (!u || (!u.inputTokens && !u.outputTokens)) return "";
  return `${formatTokens(u.inputTokens)}→${formatTokens(u.outputTokens)} tok · ${formatUsd(u.costUsd, u.costIncomplete)}`;
}

function runSummary(u: StepUsage | undefined) {
  const label = usageLabel(u);
  return u && label ? ` · ${u.llmCalls} LLM call${u.llmCalls === 1 ? "" : "s"}, ${label}` : "";
}

export interface WorkflowMeta {
  id: string;
  agentId: string;
  name: string;
  description: string;
  enabled: boolean;
  recursionLimit: number;
  traceEnabled: boolean;
  auditEnabled: boolean;
}

/** The draft's state on the server (see setDraft in lib/repo). */
export interface DraftState {
  /** The published version: what triggers, the API and other workflows run. */
  version: number;
  /** Sent with every save; the server refuses a save based on an older one. */
  draftRevision: number;
  hasDraft: boolean;
  draftUpdatedBy: string | null;
}

/** A save was refused because someone else changed the workflow first. Autosave stops until it's resolved. */
export interface SaveConflict {
  message: string;
  draftRevision: number;
}

export interface Lookups {
  knowledgeBases: { id: string; name: string }[];
  workflows: { id: string; name: string; agentId: string }[];
  mcpServers: { id: string; name: string; enabled: boolean; tools: string[]; lastError: string | null }[];
  emailAccounts: { id: string; name: string; user: string }[];
}

interface EditorState {
  meta: WorkflowMeta;
  nodes: FlowNode[];
  edges: Edge[];
  selectedId: string | null;
  dirty: boolean;
  saving: boolean;
  saveError?: string;
  draft: DraftState;
  conflict: SaveConflict | null;
  issues: GraphIssue[];
  run: RunView;
  lookups: Lookups;

  init: (meta: WorkflowMeta, graph: WorkflowGraph, issues: GraphIssue[], draft: DraftState) => void;
  /** Show a graph the server sent (after discard, restore or loading theirs); keeps the run view. */
  loadGraph: (graph: WorkflowGraph, issues: GraphIssue[], draft: DraftState) => void;
  setDraftState: (draft: DraftState) => void;
  setConflict: (c: SaveConflict | null) => void;
  setNodes: (fn: (n: FlowNode[]) => FlowNode[], markDirty?: boolean) => void;
  setEdges: (fn: (e: Edge[]) => Edge[], markDirty?: boolean) => void;
  setMeta: (patch: Partial<WorkflowMeta>) => void;
  select: (id: string | null) => void;
  updateConfig: (id: string, patch: Record<string, unknown>) => void;
  updateLabel: (id: string, label: string) => void;
  setSaveState: (s: { saving?: boolean; dirty?: boolean; saveError?: string; issues?: GraphIssue[] }) => void;
  setLookups: (l: EditorState["lookups"]) => void;
  resetRun: (runId?: string) => void;
  applyRunEvent: (e: RunEvent) => void;
}

export const useEditor = create<EditorState>((set) => ({
  meta: { id: "", agentId: "", name: "", description: "", enabled: true, recursionLimit: 50, traceEnabled: false, auditEnabled: false },
  nodes: [],
  edges: [],
  selectedId: null,
  dirty: false,
  saving: false,
  draft: { version: 1, draftRevision: 0, hasDraft: false, draftUpdatedBy: null },
  conflict: null,
  issues: [],
  run: emptyRun(),
  lookups: { knowledgeBases: [], workflows: [], mcpServers: [], emailAccounts: [] },

  init: (meta, graph, issues, draft) =>
    set({
      meta,
      nodes: toFlowNodes(graph),
      edges: toFlowEdges(graph),
      selectedId: null,
      dirty: false,
      saveError: undefined,
      draft,
      conflict: null,
      issues,
      run: emptyRun(),
    }),
  loadGraph: (graph, issues, draft) =>
    set((s) => ({
      nodes: toFlowNodes(graph),
      edges: toFlowEdges(graph),
      selectedId: graph.nodes.some((n) => n.id === s.selectedId) ? s.selectedId : null,
      dirty: false,
      saveError: undefined,
      draft,
      conflict: null,
      issues,
    })),
  setDraftState: (draft) => set({ draft }),
  setConflict: (conflict) => set({ conflict }),
  setNodes: (fn, markDirty = true) => set((s) => ({ nodes: fn(s.nodes), dirty: s.dirty || markDirty })),
  setEdges: (fn, markDirty = true) => set((s) => ({ edges: fn(s.edges), dirty: s.dirty || markDirty })),
  setMeta: (patch) => set((s) => ({ meta: { ...s.meta, ...patch }, dirty: true })),
  select: (id) => set({ selectedId: id }),
  updateConfig: (id, patch) =>
    set((s) => ({
      dirty: true,
      nodes: s.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, config: { ...n.data.config, ...patch } } } : n)),
    })),
  updateLabel: (id, label) =>
    set((s) => ({ dirty: true, nodes: s.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, label: label || undefined } } : n)) })),
  setSaveState: (st) => set(st),
  setLookups: (lookups) => set({ lookups }),
  resetRun: (runId) => set({ run: { ...emptyRun(), runId, status: runId ? "running" : "idle" } }),
  applyRunEvent: (e) =>
    set((s) => {
      const r: RunView = { ...s.run, log: [...s.run.log] };
      switch (e.type) {
        case "run_started":
          r.log.push({ at: e.at, kind: "info", text: r.status === "waiting" ? "Approved or rejected: run resumed" : r.status === "failed" ? "Retrying from the step that failed" : "Run started" });
          r.status = "running";
          r.approvals = undefined;
          r.error = undefined;
          break;
        case "node_started":
          r.nodeStatus = { ...r.nodeStatus, [e.nodeId]: "running" };
          r.tokens = { ...r.tokens, [e.nodeId]: "" };
          r.warnings = { ...r.warnings, [e.nodeId]: [] };
          r.log.push({ at: e.at, kind: "node", nodeId: e.nodeId, text: "started" });
          break;
        case "node_finished":
          r.nodeStatus = { ...r.nodeStatus, [e.nodeId]: "succeeded" };
          r.outputs = { ...r.outputs, [e.nodeId]: e.output };
          r.durations = { ...r.durations, [e.nodeId]: e.durationMs };
          if (e.usage) {
            r.usage = { ...r.usage, [e.nodeId]: addUsage(r.usage[e.nodeId], e.usage) };
            r.total = addUsage(r.total, e.usage);
          }
          r.log.push({
            at: e.at,
            kind: "node",
            nodeId: e.nodeId,
            text: `finished in ${e.durationMs < 1000 ? `${e.durationMs}ms` : `${(e.durationMs / 1000).toFixed(1)}s`}${usageLabel(e.usage) ? ` · ${usageLabel(e.usage)}` : ""}`,
            detail: e.output,
          });
          break;
        case "node_warning":
          r.warnings = { ...r.warnings, [e.nodeId]: [...(r.warnings[e.nodeId] ?? []), e.message] };
          r.log.push({ at: e.at, kind: "warn", nodeId: e.nodeId, text: e.message });
          break;
        case "node_failed":
          r.nodeStatus = { ...r.nodeStatus, [e.nodeId]: "failed" };
          r.errors = { ...r.errors, [e.nodeId]: e.error };
          if (e.usage) {
            r.usage = { ...r.usage, [e.nodeId]: addUsage(r.usage[e.nodeId], e.usage) };
            r.total = addUsage(r.total, e.usage);
          }
          r.log.push({ at: e.at, kind: "error", nodeId: e.nodeId, text: e.error });
          break;
        case "token":
          r.tokens = { ...r.tokens, [e.nodeId]: (r.tokens[e.nodeId] ?? "") + e.text };
          break;
        case "tool_started":
          r.log.push({ at: e.at, kind: "tool", nodeId: e.nodeId, text: `→ ${e.tool}`, detail: e.input });
          break;
        case "tool_finished":
          r.log.push({ at: e.at, kind: "tool", nodeId: e.nodeId, text: `← ${e.tool}`, detail: e.output });
          break;
        case "node_waiting":
          r.nodeStatus = { ...r.nodeStatus, [e.nodeId]: "waiting" };
          r.log.push({ at: e.at, kind: "warn", nodeId: e.nodeId, text: e.message ? `waiting: ${e.message.split("\n")[0].slice(0, 120)}` : "waiting" });
          break;
        case "run_waiting":
          r.status = "waiting";
          r.approvals = e.approvals;
          r.subruns = e.subruns;
          r.wakeAt = e.wakeAt;
          if (e.usage) r.total = e.usage;
          r.log.push({ at: e.at, kind: "warn", text: `Paused: waiting for ${waitSummary(e)}` });
          break;
        case "run_finished":
          r.approvals = undefined;
          r.subruns = undefined;
          r.wakeAt = undefined;
          r.status = e.status;
          r.output = e.output;
          r.error = e.error;
          if (e.usage) r.total = e.usage;
          r.log.push({
            at: e.at,
            kind: e.status === "succeeded" ? "done" : "error",
            text: (e.status === "succeeded" ? "Run succeeded" : `Run ${e.status}${e.error ? `: ${e.error}` : ""}`) + runSummary(e.usage),
          });
          break;
      }
      return { run: r };
    }),
}));

const toFlowNodes = (graph: WorkflowGraph): FlowNode[] =>
  graph.nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: { label: n.data.label, config: n.data.config } }));
const toFlowEdges = (graph: WorkflowGraph): Edge[] =>
  graph.edges.map((e) => ({ ...e, sourceHandle: e.sourceHandle ?? undefined, targetHandle: e.targetHandle ?? undefined }));

export function toGraph(nodes: FlowNode[], edges: Edge[]): WorkflowGraph {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type ?? "template",
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      data: { ...(n.data.label ? { label: n.data.label } : {}), config: n.data.config },
    })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null, targetHandle: e.targetHandle ?? null })),
  };
}

/** "an approval and 2 sub-runs", for the run log. */
function waitSummary(e: { approvals: PendingApproval[]; subruns?: string[]; wakeAt?: number | null }): string {
  const n = (k: number, one: string, many: string) => (k === 1 ? one : `${k} ${many}`);
  const approvals = e.approvals.filter((a) => a.kind !== "question").length;
  const questions = e.approvals.length - approvals;
  const parts = [
    approvals && n(approvals, "an approval", "approvals"),
    questions && n(questions, "an answer", "answers"),
    e.subruns?.length && n(e.subruns.length, "a sub-workflow run", "sub-workflow runs"),
    e.wakeAt && `a delay until ${new Date(e.wakeAt).toLocaleString()}`,
  ].filter(Boolean) as string[];
  return parts.length ? parts.join(", ") : "something to finish";
}
