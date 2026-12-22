"use client";

import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import Link from "next/link";
import { nanoid } from "nanoid";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useNodesInitialized,
  useReactFlow,
  type Connection,
  type Edge,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import { AlertTriangle, ArrowLeft, Check, History, Loader2, Play, TerminalSquare, Upload } from "lucide-react";
import { NODE_META_MAP, defaultConfig } from "@/engine/nodes/meta";
import type { GraphIssue } from "@/engine/validate";
import type { RunEvent, WorkflowGraph } from "@/engine/types";
import { Badge, Button, api, cn } from "@/components/ui";
import { FlowNode as FlowNodeComponent } from "./FlowNode";
import { Palette, DRAG_MIME } from "./Palette";
import { ConfigPanel } from "./ConfigPanel";
import { RunPanel } from "./RunPanel";
import { ChatDock } from "./ChatDock";
import { PublishDialog, VersionsDialog, handleChangeError, type EditorView } from "./Versions";
import { toGraph, useEditor, type DraftState, type FlowNode, type Lookups, type WorkflowMeta } from "./store";

const nodeTypes = Object.fromEntries(Object.keys(NODE_META_MAP).map((t) => [t, FlowNodeComponent]));
const defaultEdgeOptions = { markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 } };

type EditorProps = { meta: WorkflowMeta; agentName: string; graph: WorkflowGraph; issues: GraphIssue[]; draft: DraftState };

export function WorkflowEditor(props: EditorProps) {
  return (
    <ReactFlowProvider>
      <EditorInner {...props} />
    </ReactFlowProvider>
  );
}

function usePrefersDark() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setDark(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return dark;
}

