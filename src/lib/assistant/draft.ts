import { NODE_META_MAP, NOTES_FIELD, commonFields, defaultConfig, isBranching, nodeOutputs, type FieldDef } from "@/engine/nodes/meta";
import { validateGraph } from "@/engine/validate";
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "@/engine/types";

/**
 * An in-memory working copy of a workflow that the assistant edits through checked operations.
 * Every operation validates its input against the node catalog and throws an Error whose message
 * tells the model how to fix the call; the caller turns that into the tool result.
 */

export interface AssistantLookups {
  knowledgeBases: { id: string; name: string }[];
  workflows: { id: string; name: string }[];
  mcpServers: { id: string; name: string; tools: string[] }[];
  emailAccounts?: { id: string; name: string }[];
}

const COL = 270; // horizontal distance between layers (nodes are ~230 wide)
const ROW = 140; // vertical distance between siblings (nodes are ~90 tall)
const ID_RE = /^[a-z][a-z0-9_]{0,39}$/;
const PROVIDERS = ["", "anthropic", "openai", "ollama"];
const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;
/** What the template engine can resolve: a root plus .key / [0] / ["key"] segments. No expressions. */
const PATH_RE = /^(input|prev|nodes|vars|run)(\.[A-Za-z0-9_$-]+|\[(\d+|"[^"]*"|'[^']*')\])*$/;

export class Draft {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  name: string;
  description: string;
  /** Positions the user arranged (or auto_layout set); new nodes are fitted in around them. */
  private base = new Map<string, { x: number; y: number }>();
  /** Nodes added this turn; their positions are recomputed after every change. */
  private added = new Set<string>();
  /** Build-from-scratch mode: lay out the whole graph instead of fitting new nodes in. */
  private fresh: boolean;
  changed = false;

  constructor(graph: WorkflowGraph, meta: { name: string; description: string }, private lookups: AssistantLookups) {
    this.nodes = structuredClone(graph.nodes);
    this.edges = structuredClone(graph.edges);
    this.name = meta.name;
    this.description = meta.description;
    // An empty or starter workflow (trigger → output) is rebuilt rather than edited.
    this.fresh = this.nodes.length <= 2;
    this.rebase();
  }

  private rebase() {
    this.base = new Map(this.nodes.map((n) => [n.id, { ...n.position }]));
    this.added.clear();
  }

  graph(): WorkflowGraph {
    return { nodes: this.nodes, edges: this.edges };
  }

  node(id: string): WorkflowNode {
    const n = this.nodes.find((x) => x.id === id);
    if (!n) throw new Error(`No node "${id}". Existing ids: ${this.nodes.map((x) => x.id).join(", ")}`);
    return n;
  }

  private trigger() {
    return this.nodes.find((n) => n.type === "trigger");
  }

  private freshId(type: string) {
    for (let i = 1; ; i++) {
      const id = `${type}_${i}`;
      if (!this.nodes.some((n) => n.id === id)) return id;
    }
  }

  // ---- config checking ----

  private fieldsFor(type: string): FieldDef[] {
    return [...NODE_META_MAP[type].fields, NOTES_FIELD, ...commonFields(type)];
  }

  /** Resolve a lookup reference given as an id or a (case-insensitive) name. */
  private resolveRef(kind: "knowledge base" | "workflow" | "MCP server" | "email account", list: { id: string; name: string }[], v: unknown): string {
    const s = String(v ?? "").trim();
    const hit = list.find((x) => x.id === s) ?? list.find((x) => x.name.toLowerCase() === s.toLowerCase());
    if (!hit) {
      const avail = list.length ? list.map((x) => `"${x.name}" (${x.id})`).join(", ") : "none exist yet";
      throw new Error(`Unknown ${kind} "${s}". Available: ${avail}.`);
    }
    return hit.id;
  }

  private coerce(type: string, f: FieldDef, v: unknown): unknown {
    const where = `${type}.${f.key}`;
    const opts = f.options?.map((o) => o.value) ?? [];
    switch (f.kind) {
      case "text":
      case "textarea":
      case "code": {
        if (v === null || v === undefined) return "";
        const str = typeof v === "string" ? v : JSON.stringify(v);
        if (!f.raw) {
          for (const [, expr] of str.matchAll(PLACEHOLDER)) {
            if (!PATH_RE.test(expr.trim())) {
              throw new Error(
                `${where}: {{${expr}}} is not a valid placeholder. Placeholders are plain paths like {{prev.text}} or {{nodes.some_id.json.key}}, with no JavaScript (?., ??, ||, calls). For logic, add a transform (Code) node and reference its output.`,
              );
            }
          }
        }
        return str;
      }
      case "number": {
        const n = typeof v === "number" ? v : Number(v);
        if (!Number.isFinite(n)) throw new Error(`${where} must be a number.`);
        return n;
      }
      case "boolean":
        if (typeof v === "boolean") return v;
        if (v === "true" || v === "false") return v === "true";
        throw new Error(`${where} must be true or false.`);
      case "select":
        if (!opts.includes(String(v))) throw new Error(`${where} must be one of: ${opts.join(", ")}.`);
        return String(v);
      case "multiselect": {
        const arr = Array.isArray(v) ? v.map(String) : String(v).split(",").map((x) => x.trim()).filter(Boolean);
        const bad = arr.filter((x) => !opts.includes(x));
        if (bad.length) throw new Error(`${where}: unknown value(s) ${bad.join(", ")}. Allowed: ${opts.join(", ")}.`);
        return [...new Set(arr)];
      }
      case "json":
        if (typeof v === "string") {
          try {
            return JSON.parse(v);
          } catch {
            throw new Error(`${where} must be JSON (an object or array), not a string.`);
          }
        }
        return v;
      case "metadataFilter": {
        const shape = `${where} must be an object of metadata key → value, e.g. {"plan": "pro", "lang": ["en", "de"]}, or one {{placeholder}} that gives such an object.`;
        let filter = v;
        if (typeof v === "string") {
          if (/^\s*\{\{[^{}]+\}\}\s*$/.test(v)) return v.trim();
          try {
            filter = v.trim() ? JSON.parse(v) : {};
          } catch {
            throw new Error(shape);
          }
        }
        if (filter === null || filter === undefined) return {};
        if (typeof filter !== "object" || Array.isArray(filter)) throw new Error(shape);
        return filter;
      }
      case "provider":
        if (!PROVIDERS.includes(String(v ?? ""))) throw new Error(`${where} must be "" (agent default), anthropic, openai, or ollama.`);
        return String(v ?? "");
      case "model":
        return String(v ?? "");
      case "knowledgeBase":
        return v ? this.resolveRef("knowledge base", this.lookups.knowledgeBases, v) : "";
      case "workflow":
        return v ? this.resolveRef("workflow", this.lookups.workflows, v) : "";
      case "workflows":
        return (Array.isArray(v) ? v : [v]).filter(Boolean).map((x) => this.resolveRef("workflow", this.lookups.workflows, x));
      case "mcpServers":
        return (Array.isArray(v) ? v : [v]).filter(Boolean).map((x) => this.resolveRef("MCP server", this.lookups.mcpServers, x));
      case "emailAccount":
        return v ? this.resolveRef("email account", this.lookups.emailAccounts ?? [], v) : "";
    }
  }

  private checkConfig(type: string, patch: Record<string, unknown>): Record<string, unknown> {
    const fields = this.fieldsFor(type);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch ?? {})) {
      const f = fields.find((x) => x.key === k);
      if (!f) throw new Error(`"${k}" is not a ${type} field. Fields: ${fields.map((x) => x.key).join(", ")}.`);
      out[k] = this.coerce(type, f, v);
    }
    return out;
  }

  // ---- operations ----

  addNode(a: { id?: string; type: string; label?: string; config?: Record<string, unknown>; after?: string; afterHandle?: string }) {
    const meta = NODE_META_MAP[a.type];
    if (!meta) throw new Error(`Unknown node type "${a.type}". Types: ${Object.keys(NODE_META_MAP).join(", ")}.`);
    if (a.type === "trigger" && this.trigger()) throw new Error("The workflow already has a trigger; update it instead.");
    const id = a.id?.trim() || this.freshId(a.type);
    if (!ID_RE.test(id)) throw new Error(`Invalid id "${id}": use lowercase snake_case, e.g. classify_ticket.`);
    if (this.nodes.some((n) => n.id === id)) throw new Error(`A node with id "${id}" already exists.`);
    const config = { ...defaultConfig(a.type), ...this.checkConfig(a.type, a.config ?? {}) };
    if (a.after) this.node(a.after); // fail before adding anything
    this.nodes.push({ id, type: a.type, position: { x: 0, y: 0 }, data: { ...(a.label ? { label: a.label } : {}), config } });
    this.added.add(id);
    if (a.after) {
      try {
        this.connect({ source: a.after, target: id, handle: a.afterHandle });
      } catch (e) {
        this.nodes.pop(); // all or nothing
        this.added.delete(id);
        throw e;
      }
    }
    this.touch();
    return id;
  }

  updateNode(a: { id: string; label?: string; config?: Record<string, unknown>; resetConfig?: boolean }) {
    const n = this.node(a.id);
    const patch = this.checkConfig(n.type, a.config ?? {});
    n.data.config = a.resetConfig ? { ...defaultConfig(n.type), ...patch } : { ...n.data.config, ...patch };
    if (a.label !== undefined) n.data = a.label ? { ...n.data, label: a.label } : { config: n.data.config };
    this.touch(false);
  }

  deleteNode(id: string) {
    const n = this.node(id);
    if (n.type === "trigger") throw new Error("The trigger can't be deleted; update its config instead.");
    this.nodes = this.nodes.filter((x) => x.id !== id);
    this.edges = this.edges.filter((e) => e.source !== id && e.target !== id);
    this.added.delete(id);
    this.touch();
  }

  connect(a: { source: string; target: string; handle?: string }) {
    const s = this.node(a.source);
    const t = this.node(a.target);
    if (s.id === t.id) throw new Error("A node can't connect to itself.");
    const sMeta = NODE_META_MAP[s.type];
    const outputs = nodeOutputs(s.type, s.data.config);
    if (!outputs.length) throw new Error(`${sMeta.label} nodes have no outputs; nothing can follow "${s.id}".`);
    if (!NODE_META_MAP[t.type].inputs.length) throw new Error("Nothing can connect into the trigger.");
    let handle: string | null = null;
    if (isBranching(s.type, s.data.config)) {
      const h = String(a.handle ?? "");
      if (!outputs.includes(h)) throw new Error(`"${s.id}" is a ${sMeta.label}: say which branch with handle = ${outputs.map((o) => `"${o}"`).join(" or ")}.`);
      handle = h;
    }
    if (this.edges.some((e) => e.source === s.id && e.target === t.id && (e.sourceHandle ?? null) === handle)) return;
    this.edges.push({ id: `e_${s.id}${handle ? `_${handle}` : ""}_${t.id}`, source: s.id, target: t.id, sourceHandle: handle, targetHandle: null });
    this.touch();
  }

  disconnect(a: { source: string; target: string; handle?: string }) {
    const before = this.edges.length;
    this.edges = this.edges.filter((e) => !(e.source === a.source && e.target === a.target && (!a.handle || e.sourceHandle === a.handle)));
    if (this.edges.length === before) throw new Error(`There is no connection from "${a.source}" to "${a.target}".`);
    this.touch();
  }

  /** Remove everything except the trigger, to rebuild the workflow from scratch. */
  clear() {
    const t = this.trigger();
    this.nodes = t ? [t] : [];
    this.edges = [];
    this.fresh = true;
    this.touch(false);
  }

  setInfo(a: { name?: string; description?: string }) {
    if (a.name !== undefined) this.name = a.name.trim().slice(0, 100) || this.name;
    if (a.description !== undefined) this.description = a.description.slice(0, 1000);
    this.changed = true;
  }

  issues() {
    return validateGraph(this.graph());
  }

  /** Lay out the whole graph left-to-right in layers (longest path from the trigger). */
  autoLayout() {
    const order = this.topoOrder();
    const layer = new Map<string, number>();
    for (const id of order) {
      const parents = this.forwardEdges().filter((e) => e.target === id).map((e) => layer.get(e.source) ?? 0);
      layer.set(id, parents.length ? Math.max(...parents) + 1 : 0);
    }
    const byLayer = new Map<number, string[]>();
    for (const id of order) byLayer.set(layer.get(id)!, [...(byLayer.get(layer.get(id)!) ?? []), id]);
    const y = new Map<string, number>();
    for (const [l, ids] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
      // Keep children near their parents: sort by the average y of their parents, condition "true" above "false".
      const key = (id: string) => {
        const ins = this.forwardEdges().filter((e) => e.target === id && y.has(e.source));
        if (!ins.length) return 0;
        return ins.reduce((s, e) => s + y.get(e.source)! + (e.sourceHandle === "false" ? 1 : 0), 0) / ins.length;
      };
      const sorted = [...ids].sort((a, b) => key(a) - key(b));
      sorted.forEach((id, i) => y.set(id, (i - (sorted.length - 1) / 2) * ROW));
      for (const id of sorted) this.node(id).position = { x: l * COL, y: y.get(id)! + 100 };
    }
    this.rebase();
  }

  /** Called at the end of every operation that may need new positions. */
  private touch(layout = true) {
    this.changed = true;
    if (!layout) return;
    if (this.fresh) return this.autoLayout();
    this.placeNew();
  }

  /**
   * Fit this turn's new nodes in next to their parents. Recomputed from the base positions on every
   * change, so it doesn't matter in which order the model adds and connects things. Existing nodes
   * only move to make room when something is inserted in front of them.
   */
  private placeNew() {
    for (const n of this.nodes) {
      const b = this.base.get(n.id);
      if (b && !this.added.has(n.id)) n.position = { ...b };
    }
    const fwd = this.forwardEdges();
    const placed = new Set(this.nodes.filter((n) => !this.added.has(n.id)).map((n) => n.id));
    for (const id of this.topoOrder().filter((x) => this.added.has(x))) {
      const n = this.node(id);
      const parents = fwd.filter((e) => e.target === id && placed.has(e.source)).map((e) => this.node(e.source));
      const others = this.nodes.filter((x) => placed.has(x.id));
      if (parents.length) {
        n.position = { x: Math.max(...parents.map((p) => p.position.x)) + COL, y: parents.reduce((s, p) => s + p.position.y, 0) / parents.length };
        const after = this.downstream(id, fwd)
          .filter((x) => placed.has(x) && !this.added.has(x))
          .map((x) => this.node(x));
        const shift = after.length ? n.position.x + COL - Math.min(...after.map((d) => d.position.x)) : 0;
        if (shift > 0) for (const d of after) d.position = { ...d.position, x: d.position.x + shift };
      } else {
        // Not connected yet: park it below everything until it is.
        const maxY = others.length ? Math.max(...others.map((o) => o.position.y)) : 0;
        n.position = { x: others.length ? Math.min(...others.map((o) => o.position.x)) : 0, y: maxY + ROW };
      }
      for (let i = 0; i < 30 && others.some((o) => Math.abs(o.position.x - n.position.x) < 250 && Math.abs(o.position.y - n.position.y) < 110); i++) {
        n.position = { ...n.position, y: n.position.y + 120 };
      }
      placed.add(id);
    }
  }

  private downstream(id: string, edges: WorkflowEdge[]): string[] {
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const e of edges) if (e.source === cur && !seen.has(e.target) && e.target !== id) {
        seen.add(e.target);
        stack.push(e.target);
      }
    }
    return [...seen];
  }

  /** Edges minus loop back-edges (found by DFS from the trigger), so layering terminates. */
  private forwardEdges(): WorkflowEdge[] {
    const back = new Set<string>();
    const state = new Map<string, 1 | 2>();
    const visit = (id: string) => {
      state.set(id, 1);
      for (const e of this.edges.filter((x) => x.source === id)) {
        if (state.get(e.target) === 1) back.add(e.id);
        else if (!state.has(e.target)) visit(e.target);
      }
      state.set(id, 2);
    };
    const t = this.trigger();
    if (t) visit(t.id);
    for (const n of this.nodes) if (!state.has(n.id)) visit(n.id);
    return this.edges.filter((e) => !back.has(e.id));
  }

  private topoOrder(): string[] {
    const fwd = this.forwardEdges();
    const indeg = new Map(this.nodes.map((n) => [n.id, 0]));
    for (const e of fwd) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    const t = this.trigger();
    const queue = this.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id).sort((a, b) => (a === t?.id ? -1 : b === t?.id ? 1 : 0));
    const out: string[] = [];
    while (queue.length) {
      const id = queue.shift()!;
      out.push(id);
      for (const e of fwd.filter((x) => x.source === id)) {
        indeg.set(e.target, indeg.get(e.target)! - 1);
        if (indeg.get(e.target) === 0) queue.push(e.target);
      }
    }
    return out;
  }

  /** Compact view of the graph for the model: no positions, config keys only where they differ from defaults. */
  describe(): string {
    const nodes = this.nodes.map((n) => {
      const defaults = defaultConfig(n.type);
      const config = Object.fromEntries(Object.entries(n.data.config).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(defaults[k])));
      return { id: n.id, type: n.type, ...(n.data.label ? { label: n.data.label } : {}), config };
    });
    const edges = this.edges.map((e) => `${e.source}${e.sourceHandle ? `[${e.sourceHandle}]` : ""} -> ${e.target}`);
    return JSON.stringify({ name: this.name, description: this.description, nodes, edges }, null, 1);
  }
}
