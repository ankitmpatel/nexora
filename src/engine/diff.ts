import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "./types";

/** No server imports: the editor uses this too. */

export interface NodeRef {
  id: string;
  type: string;
  label: string;
}

export interface GraphDiff {
  nodesAdded: NodeRef[];
  nodesRemoved: NodeRef[];
  /** Nodes on both sides whose type, label or settings differ; `fields` names what changed. */
  nodesChanged: (NodeRef & { fields: string[] })[];
  edgesAdded: number;
  edgesRemoved: number;
  /** Some node that is on both sides moved. Moving changes nothing a run does. */
  layoutChanged: boolean;
  /** Nothing differs except, possibly, the layout. */
  same: boolean;
}

/** JSON with object keys sorted, so two equal values always give the same text. */
export function stableJson(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
}

/** Whether two graphs are the same, layout included. Edge and node order don't count. */
export function sameGraph(a: WorkflowGraph, b: WorkflowGraph): boolean {
  const d = diffGraphs(a, b);
  return d.same && !d.layoutChanged;
}

const ref = (n: WorkflowNode): NodeRef => ({ id: n.id, type: n.type, label: n.data.label || n.id });

/** Edges are matched by what they connect, not by id: an edge drawn again gets a new id. */
const edgeKey = (e: WorkflowEdge) => `${e.source}\u0000${e.sourceHandle ?? ""}\u0000${e.target}\u0000${e.targetHandle ?? ""}`;

export function diffGraphs(before: WorkflowGraph, after: WorkflowGraph): GraphDiff {
  const was = new Map(before.nodes.map((n) => [n.id, n]));
  const now = new Map(after.nodes.map((n) => [n.id, n]));

  const nodesAdded = after.nodes.filter((n) => !was.has(n.id)).map(ref);
  const nodesRemoved = before.nodes.filter((n) => !now.has(n.id)).map(ref);
  const nodesChanged: GraphDiff["nodesChanged"] = [];
  let layoutChanged = false;

  for (const n of after.nodes) {
    const old = was.get(n.id);
    if (!old) continue;
    if (old.position.x !== n.position.x || old.position.y !== n.position.y) layoutChanged = true;
    const fields: string[] = [];
    if (old.type !== n.type) fields.push("type");
    if ((old.data.label ?? "") !== (n.data.label ?? "")) fields.push("label");
    const a = old.data.config ?? {};
    const b = n.data.config ?? {};
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (stableJson(a[k]) !== stableJson(b[k])) fields.push(k);
    }
    if (fields.length) nodesChanged.push({ ...ref(n), fields });
  }

  const oldEdges = new Set(before.edges.map(edgeKey));
  const newEdges = new Set(after.edges.map(edgeKey));
  const edgesAdded = [...newEdges].filter((k) => !oldEdges.has(k)).length;
  const edgesRemoved = [...oldEdges].filter((k) => !newEdges.has(k)).length;

  return {
    nodesAdded,
    nodesRemoved,
    nodesChanged,
    edgesAdded,
    edgesRemoved,
    layoutChanged,
    same: !nodesAdded.length && !nodesRemoved.length && !nodesChanged.length && !edgesAdded && !edgesRemoved,
  };
}

/** One line for the publish dialog and the versions list, e.g. "2 steps changed, 1 added, 1 connection removed". */
export function summarizeDiff(d: GraphDiff): string {
  const parts: string[] = [];
  const steps = (n: number) => `${n} step${n === 1 ? "" : "s"}`;
  const conns = (n: number) => `${n} connection${n === 1 ? "" : "s"}`;
  if (d.nodesAdded.length) parts.push(`${steps(d.nodesAdded.length)} added`);
  if (d.nodesRemoved.length) parts.push(`${steps(d.nodesRemoved.length)} removed`);
  if (d.nodesChanged.length) parts.push(`${steps(d.nodesChanged.length)} changed`);
  if (d.edgesAdded) parts.push(`${conns(d.edgesAdded)} added`);
  if (d.edgesRemoved) parts.push(`${conns(d.edgesRemoved)} removed`);
  if (!parts.length) return d.layoutChanged ? "Layout only" : "No changes";
  if (d.layoutChanged) parts.push("layout");
  return parts.join(", ");
}