function EditorInner({ meta: initialMeta, agentName, graph, issues: initialIssues, draft: initialDraft }: EditorProps) {
  const { screenToFlowPosition, getViewport, fitView } = useReactFlow();
  const dark = usePrefersDark();
  // Initialize the store before the first render (the page keys this component by workflow id).
  useState(() => {
    useEditor.getState().init(initialMeta, graph, initialIssues, initialDraft);
    return true;
  });
  const [showRun, setShowRun] = useState(false);
  const [dialog, setDialog] = useState<"publish" | "versions" | null>(null);
  const eventSource = useRef<EventSource | null>(null);

  const nodes = useEditor((s) => s.nodes);
  const edges = useEditor((s) => s.edges);
  const meta = useEditor((s) => s.meta);
  const dirty = useEditor((s) => s.dirty);
  const saving = useEditor((s) => s.saving);
  const saveError = useEditor((s) => s.saveError);
  const issues = useEditor((s) => s.issues);
  const draft = useEditor((s) => s.draft);
  const conflict = useEditor((s) => s.conflict);
  const runStatus = useEditor((s) => s.run.status);
  const runningNodes = useEditor((s) => s.run.nodeStatus);
  const { setNodes, setEdges, select, setSaveState, setLookups, resetRun, applyRunEvent, setDraftState } = useEditor.getState();

  useEffect(() => {
    api<Lookups>("/api/meta").then(setLookups).catch(() => {});
    const es = eventSource;
    return () => es.current?.close();
  }, [setLookups]);

  // Fit once nodes are measured and the side panels have laid out.
  const nodesInitialized = useNodesInitialized();
  const fitted = useRef(false);
  useEffect(() => {
    if (!nodesInitialized || fitted.current) return;
    fitted.current = true;
    requestAnimationFrame(() => void fitView({ padding: 48, maxZoom: 1 }));
  }, [nodesInitialized, fitView]);

  // ---- saving ----
  // Saves go to the draft. Each names the revision it's based on; when someone else saved first the
  // server refuses it, and autosave stops until the conflict banner is answered.
  const save = useCallback(async (): Promise<boolean> => {
    const s = useEditor.getState();
    if (!s.meta.id || s.conflict) return false;
    setSaveState({ saving: true, dirty: false, saveError: undefined });
    try {
      const res = await api<EditorView>(`/api/workflows/${s.meta.id}`, {
        method: "PUT",
        json: {
          name: s.meta.name || "Untitled",
          description: s.meta.description,
          enabled: s.meta.enabled,
          recursionLimit: s.meta.recursionLimit,
          traceEnabled: s.meta.traceEnabled,
          auditEnabled: s.meta.auditEnabled,
          graph: toGraph(s.nodes, s.edges),
          baseRevision: s.draft.draftRevision,
        },
      });
      setSaveState({ saving: false, issues: res.issues });
      setDraftState(res.draft);
      return true;
    } catch (e) {
      const msg = handleChangeError(e);
      setSaveState({ saving: false, dirty: true, saveError: msg ?? undefined });
      return false;
    }
  }, [setSaveState, setDraftState]);

  useEffect(() => {
    if (!dirty || saving || conflict) return;
    const t = setTimeout(save, 700);
    return () => clearTimeout(t);
  }, [dirty, saving, conflict, nodes, edges, meta, save]);

  // Warn before leaving with edits the server doesn't have yet.
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      const s = useEditor.getState();
      if (s.dirty || s.saving) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  /** Conflict: replace the canvas with what's saved on the server. */
  const loadTheirs = async () => {
    const res = await api<EditorView>(`/api/workflows/${initialMeta.id}`);
    useEditor.getState().loadGraph(res.graph, res.issues, res.draft);
  };

  /** Conflict: save this canvas over theirs. */
  const keepMine = () => {
    const s = useEditor.getState();
    if (!s.conflict) return;
    setDraftState({ ...s.draft, draftRevision: s.conflict.draftRevision });
    s.setConflict(null);
    setSaveState({ dirty: true });
  };

  const openPublish = async () => {
    if (useEditor.getState().dirty && !(await save())) return;
    setDialog("publish");
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  // ---- graph editing ----
  const onNodesChange: OnNodesChange<FlowNode> = useCallback(
    (changes) => {
      const meaningful = changes.toArray().some((c) => c.type !== "select" && c.type !== "dimensions" && !(c.type === "position" && c.dragging));
      const removed = changes.getByType("remove").map((c) => c.id);
      setNodes((ns) => changes.applyTo(ns), meaningful);
      if (removed.length) {
        setEdges((es) => es.filter((e) => !removed.includes(e.source) && !removed.includes(e.target)));
        if (removed.includes(useEditor.getState().selectedId ?? "")) select(null);
      }
    },
    [setNodes, setEdges, select],
  );

  const onEdgesChange: OnEdgesChange = useCallback(
    (changes) => {
      const meaningful = changes.toArray().some((c) => c.type !== "select");
      setEdges((es) => changes.applyTo(es), meaningful);
    },
    [setEdges],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (c.source === c.target) return;
      setEdges((es) => {
        if (es.some((e) => e.source === c.source && e.target === c.target && (e.sourceHandle ?? null) === (c.sourceHandle ?? null))) return es;
        return addEdge({ ...c, id: `e_${nanoid(8)}` }, es);
      });
    },
    [setEdges],
  );

  const addNode = useCallback(
    (type: string, position?: { x: number; y: number }) => {
      const id = `${type}_${nanoid(6)}`;
      let pos = position;
      if (!pos) {
        const { x, y, zoom } = getViewport();
        const el = document.querySelector(".react-flow");
        const w = el?.clientWidth ?? 800;
        const h = el?.clientHeight ?? 600;
        pos = { x: (w / 2 - x) / zoom - 115, y: (h / 2 - y) / zoom - 40 };
        // Step down until the new node doesn't overlap an existing one (nodes are ~230×90).
        const existing = useEditor.getState().nodes;
        const overlaps = (p: { x: number; y: number }) => existing.some((n) => Math.abs(n.position.x - p.x) < 250 && Math.abs(n.position.y - p.y) < 110);
        for (let i = 0; i < 20 && overlaps(pos); i++) pos = { x: pos.x, y: pos.y + 120 };
      }
      setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { id, type, position: pos!, selected: true, data: { config: defaultConfig(type) } }]);
      select(id);
    },
    [getViewport, setNodes, select],
  );

  const deleteNode = useCallback(
    (id: string) => {
      setNodes((ns) => ns.filter((n) => n.id !== id));
      setEdges((es) => es.filter((e) => e.source !== id && e.target !== id));
      select(null);
    },
    [setNodes, setEdges, select],
  );

  const onDrop = (e: DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_MIME);
    if (!type) return;
    e.preventDefault();
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNode(type, { x: p.x - 115, y: p.y - 30 });
  };

  // ---- running ----
  const listen = useCallback(
    /** keep: a resumed run streams only what happens after the pause, so add to the current view. */
    (runId: string, opts: { keep?: boolean } = {}) => {
      eventSource.current?.close();
      if (!opts.keep) resetRun(runId);
      const es = new EventSource(`/api/runs/${runId}/stream`);
      eventSource.current = es;
      es.onmessage = (m) => {
        const ev = JSON.parse(m.data) as RunEvent;
        applyRunEvent(ev);
        if (ev.type === "run_finished" || ev.type === "run_waiting") es.close();
      };
      es.onerror = () => {
        if (useEditor.getState().run.status !== "running") es.close();
      };
    },
    [resetRun, applyRunEvent],
  );

  // Load the most recent run on open so node outputs (Input data panel) are available without re-running.
  useEffect(() => {
    let cancelled = false;
    api<{ id: string }[]>(`/api/workflows/${initialMeta.id}/runs`)
      .then((runs) => {
        if (!cancelled && runs[0] && !useEditor.getState().run.runId) listen(runs[0].id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialMeta.id, listen]);

  const runWorkflow = useCallback(
    async (input: unknown, sessionId: string) => {
      setShowRun(true);
      if (useEditor.getState().dirty && !(await save())) return;
      try {
        // The editor runs what's on the canvas: the draft, when there is one.
        const { runId } = await api<{ runId: string }>(`/api/workflows/${useEditor.getState().meta.id}/run`, { method: "POST", json: { input, sessionId, draft: true } });
        listen(runId);
      } catch (e) {
        resetRun();
        const details = (e as { details?: { message: string }[] }).details;
        applyRunEvent({ type: "run_finished", status: "failed", error: details?.map((d) => d.message).join("\n") || (e as Error).message, at: Date.now() });
      }
    },
    [save, listen, resetRun, applyRunEvent],
  );

  /** Continue the failed run from the step that failed, with what's on the canvas (saved first). */
  const retry = useCallback(async (): Promise<string | null> => {
    const runId = useEditor.getState().run.runId;
    if (!runId) return null;
    if (useEditor.getState().dirty && !(await save())) return "Save your changes first.";
    try {
      await api(`/api/runs/${runId}/retry`, { method: "POST", json: { from: "editor" } });
      // The same run continues: keep what the failed attempt showed and add to it.
      listen(runId, { keep: true });
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }, [save, listen]);

  const cancel = async () => {
    const runId = useEditor.getState().run.runId;
    if (runId) await api(`/api/runs/${runId}/cancel`, { method: "POST" });
  };

  const quickRun = () => {
    setShowRun(true);
    const trig = nodes.find((n) => n.type === "trigger");
    void runWorkflow(trig?.data.config.sampleInput ?? {}, "default");
  };

  const styledEdges: Edge[] = edges.map((e) => {
    const active = runningNodes[e.target] === "running" && runningNodes[e.source] === "succeeded";
    const isCondition = e.sourceHandle === "true" || e.sourceHandle === "false";
    return {
      ...e,
      animated: active,
      label: isCondition ? e.sourceHandle : undefined,
      labelStyle: { fontSize: 10, fill: "var(--text-muted)" },
      labelBgStyle: { fill: "var(--surface)" },
    };
  });

  const errorCount = issues.filter((i) => i.level === "error").length;
  const hasTrigger = nodes.some((n) => n.type === "trigger");

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-surface px-3">
        <Link href={`/agents/${meta.agentId || initialMeta.agentId}`} className="flex items-center gap-1 text-xs text-muted hover:text-fg">
          <ArrowLeft size={14} /> {agentName}
        </Link>
        <span className="text-border-strong">/</span>
        <input
          value={meta.name}
          onChange={(e) => useEditor.getState().setMeta({ name: e.target.value })}
          className="min-w-0 rounded bg-transparent px-1 text-sm font-semibold outline-none focus:bg-surface-2"
          aria-label="Workflow name"
        />
        <span className="flex items-center gap-1 text-xs text-muted">
          {saving ? (
            <>
              <Loader2 size={12} className="animate-spin" /> Saving
            </>
          ) : saveError ? (
            <span className="text-danger">Save failed: {saveError}</span>
          ) : dirty ? (
            "Unsaved"
          ) : (
            <>
              <Check size={12} /> Saved
            </>
          )}
        </span>
        {draft.hasDraft ? (
          <button onClick={() => setDialog("versions")} className="flex items-center gap-1.5 text-xs text-muted hover:text-fg" title={`Unpublished changes. Triggers, the run API and other workflows run v${draft.version} until you publish.`}>
            <Badge tone="warning">draft</Badge> v{draft.version} is live
          </button>
        ) : (
          <button onClick={() => setDialog("versions")} title="Triggers, the run API and other workflows run this version">
            <Badge tone="success">live · v{draft.version}</Badge>
          </button>
        )}
        {!meta.enabled && <Badge tone="warning">disabled</Badge>}
        <div className="ml-auto flex items-center gap-2">
          {issues.length > 0 && (
            <button onClick={() => select(null)} className="flex items-center gap-1 text-xs">
              <AlertTriangle size={13} className={errorCount ? "text-danger" : "text-warning"} />
              <span className={errorCount ? "text-danger" : "text-warning"}>
                {errorCount ? `${errorCount} error${errorCount > 1 ? "s" : ""}` : `${issues.length} warning${issues.length > 1 ? "s" : ""}`}
              </span>
            </button>
          )}
          <Button size="sm" variant={showRun ? "secondary" : "ghost"} onClick={() => setShowRun((v) => !v)}>
            <TerminalSquare size={14} /> Console
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDialog("versions")}>
            <History size={14} /> Versions
          </Button>
          <Button size="sm" variant="primary" onClick={quickRun} disabled={runStatus === "running" || errorCount > 0 || !!conflict} title={draft.hasDraft ? "Runs your unpublished draft" : undefined}>
            {runStatus === "running" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} {draft.hasDraft ? "Run draft" : "Run"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void openPublish()}
            disabled={!(draft.hasDraft || dirty) || errorCount > 0 || !!conflict || saving}
            title={errorCount > 0 ? "Fix the errors before publishing" : undefined}
          >
            <Upload size={13} /> Publish
          </Button>
        </div>
      </header>
      {conflict && (
        <div className="flex items-center gap-3 border-b border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          <AlertTriangle size={14} className="shrink-0 text-warning" />
          <span className="min-w-0 flex-1">
            {conflict.message} Your edits here aren&apos;t saved. Load the saved version (your edits are lost), or keep yours (theirs are replaced).
          </span>
          <Button size="sm" variant="secondary" onClick={() => void loadTheirs()}>
            Load saved version
          </Button>
          <Button size="sm" variant="ghost" onClick={keepMine}>
            Keep mine
          </Button>
        </div>
      )}
      <PublishDialog open={dialog === "publish"} onClose={() => setDialog(null)} />
      <VersionsDialog open={dialog === "versions"} onClose={() => setDialog(null)} />

      <div className="flex min-h-0 flex-1">
        <Palette onAdd={(t) => addNode(t)} hasTrigger={hasTrigger} />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className={cn("relative min-h-0 flex-1", dark && "dark")} onDragOver={(e) => (e.preventDefault(), (e.dataTransfer.dropEffect = "move"))} onDrop={onDrop}>
            <ReactFlow<FlowNode>
                nodes={nodes}
                edges={styledEdges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onNodeClick={(_, n) => select(n.id)}
                onPaneClick={() => select(null)}
                defaultEdgeOptions={defaultEdgeOptions}
                deleteKeyCode={["Backspace", "Delete"]}
                fitView
                fitViewOptions={{ padding: 48, maxZoom: 1 }}
                minZoom={0.2}
                proOptions={{ hideAttribution: true }}
              >
                <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
                <Controls showInteractive={false} />
                <MiniMap pannable zoomable nodeColor={(n) => NODE_META_MAP[n.type ?? ""]?.color ?? "#888"} className="!rounded-lg !border !border-border" style={{ width: 150, height: 96 }} />
            </ReactFlow>
            <ChatDock />
          </div>
          {showRun && <RunPanel onRun={runWorkflow} onCancel={cancel} onLoadRun={(id) => listen(id)} onResumed={(id) => listen(id, { keep: true })} onRetry={retry} onClose={() => setShowRun(false)} />}
        </div>
        <ConfigPanel onDelete={deleteNode} />
      </div>
    </div>
  );
}
