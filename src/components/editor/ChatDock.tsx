"use client";

import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useReactFlow } from "@xyflow/react";
import { AlertCircle, ArrowUp, Check, ChevronDown, ChevronRight, Loader2, Redo2, Settings2, Sparkles, Square, Trash2, Undo2, X } from "lucide-react";
import type { WorkflowGraph } from "@/engine/types";
import type { AssistantEvent } from "@/lib/assistant";
import { api, cn } from "@/components/ui";
import { ModelPicker } from "@/components/ModelPicker";
import { PROVIDERS } from "@/lib/llm/models";
import { toGraph, useEditor, type FlowNode } from "./store";
import { clearAssistantPrompt, peekAssistantPrompt } from "./assistantHandoff";

interface Snapshot {
  graph: WorkflowGraph;
  name: string;
  description: string;
}

interface Msg {
  id: number;
  role: "user" | "assistant";
  content: string;
  status?: "working" | "done" | "error" | "stopped";
  steps?: { text: string; ok: boolean }[];
  before?: Snapshot;
  after?: Snapshot;
  undone?: boolean;
}

const snapshot = (): Snapshot => {
  const s = useEditor.getState();
  return { graph: toGraph(s.nodes, s.edges), name: s.meta.name, description: s.meta.description };
};

interface ModelInfo {
  agentDefault: { provider: string; model: string };
  providers: Record<string, { configured: boolean; host?: string }>;
}

/** The assistant's model is a personal preference, kept across workflows; empty = the agent's default. */
const MODEL_KEY = "agentflow.assistantModel";
const providerLabel = (id: string) => PROVIDERS.find((p) => p.id === id)?.label ?? id;

/** Replace the canvas with a graph, keeping React Flow's measurements for nodes that still exist. */
function applySnapshot(snap: Snapshot) {
  const { nodes: current, selectedId, setNodes, setEdges, setMeta, meta, select } = useEditor.getState();
  const byId = new Map(current.map((n) => [n.id, n]));
  setNodes(() =>
    snap.graph.nodes.map((n): FlowNode => {
      const data = { ...(n.data.label ? { label: n.data.label } : {}), config: n.data.config };
      const old = byId.get(n.id);
      return old && old.type === n.type ? { ...old, position: n.position, data } : { id: n.id, type: n.type, position: n.position, data };
    }),
  );
  setEdges(() => snap.graph.edges.map((e) => ({ ...e, sourceHandle: e.sourceHandle ?? undefined, targetHandle: e.targetHandle ?? undefined })));
  if (snap.name !== meta.name || snap.description !== meta.description) setMeta({ name: snap.name, description: snap.description });
  if (selectedId && !snap.graph.nodes.some((n) => n.id === selectedId)) select(null);
}

/** Bold (**x**) and inline code (`x`) only; replies are short plain text. */
function RichText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    parts.push(text.slice(last, m.index));
    parts.push(m[1] ? <strong key={m.index}>{m[1]}</strong> : <code key={m.index} className="rounded bg-surface-2 px-1 font-mono text-[11px]">{m[2]}</code>);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return <div className="whitespace-pre-wrap break-words">{parts}</div>;
}

