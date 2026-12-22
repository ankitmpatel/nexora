"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Activity, ChevronDown, ExternalLink, History, Loader2, Play, RotateCcw, ShieldCheck, Square, Wrench } from "lucide-react";
import { Badge, Button, Input, Label, StatusDot, Textarea, api, cn, duration, formatTokens, formatUsd } from "@/components/ui";
import { NODE_META_MAP } from "@/engine/nodes/meta";
import { ApprovalCard } from "@/components/ApprovalCard";
import { useEditor } from "./store";
import { LocalTime, TimeAgo } from "@/components/Time";

interface RunRow {
  id: string;
  status: string;
  trigger: string;
  sessionId: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  inputTokens: number;
  outputTokens: number;
  llmCalls: number;
  costUsd: number | null;
  costIncomplete: boolean;
  traced: boolean;
  audited: boolean;
  workflowVersion: number | null;
  isDraft: boolean;
}

export function RunPanel({
  onRun,
  onCancel,
  onLoadRun,
  onResumed,
  onRetry,
  onClose,
}: {
  onRun: (input: unknown, sessionId: string) => void;
  onCancel: () => void;
  onLoadRun: (runId: string) => void;
  /** An approval let the paused run continue: follow it again. */
  onResumed: (runId: string) => void;
  /** Continue the failed run from the step that failed, with the canvas's settings. Resolves to an error message, or null. */
  onRetry: () => Promise<string | null>;
  onClose: () => void;
}) {
  const run = useEditor((s) => s.run);
  const nodes = useEditor((s) => s.nodes);
  const workflowId = useEditor((s) => s.meta.id);
  const trigger = nodes.find((n) => n.type === "trigger");
  const [tab, setTab] = useState<"run" | "history">("run");
  const [inputText, setInputText] = useState(() => JSON.stringify(trigger?.data.config.sampleInput ?? { text: "" }, null, 2));
  const [sessionId, setSessionId] = useState("default");
  const [inputErr, setInputErr] = useState("");
  const [history, setHistory] = useState<RunRow[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<{ runId: string; message: string } | null>(null);
  const retry = async () => {
    setRetrying(true);
    const message = await onRetry();
    setRetryError(message && run.runId ? { runId: run.runId, message } : null);
    setRetrying(false);
  };
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [run.log.length]);

  useEffect(() => {
    if (tab === "history") api<RunRow[]>(`/api/workflows/${workflowId}/runs`).then(setHistory).catch(() => {});
  }, [tab, workflowId, run.status]);

  const label = (id?: string) => {
    const n = nodes.find((x) => x.id === id);
    return n ? n.data.label || NODE_META_MAP[n.type ?? ""]?.label || n.id : id;
  };

  const start = () => {
    try {
      const input = inputText.trim() ? JSON.parse(inputText) : {};
      setInputErr("");
      onRun(input, sessionId);
    } catch (e) {
      setInputErr(`Invalid JSON: ${(e as Error).message}`);
    }
  };

  const running = run.status === "running" || run.status === "waiting";
  const streaming = Object.entries(run.tokens).filter(([id, t]) => t && run.nodeStatus[id] === "running");

  return (
    <div className="flex h-72 shrink-0 flex-col border-t border-border bg-surface">
      <div className="flex items-center gap-3 border-b border-border px-3 py-1.5">
        {(["run", "history"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={cn("flex items-center gap-1 text-xs font-medium capitalize", tab === t ? "text-fg" : "text-muted hover:text-fg")}>
            {t === "history" ? <History size={12} /> : <Play size={12} />} {t}
          </button>
        ))}
        {run.runId && (
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <StatusDot status={run.status} /> {run.status}
            <Link href={`/runs/${run.runId}`} className="inline-flex items-center gap-0.5 hover:text-fg">
              details <ExternalLink size={10} />
            </Link>
          </span>
        )}
        {run.total && run.total.llmCalls > 0 && (
          <span
            className="text-xs text-muted"
            title={`${run.total.inputTokens.toLocaleString()} input tokens (${run.total.cacheReadTokens.toLocaleString()} cached) · ${run.total.outputTokens.toLocaleString()} output tokens`}
          >
            {run.total.llmCalls} LLM call{run.total.llmCalls === 1 ? "" : "s"} · {formatTokens(run.total.inputTokens + run.total.outputTokens)} tok ·{" "}
            <span className="font-medium text-fg">{formatUsd(run.total.costUsd, run.total.costIncomplete)}</span>
          </span>
        )}
        <button onClick={onClose} className="ml-auto rounded p-1 text-muted hover:bg-surface-2" aria-label="Close run panel">
          <ChevronDown size={14} />
        </button>
      </div>

      {tab === "history" ? (
        <div className="flex-1 overflow-y-auto">
          {history.length === 0 && <p className="p-4 text-sm text-muted">No runs yet.</p>}
          {history.map((r) => (
            <button key={r.id} onClick={() => (onLoadRun(r.id), setTab("run"))} className="flex w-full items-center gap-3 border-b border-border px-3 py-1.5 text-left text-xs hover:bg-surface-2">
              <StatusDot status={r.status} />
              <span className="w-16 capitalize">{r.status}</span>
              <Badge>{r.trigger}</Badge>
              <span className="w-10 font-mono text-muted" title={r.isDraft ? "Ran the unpublished draft" : r.workflowVersion ? `Ran published version ${r.workflowVersion}` : undefined}>
                {r.isDraft ? "draft" : r.workflowVersion ? `v${r.workflowVersion}` : ""}
              </span>
              <span className="font-mono text-muted">{r.sessionId}</span>
              <span className="min-w-0 flex-1 truncate text-danger">{r.error}</span>
              {r.traced && <Activity size={11} className="shrink-0 text-accent-ink" aria-label="Traced" />}
              {r.audited && <ShieldCheck size={11} className="shrink-0 text-accent-ink" aria-label="Audited" />}
              <span className="w-24 text-right text-muted">{r.llmCalls ? `${formatTokens(r.inputTokens + r.outputTokens)} tok` : ""}</span>
              <span className="w-16 text-right">{r.llmCalls ? formatUsd(r.costUsd, r.costIncomplete) : ""}</span>
              <span className="w-12 text-right text-muted">{duration(r.startedAt, r.finishedAt)}</span>
              <span className="w-16 text-right text-muted">
                <TimeAgo ts={r.startedAt} />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[280px_1fr_1fr]">
          <div className="flex min-h-0 flex-col gap-2 border-r border-border p-3">
            <div className="flex min-h-0 flex-1 flex-col">
              <Label hint="JSON">Input</Label>
              <Textarea value={inputText} onChange={(e) => setInputText(e.target.value)} spellCheck={false} className={cn("min-h-0 flex-1 resize-none font-mono text-xs", inputErr && "border-danger")} />
              {inputErr && <p className="mt-1 text-[11px] text-danger">{inputErr}</p>}
            </div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Label hint="memory">Session</Label>
                <Input value={sessionId} onChange={(e) => setSessionId(e.target.value)} className="font-mono text-xs" />
              </div>
              {running ? (
                <Button variant="danger" onClick={onCancel}>
                  <Square size={13} /> Stop
                </Button>
              ) : (
                <Button variant="primary" onClick={start}>
                  <Play size={13} /> Run
                </Button>
              )}
            </div>
          </div>

          <div ref={logRef} className="min-h-0 overflow-y-auto border-r border-border p-2 font-mono text-[11px]">
            {run.log.length === 0 && <p className="p-2 font-sans text-sm text-muted">Run the workflow to see live events.</p>}
            {run.log.map((l, i) => (
              <div key={i} className={cn("flex gap-2 rounded px-1.5 py-0.5", l.kind === "error" && "text-danger", l.kind === "warn" && "text-warning", l.kind === "done" && "text-success")}>
                <span className="shrink-0 text-muted">{new Date(l.at).toLocaleTimeString([], { hour12: false })}</span>
                {l.kind === "tool" && <Wrench size={11} className="mt-0.5 shrink-0 text-accent-ink" />}
                {l.nodeId && <span className="shrink-0 font-semibold">{label(l.nodeId)}</span>}
                <span className="min-w-0 break-words">
                  {l.text}
                  {l.kind === "tool" && l.detail !== undefined && <span className="text-muted"> {truncate(l.detail)}</span>}
                </span>
              </div>
            ))}
            {streaming.map(([id, t]) => (
              <div key={id} className="mt-1 rounded bg-accent-soft/60 px-2 py-1 font-sans text-xs whitespace-pre-wrap">
                <span className="font-semibold">{label(id)}: </span>
                {t}
                <span className="animate-pulse">▍</span>
              </div>
            ))}
          </div>

          <div className="min-h-0 overflow-y-auto p-3">
            <Label>Output</Label>
            {run.status === "idle" ? (
              <p className="text-sm text-muted">—</p>
            ) : run.error ? (
              <div className="space-y-2">
                <pre className="rounded-md bg-danger/10 p-2 font-mono text-[11px] whitespace-pre-wrap text-danger">{run.error}</pre>
                {run.status === "failed" && run.runId && (
                  <>
                    <Button size="sm" onClick={() => void retry()} disabled={retrying} title="Continue this run from the step that failed, with the settings on the canvas. Steps that finished aren't run again.">
                      {retrying ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Retry from failed step
                    </Button>
                    {retryError?.runId === run.runId && <p className="text-[11px] text-danger">{retryError.message}</p>}
                  </>
                )}
              </div>
            ) : run.status === "waiting" ? (
              <div className="space-y-2">
                {(run.approvals ?? []).map((a) => (
                  <ApprovalCard key={a.id} approval={a} label={label(a.nodeId)} compact onDecided={(r) => r.resumed && onResumed(r.runId)} />
                ))}
                {(!!run.subruns?.length || !!run.wakeAt) && (
                  <div className="rounded-lg border border-border bg-bg p-2 text-xs text-muted">
                    {!!run.subruns?.length && (
                      <p>
                        Waiting for {run.subruns.length === 1 ? "a sub-workflow run" : `${run.subruns.length} sub-workflow runs`} to finish:{" "}
                        {run.subruns.map((id, i) => (
                          <span key={id}>
                            {i > 0 && ", "}
                            <a href={`/runs/${id}`} target="_blank" rel="noreferrer" className="font-mono text-accent-ink hover:underline">
                              {id.slice(0, 8)}
                            </a>
                          </span>
                        ))}
                      </p>
                    )}
                    {!!run.wakeAt && (
                      <p>
                        Continues at <LocalTime ts={run.wakeAt} />.
                      </p>
                    )}
                    <p className="mt-1">
                      It continues on its own.{" "}
                      <button onClick={() => run.runId && onResumed(run.runId)} className="text-accent-ink hover:underline">
                        Check again
                      </button>
                    </p>
                  </div>
                )}
              </div>
            ) : running ? (
              <p className="text-sm text-muted">Running…</p>
            ) : (
              <OutputView value={run.output} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function truncate(v: unknown, n = 160) {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s && s.length > n ? `${s.slice(0, n)}…` : s;
}

export function OutputView({ value }: { value: unknown }) {
  const text = value && typeof value === "object" && "text" in value && typeof (value as { text: unknown }).text === "string" ? (value as { text: string }).text : null;
  if (typeof value === "string" || text !== null) {
    return <div className="rounded-md bg-surface-2 p-2.5 text-sm leading-relaxed whitespace-pre-wrap">{text ?? (value as string)}</div>;
  }
  return <pre className="rounded-md bg-surface-2 p-2 font-mono text-[11px] whitespace-pre-wrap">{JSON.stringify(value, null, 2)}</pre>;
}
