import type { WorkflowGraph } from "./types";
import { NODE_META_MAP, defaultConfig, isBranching, isFieldVisible, nodeOutputs, parseCases } from "./nodes/meta";

export interface GraphIssue {
  level: "error" | "warning";
  message: string;
  nodeId?: string;
}

const isEmpty = (v: unknown) =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

export function reachableFrom(graph: WorkflowGraph, startId: string): Set<string> {
  const seen = new Set<string>([startId]);
  const stack = [startId];
  while (stack.length) {
    const id = stack.pop()!;
    for (const e of graph.edges) if (e.source === id && !seen.has(e.target)) {
      seen.add(e.target);
      stack.push(e.target);
    }
  }
  return seen;
}

/** Strongly connected components (Tarjan) — used to find loops. */
function sccs(nodes: string[], edges: { source: string; target: string }[]): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  const adj = new Map<string, string[]>(nodes.map((n) => [n, []]));
  for (const e of edges) adj.get(e.source)?.push(e.target);
  const visit = (v: string) => {
    idx.set(v, index);
    low.set(v, index++);
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      out.push(comp);
    }
  };
  for (const n of nodes) if (!idx.has(n)) visit(n);
  return out;
}

export function validateGraph(graph: WorkflowGraph): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const triggers = graph.nodes.filter((n) => n.type === "trigger");
  if (triggers.length === 0) issues.push({ level: "error", message: "Add a Trigger node to start the workflow." });
  if (triggers.length > 1) for (const t of triggers.slice(1)) issues.push({ level: "error", nodeId: t.id, message: "Only one Trigger node is allowed." });

  for (const n of graph.nodes) {
    const meta = NODE_META_MAP[n.type];
    if (!meta) {
      issues.push({ level: "error", nodeId: n.id, message: `Unknown node type "${n.type}".` });
      continue;
    }
    const cfg = { ...defaultConfig(n.type), ...(n.data?.config ?? {}) };
    for (const f of meta.fields) {
      if (f.required && isFieldVisible(f, cfg, meta) && isEmpty(cfg[f.key])) {
        issues.push({ level: "error", nodeId: n.id, message: `${meta.label}: "${f.label}" is required.` });
      }
    }
    if (n.type === "agent" && ((cfg.tools as string[]) ?? []).includes("kb_search") && !cfg.kbId) {
      issues.push({ level: "error", nodeId: n.id, message: "Agent: choose a knowledge base for the search tool." });
    }
    if (n.type === "switch" && String(cfg.cases ?? "").trim() && parseCases(cfg.cases).length === 0) {
      issues.push({ level: "error", nodeId: n.id, message: "Switch: add at least one case (\"default\" is added for you)." });
    }
    if (n.type === "trigger") {
      const expr = cfg.mode === "cron" ? cfg.cron : cfg.mode === "poll" ? cfg.pollEvery : cfg.mode === "email" ? cfg.emailEvery : undefined;
      if (typeof expr === "string" && expr.trim().split(/\s+/).length < 5) issues.push({ level: "error", nodeId: n.id, message: "Trigger: cron expression needs 5 (or 6) fields." });
      if (cfg.mode === "poll" && !String(cfg.pollUrl ?? "").trim()) issues.push({ level: "error", nodeId: n.id, message: "Trigger: add the feed URL." });
    }
  }

  for (const e of graph.edges) {
    const s = byId.get(e.source);
    const t = byId.get(e.target);
    if (!s || !t) {
      issues.push({ level: "error", message: `Edge ${e.id} references a missing node.` });
      continue;
    }
    const sMeta = NODE_META_MAP[s.type];
    const tMeta = NODE_META_MAP[t.type];
    if (tMeta && tMeta.inputs.length === 0) issues.push({ level: "error", nodeId: t.id, message: `${tMeta.label} cannot have incoming connections.` });
    // A connection drawn before "go to the error output" was turned on has no handle: it is the normal output.
    const sOutputs = nodeOutputs(s.type, s.data?.config);
    const singleOut = !!sMeta && !sMeta.outputsFor && sMeta.outputs.length === 1;
    if (sMeta && isBranching(s.type, s.data?.config) && !sOutputs.includes(e.sourceHandle ?? (singleOut ? sOutputs[0] : ""))) {
      issues.push({ level: "error", nodeId: s.id, message: `${sMeta.label}: connection from unknown output "${e.sourceHandle}".` });
    }
  }

  // Merge(all) joins wait for every source; a source that is a branch can never be guaranteed.
  for (const n of graph.nodes.filter((x) => x.type === "merge" && (x.data?.config?.mode ?? "all") === "all")) {
    const sources = graph.edges.filter((e) => e.target === n.id).map((e) => byId.get(e.source));
    if (sources.some((s) => s && isBranching(s.type, s.data?.config))) {
      issues.push({ level: "error", nodeId: n.id, message: "Merge (wait for all) can't take inputs straight from a Condition or Switch. Use 'Continue on any input'." });
    }
    if (sources.length < 2) issues.push({ level: "warning", nodeId: n.id, message: "Merge has fewer than 2 inputs." });
  }

  if (triggers.length === 1) {
    const reach = reachableFrom(graph, triggers[0].id);
    for (const n of graph.nodes) if (!reach.has(n.id)) issues.push({ level: "warning", nodeId: n.id, message: "Not connected to the trigger; it will not run." });

    // Loops need a condition to exit, otherwise they spin until the recursion limit.
    const ids = graph.nodes.map((n) => n.id).filter((id) => reach.has(id));
    for (const comp of sccs(ids, graph.edges)) {
      const isLoop = comp.length > 1 || graph.edges.some((e) => e.source === comp[0] && e.target === comp[0]);
      if (isLoop && !comp.some((id) => { const x = byId.get(id); return !!x && isBranching(x.type, x.data?.config); })) {
        issues.push({ level: "warning", nodeId: comp[0], message: "Loop without a Condition: it will run until the recursion limit." });
      }
    }
  }

  return issues;
}