export function ChatDock() {
  const { fitView } = useReactFlow();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [showSteps, setShowSteps] = useState<Record<number, boolean>>({});
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** Fit the graph into the canvas area above the open dock, so the result isn't hidden behind it. */
  const fit = () =>
    requestAnimationFrame(() => {
      const bottom = (panel.current?.offsetHeight ?? 0) + 32;
      void fitView({ padding: { top: "48px", left: "48px", right: "48px", bottom: `${Math.max(48, bottom)}px` }, maxZoom: 1, duration: 300 });
    });
  const nextId = useRef(1);
  const nodeCount = useEditor((s) => s.nodes.length);
  const workflowId = useEditor((s) => s.meta.id);
  const working = msgs.some((m) => m.status === "working");
  const [choice, setChoice] = useState({ provider: "", model: "" });
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const [showModel, setShowModel] = useState(false);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(MODEL_KEY) ?? "null") as { provider?: string; model?: string } | null;
      if (saved?.provider) setChoice({ provider: saved.provider, model: saved.model ?? "" });
    } catch {
      // ignore a corrupt value
    }
  }, []);
  useEffect(() => {
    if (open && workflowId && !info) api<ModelInfo>(`/api/workflows/${workflowId}/assistant`).then(setInfo).catch(() => {});
  }, [open, workflowId, info]);

  const pickModel = (provider: string, model: string) => {
    setChoice({ provider, model });
    localStorage.setItem(MODEL_KEY, JSON.stringify({ provider, model }));
  };
  const active = choice.provider && choice.model.trim() ? choice : info?.agentDefault;
  const activeProvider = active ? info?.providers[active.provider] : undefined;

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [msgs]);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  useEffect(() => () => abort.current?.abort(), []);

  const patch = (id: number, fn: (m: Msg) => Msg) => setMsgs((ms) => ms.map((m) => (m.id === id ? fn(m) : m)));

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || working) return;
    setInput("");
    const before = snapshot();
    const userMsg: Msg = { id: nextId.current++, role: "user", content };
    const reply: Msg = { id: nextId.current++, role: "assistant", content: "", status: "working", steps: [], before };
    // History for the model: prior turns as text, noting turns the user undid.
    const history = [...msgs.filter((m) => m.status !== "error" && (m.role === "user" || m.content)), userMsg].map((m) => ({
      role: m.role,
      content: m.undone ? `${m.content}\n\n(The user undid these changes.)` : m.content,
    }));
    setMsgs((ms) => [...ms, userMsg, reply]);

    const ctrl = new AbortController();
    abort.current = ctrl;
    let changed = false;
    const startCount = before.graph.nodes.length;
    try {
      const res = await fetch(`/api/workflows/${workflowId}/assistant`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: history,
          graph: before.graph,
          name: before.name,
          description: before.description,
          ...(choice.provider && choice.model.trim() ? { provider: choice.provider, model: choice.model.trim() } : {}),
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line) as AssistantEvent;
          if (ev.type === "step") patch(reply.id, (m) => ({ ...m, steps: [...(m.steps ?? []), { text: ev.text, ok: ev.ok }] }));
          else if (ev.type === "graph") {
            changed = true;
            applySnapshot({ graph: ev.graph, name: ev.name, description: ev.description });
          } else if (ev.type === "done") patch(reply.id, (m) => ({ ...m, content: ev.reply, status: "done" }));
          else if (ev.type === "error") patch(reply.id, (m) => ({ ...m, content: ev.message, status: "error" }));
        }
      }
      patch(reply.id, (m) => (m.status === "working" ? { ...m, status: "error", content: "The connection closed before the assistant finished." } : m));
    } catch (e) {
      const stopped = ctrl.signal.aborted;
      patch(reply.id, (m) => ({ ...m, status: stopped ? "stopped" : "error", content: stopped ? "Stopped." : (e as Error).message }));
    } finally {
      abort.current = null;
      if (changed) {
        patch(reply.id, (m) => ({ ...m, after: snapshot() }));
        if (useEditor.getState().nodes.length !== startCount) fit();
      }
    }
  };

  // A workflow created with "Describe with AI" arrives with a queued request: open and start building.
  const startQueued = useEffectEvent((prompt: string) => {
    clearAssistantPrompt(workflowId);
    setOpen(true);
    void send(prompt);
  });
  useEffect(() => {
    const prompt = workflowId ? peekAssistantPrompt(workflowId) : null;
    if (!prompt) return;
    // Deferred so React Strict Mode's mount/unmount/mount in dev sends it once, not twice.
    const t = setTimeout(() => startQueued(prompt), 0);
    return () => clearTimeout(t);
  }, [workflowId]);

  const toggleUndo = (m: Msg) => {
    if (!m.before || !m.after) return;
    applySnapshot(m.undone ? m.after : m.before);
    patch(m.id, (x) => ({ ...x, undone: !x.undone }));
    fit();
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(input);
    } else if (e.key === "Escape") setOpen(false);
  };

  const suggestions =
    nodeCount <= 2
      ? ["Summarize the input text with an LLM and return the summary", "Classify support emails by urgency and draft a reply for urgent ones", "Fetch a URL, then extract the title and key points as JSON"]
      : ["Explain what this workflow does", "Add a note to every node explaining it", "Tidy up the layout"];

  // The last assistant turn that changed the graph is the only one that can be undone safely.
  const undoableId = [...msgs].reverse().find((m) => m.after)?.id;

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm text-fg shadow-lg transition hover:border-accent hover:shadow-xl"
      >
        <Sparkles size={15} className="text-accent-ink" />
        {working ? "Assistant is working…" : "Ask AI to build or change this workflow"}
        {working && <Loader2 size={13} className="animate-spin text-muted" />}
      </button>
    );
  }

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Workflow assistant"
      className="absolute bottom-4 left-1/2 z-10 flex max-h-[min(520px,55%)] w-[min(460px,calc(100%-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-border bg-surface text-fg shadow-2xl"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Sparkles size={14} className="text-accent-ink" />
        <span className="text-sm font-semibold">Workflow assistant</span>
        <button
          onClick={() => setShowModel((v) => !v)}
          className="min-w-0 truncate rounded px-1 font-mono text-[11px] text-muted hover:bg-surface-2 hover:text-fg"
          title="Choose the model the assistant uses"
        >
          {active ? `${active.model}${choice.provider ? "" : " (agent default)"}` : "…"}
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            onClick={() => setShowModel((v) => !v)}
            className={cn("rounded p-1 text-muted hover:bg-surface-2 hover:text-fg", showModel && "bg-surface-2 text-fg")}
            title="Model"
            aria-label="Choose model"
            aria-expanded={showModel}
          >
            <Settings2 size={13} />
          </button>
          {msgs.length > 0 && !working && (
            <button onClick={() => setMsgs([])} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg" title="Clear conversation" aria-label="Clear conversation">
              <Trash2 size={13} />
            </button>
          )}
          <button onClick={() => setOpen(false)} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg" title="Minimize (Esc)" aria-label="Minimize">
            <X size={14} />
          </button>
        </div>
      </div>

      {showModel && (
        <div className="space-y-1.5 border-b border-border bg-surface-2/40 px-3 py-2.5">
          <ModelPicker provider={choice.provider} model={choice.model} onChange={pickModel} allowDefault />
          <p className="text-[11px] text-muted">
            {choice.provider
              ? "Used for this assistant only, in every workflow. Workflow nodes keep their own models."
              : info
                ? `Using the agent's default: ${providerLabel(info.agentDefault.provider)} · ${info.agentDefault.model}.`
                : "Using the agent's default model."}
            {active?.provider === "openai" && activeProvider?.host && ` OpenAI-compatible requests go to ${activeProvider.host} (change it in Settings).`}
            {active?.provider === "ollama" && activeProvider?.host && ` Ollama at ${activeProvider.host}.`}
          </p>
          {activeProvider && !activeProvider.configured && (
            <p className="text-[11px] text-danger">
              {providerLabel(active!.provider)} has no API key yet. Add it in{" "}
              <a href={`/settings?tab=models#provider-${active!.provider}`} className="underline">
                Settings
              </a>
              .
            </p>
          )}
          <p className="text-[11px] text-muted">Tip: larger models build better workflows and need fewer retries. Small free tiers may hit rate limits.</p>
        </div>
      )}

      <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 text-[13px] leading-relaxed">
        {msgs.length === 0 && (
          <div className="space-y-2">
            <p className="text-muted">
              Describe a workflow to build, or a change to make. I edit the canvas directly, and you can undo each turn.
            </p>
            <div className="flex flex-col gap-1.5">
              {suggestions.map((s) => (
                <button key={s} onClick={() => void send(s)} className="rounded-md border border-border px-2.5 py-1.5 text-left text-xs hover:border-accent hover:bg-surface-2">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="ml-8 rounded-lg bg-accent/10 px-3 py-2">
              <RichText text={m.content} />
            </div>
          ) : (
            <div key={m.id} className="mr-4 space-y-1.5">
              {!!m.steps?.length && (
                <div className="rounded-md border border-border bg-surface-2/50">
                  <button
                    onClick={() => setShowSteps((s) => ({ ...s, [m.id]: !(s[m.id] ?? m.status === "working") }))}
                    className="flex w-full items-center gap-1.5 px-2 py-1 text-[11px] text-muted hover:text-fg"
                  >
                    {(showSteps[m.id] ?? m.status === "working") ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    {m.status === "working" ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                    {m.status === "working" ? m.steps.at(-1)!.text : `${m.steps.filter((s) => s.ok).length} steps`}
                  </button>
                  {(showSteps[m.id] ?? m.status === "working") && (
                    <ul className="space-y-0.5 border-t border-border px-2 py-1.5 font-mono text-[11px]">
                      {m.steps.map((s, i) => (
                        <li key={i} className={cn("break-words", s.ok ? "text-muted" : "text-warning")}>
                          {s.ok ? "✓" : "↻"} {s.text}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {m.status === "working" && !m.steps?.length && (
                <div className="flex items-center gap-2 text-muted">
                  <Loader2 size={13} className="animate-spin" /> Thinking…
                </div>
              )}
              {m.content && (
                <div className={cn(m.status === "error" && "flex gap-1.5 text-danger", m.status === "stopped" && "text-muted")}>
                  {m.status === "error" && <AlertCircle size={14} className="mt-0.5 shrink-0" />}
                  <RichText text={m.content} />
                </div>
              )}
              {m.after && m.id === undoableId && !working && (
                <button onClick={() => toggleUndo(m)} className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg">
                  {m.undone ? <Redo2 size={12} /> : <Undo2 size={12} />} {m.undone ? "Redo changes" : "Undo changes"}
                </button>
              )}
              {m.after && m.id !== undoableId && m.undone && <span className="text-[11px] text-muted">Undone</span>}
            </div>
          ),
        )}
      </div>

      <div className="border-t border-border p-2">
        <div className="flex items-end gap-2 rounded-lg border border-border bg-surface px-2 py-1.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
            rows={Math.min(5, Math.max(1, input.split("\n").length))}
            placeholder={nodeCount <= 2 ? "e.g. Translate the input to French, then email it via webhook" : "e.g. Add a step that checks the reply for profanity"}
            className="max-h-32 min-h-[22px] flex-1 resize-none bg-transparent text-[13px] outline-none placeholder:text-muted/70"
            aria-label="Message the workflow assistant"
          />
          {working ? (
            <button onClick={() => abort.current?.abort()} className="rounded-md bg-surface-2 p-1.5 text-fg hover:bg-border" title="Stop" aria-label="Stop">
              <Square size={13} />
            </button>
          ) : (
            <button onClick={() => void send(input)} disabled={!input.trim()} className="rounded-md bg-accent p-1.5 text-accent-fg disabled:opacity-40" title="Send (Enter)" aria-label="Send">
              <ArrowUp size={14} />
            </button>
          )}
        </div>
        <p className="mt-1 px-1 text-[10px] text-muted">Enter to send · Shift+Enter for a new line · changes save automatically</p>
      </div>
    </div>
  );
}
