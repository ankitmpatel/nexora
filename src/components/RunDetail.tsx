"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, Bot, Download, GitBranch, Loader2, Play, RotateCcw, ShieldAlert, ShieldCheck, Workflow, Wrench } from "lucide-react";
import type { Run, RunAuditEvent, RunSpan, RunStep } from "@/db/schema";
import { Badge, Button, Card, Label, StatusDot, api, cn, duration, formatMs, formatTokens, formatUsd } from "./ui";
import { OutputView } from "./editor/RunPanel";
import { ApprovalCard, type ApprovalCardData } from "./ApprovalCard";
import { LocalTime } from "@/components/Time";

export interface ChildRun {
  id: string;
  workflowId: string;
  workflowName: string;
  parentStepId: string | null;
  status: string;
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  startedAt: number;
  finishedAt: number | null;
}

export interface RunTrace {
  run: Run;
  steps: RunStep[];
  spans: RunSpan[];
  children: ChildRun[];
  parent: { id: string; workflowId: string; workflowName: string } | null;
  /** Whether the run can continue from the step that failed; reason says why not. */
  retry: { ok: true } | { ok: false; reason: string };
}

type Selection = { kind: "step"; id: string } | { kind: "span"; id: string } | null;

export function RunDetail({ initial, labels }: { initial: RunTrace; labels: Record<string, string> }) {
  const [data, setData] = useState(initial);
  const [tab, setTab] = useState<"timeline" | "io" | "audit">("timeline");
  const { run, children, parent } = data;
  const [selected, setSelected] = useState<Selection>(() => {
    const failed = initial.steps.find((s) => s.status === "failed");
    return failed ? { kind: "step", id: failed.id } : null;
  });

  // Follow a run that's still going.
  useEffect(() => {
    if (run.status !== "running" && run.status !== "queued") return;
    const t = setInterval(() => api<RunTrace>(`/api/runs/${run.id}`).then(setData).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [run.id, run.status]);

  // A paused run: show what it's waiting for.
  const [approvals, setApprovals] = useState<ApprovalCardData[]>([]);
  useEffect(() => {
    if (run.status !== "waiting") return;
    api<{ approvals: ApprovalCardData[] }>(`/api/approvals?runId=${run.id}&status=pending`).then((r) => setApprovals(r.approvals), () => {});
  }, [run.id, run.status]);
  const refresh = () => api<RunTrace>(`/api/runs/${run.id}`).then(setData).catch(() => {});

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-6 py-6">
      {run.status === "waiting" &&
        approvals.map((a) => (
          <ApprovalCard
            key={a.id}
            approval={a}
            label={labels[a.nodeId] ?? a.nodeId}
            onDecided={() => {
              setApprovals((xs) => xs.filter((x) => x.id !== a.id));
              void refresh();
            }}
          />
        ))}
      {run.status === "waiting" && approvals.length === 0 && (
        <div className="rounded-lg border border-border bg-surface p-3 text-sm text-muted">
          {run.wakeAt ? (
            <span>
              Paused by a Delay step. It continues at <LocalTime ts={run.wakeAt} />.
            </span>
          ) : children.some((c) => c.status === "waiting" || c.status === "running") ? (
            "Waiting for its sub-workflow runs (below) to finish. It continues on its own."
          ) : (
            "Paused. It continues on its own when what it waits for is ready."
          )}
        </div>
      )}
      {(run.status === "failed" || run.status === "succeeded" || run.status === "cancelled") && <RunActions data={data} onRetried={refresh} />}
      <Summary run={run} parent={parent} subRuns={children} />
      <div className="flex items-center gap-4 border-b border-border text-sm">
        {(
          [
            ["timeline", "Timeline"],
            ["io", "Input & output"],
            ["audit", "Audit log"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} className={cn("-mb-px border-b-2 px-1 pb-2 font-medium", tab === id ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg")}>
            {label}
            {id === "audit" && run.audited && <ShieldCheck size={12} className="ml-1 inline text-accent-ink" />}
          </button>
        ))}
      </div>
      {tab === "timeline" && <Timeline data={data} labels={labels} selected={selected} onSelect={setSelected} />}
      {tab === "io" && <InputOutput run={run} />}
      {tab === "audit" && <AuditView run={run} labels={labels} />}
    </div>
  );
}

// ---- re-run and retry ----

/** Re-run (a new run with the same input) and, for a failed run, retry from the step that failed (the same run). */
function RunActions({ data, onRetried }: { data: RunTrace; onRetried: () => Promise<unknown> }) {
  const router = useRouter();
  const { run, retry } = data;
  const [busy, setBusy] = useState<"retry" | "rerun" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (kind: "retry" | "rerun") => {
    setBusy(kind);
    setError(null);
    try {
      const res = await api<{ runId: string }>(`/api/runs/${run.id}/${kind}`, { method: "POST" });
      if (kind === "rerun") router.push(`/runs/${res.runId}`);
      else await onRetried();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {run.status === "failed" && (
        <Button
          size="sm"
          variant="primary"
          onClick={() => void act("retry")}
          disabled={!retry.ok || busy !== null}
          title={retry.ok ? "Continue this run from the step that failed, with the version it used. Steps that finished aren't run again." : retry.reason}
        >
          {busy === "retry" ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Retry from failed step
        </Button>
      )}
      <Button size="sm" onClick={() => void act("rerun")} disabled={busy !== null} title={run.isDraft ? "A new run with the same input, on the current draft" : "A new run with the same input, on the current published version"}>
        {busy === "rerun" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} Re-run
      </Button>
      {run.status === "failed" && !retry.ok && <span className="text-xs text-muted">{retry.reason}</span>}
      {error && <span className="text-xs text-danger">{error}</span>}
    </div>
  );
}

// ---- summary ----

function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <Card className="min-w-0 px-3 py-2.5">
      <div className="text-[11px] font-medium tracking-wide text-muted uppercase">{label}</div>
      <div className="mt-0.5 truncate text-lg font-semibold">{children}</div>
      {hint && <div className="truncate text-[11px] text-muted">{hint}</div>}
    </Card>
  );
}

function actorText(run: Run): ReactNode {
  const a = run.actor;
  if (!a) return run.trigger;
  switch (a.type) {
    case "user":
      return a.label ?? "user";
    case "api_key":
      return <>API key {a.label}</>;
    case "workflow":
      return a.id ? (
        <Link href={`/runs/${a.id}`} className="text-accent-ink hover:underline">
          {a.label ?? "parent run"}
        </Link>
      ) : (
        "workflow"
      );
    default:
      return a.label ?? a.type;
  }
}

function Summary({ run, parent, subRuns }: { run: Run; parent: RunTrace["parent"]; subRuns: ChildRun[] }) {
  const end = run.finishedAt ?? undefined;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Status" hint={<LocalTime ts={run.startedAt} />}>
          <span className="flex items-center gap-2 capitalize">
            <StatusDot status={run.status} /> {run.status}
          </span>
        </Stat>
        <Stat label="Duration" hint={run.status === "running" ? "running…" : undefined}>
          {end ? duration(run.startedAt, end) : "—"}
        </Stat>
        <Stat label="Cost" hint={run.costIncomplete ? "Some models have no price (Settings → Models)" : subRuns.length ? "includes sub-workflows" : undefined}>
          {run.llmCalls ? formatUsd(run.costUsd, run.costIncomplete) : "—"}
        </Stat>
        <Stat label="Tokens" hint={run.llmCalls ? `${formatTokens(run.cacheReadTokens)} cache read · ${formatTokens(run.cacheWriteTokens)} cache write` : undefined}>
          {run.llmCalls ? (
            <>
              {formatTokens(run.inputTokens)} <span className="text-xs font-normal text-muted">in</span> · {formatTokens(run.outputTokens)} <span className="text-xs font-normal text-muted">out</span>
            </>
          ) : (
            "—"
          )}
        </Stat>
        <Stat label="LLM calls">{run.llmCalls}</Stat>
        <Stat label="Started by" hint={[run.actor?.ip, run.workflowVersion ? `workflow v${run.workflowVersion}` : null].filter(Boolean).join(" · ") || undefined}>
          <span className="text-sm">{actorText(run)}</span>
        </Stat>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <Badge>{run.trigger}</Badge>
        <span>session {run.sessionId ?? "—"}</span>
        {run.traced ? (
          <Badge tone="accent">
            <Activity size={11} /> traced
          </Badge>
        ) : (
          <span title="Turn on Record traces in the workflow settings to keep each LLM and tool call.">not traced</span>
        )}
        {run.audited && (
          <Badge tone="accent">
            <ShieldCheck size={11} /> audited
          </Badge>
        )}
        {parent && (
          <span>
            Sub-run of{" "}
            <Link href={`/runs/${parent.id}`} className="text-accent-ink hover:underline">
              {parent.workflowName}
            </Link>
          </span>
        )}
      </div>
    </div>
  );
}

// ---- timeline ----

interface Row {
  key: string;
  depth: number;
  sel: NonNullable<Selection>;
  icon: ReactNode;
  label: string;
  sub?: string;
  status: string;
  start: number;
  end?: number;
  cost?: number | null;
  costIncomplete?: boolean;
  tokens?: number;
  barClass: string;
}

function spanIcon(kind: RunSpan["kind"]) {
  return kind === "llm" ? <Bot size={12} className="text-accent-ink" /> : kind === "tool" ? <Wrench size={12} className="text-warning" /> : <Workflow size={12} className="text-success" />;
}

function buildRows(steps: RunStep[], spans: RunSpan[], labels: Record<string, string>): Row[] {
  const rows: Row[] = [];
  const byStep = new Map<string, RunSpan[]>();
  for (const s of spans) byStep.set(s.stepId, [...(byStep.get(s.stepId) ?? []), s]);
  for (const step of steps) {
    rows.push({
      key: step.id,
      depth: 0,
      sel: { kind: "step", id: step.id },
      icon: <GitBranch size={12} className="text-muted" />,
      label: labels[step.nodeId] ?? step.nodeId,
      sub: step.nodeType,
      status: step.status,
      start: step.startedAt,
      end: step.finishedAt ?? undefined,
      cost: step.llmCalls ? step.costUsd : undefined,
      costIncomplete: step.costIncomplete,
      tokens: (step.inputTokens ?? 0) + (step.outputTokens ?? 0),
      barClass: step.status === "failed" ? "bg-danger/70" : "bg-border-strong",
    });
    // Nest spans under their parent span (a sub-workflow under the tool call that started it).
    const mine = byStep.get(step.id) ?? [];
    const kids = new Map<string | null, RunSpan[]>();
    for (const s of mine) {
      const p = s.parentSpanId && mine.some((x) => x.id === s.parentSpanId) ? s.parentSpanId : null;
      kids.set(p, [...(kids.get(p) ?? []), s]);
    }
    const walk = (parentId: string | null, depth: number) => {
      for (const s of kids.get(parentId) ?? []) {
        rows.push({
          key: s.id,
          depth,
          sel: { kind: "span", id: s.id },
          icon: spanIcon(s.kind),
          label: s.name,
          sub: s.kind === "llm" ? s.provider ?? undefined : s.kind,
          status: s.status,
          start: s.startedAt,
          end: s.finishedAt ?? undefined,
          cost: s.kind === "tool" ? undefined : s.costUsd,
          tokens: (s.inputTokens ?? 0) + (s.outputTokens ?? 0),
          barClass: s.status === "failed" ? "bg-danger" : s.kind === "llm" ? "bg-accent" : s.kind === "tool" ? "bg-warning" : "bg-success",
        });
        walk(s.id, depth + 1);
      }
    };
    walk(null, 1);
  }
  return rows;
}

function Timeline({ data, labels, selected, onSelect }: { data: RunTrace; labels: Record<string, string>; selected: Selection; onSelect: (s: Selection) => void }) {
  const { run, steps, spans, children } = data;
  const rows = useMemo(() => buildRows(steps, spans, labels), [steps, spans, labels]);
  const t0 = run.startedAt;
  const t1 = Math.max(run.finishedAt ?? 0, ...rows.map((r) => r.end ?? r.start), t0 + 1);
  const total = t1 - t0;
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  const step = selected?.kind === "step" ? steps.find((s) => s.id === selected.id) : undefined;
  const span = selected?.kind === "span" ? spans.find((s) => s.id === selected.id) : undefined;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_420px]">
      <Card className="min-w-0 overflow-hidden">
        <div className="grid grid-cols-[minmax(200px,38%)_1fr_70px_64px] items-center gap-2 border-b border-border px-3 py-2 text-[11px] font-medium text-muted">
          <span>Step / call</span>
          <span className="relative h-3">
            {ticks.map((t) => (
              <span key={t} className="absolute -translate-x-1/2" style={{ left: `${t * 100}%` }}>
                {formatMs(total * t)}
              </span>
            ))}
          </span>
          <span className="text-right">Tokens</span>
          <span className="text-right">Cost</span>
        </div>
        {rows.length === 0 && <p className="p-4 text-sm text-muted">No steps ran.</p>}
        {rows.map((r) => {
          const isSel = selected?.id === r.sel.id;
          const left = ((r.start - t0) / total) * 100;
          const width = Math.max(0.6, (((r.end ?? t1) - r.start) / total) * 100);
          return (
            <button
              key={r.key}
              onClick={() => onSelect(isSel ? null : r.sel)}
              className={cn(
                "grid w-full grid-cols-[minmax(200px,38%)_1fr_70px_64px] items-center gap-2 border-b border-border/60 px-3 py-1.5 text-left text-xs last:border-0 hover:bg-surface-2",
                isSel && "bg-accent-soft/60 hover:bg-accent-soft/60",
                r.depth === 0 && "font-medium",
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: r.depth * 14 }}>
                {r.depth === 0 && <StatusDot status={r.status} />}
                {r.icon}
                <span className="truncate">{r.label}</span>
                {r.sub && <span className="shrink-0 truncate text-[10px] font-normal text-muted">{r.sub}</span>}
              </span>
              <span className="relative h-3.5 rounded-sm bg-surface-2/70">
                <span
                  className={cn("absolute top-0.5 bottom-0.5 rounded-sm", r.barClass, r.status === "running" && "animate-pulse")}
                  style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }}
                  title={`${formatMs((r.end ?? t1) - r.start)} · starts at +${formatMs(r.start - t0)}`}
                />
              </span>
              <span className="text-right text-muted">{r.tokens ? formatTokens(r.tokens) : ""}</span>
              <span className="text-right">{r.cost !== undefined ? formatUsd(r.cost, r.costIncomplete) : ""}</span>
            </button>
          );
        })}
        {!run.traced && rows.length > 0 && (
          <p className="border-t border-border px-3 py-2 text-[11px] text-muted">
            Only steps are shown. Turn on <span className="font-medium text-fg">Record traces</span> in the workflow settings to see each LLM and tool call.
          </p>
        )}
      </Card>
      <div className="min-w-0 space-y-4">
        {span ? (
          <SpanDetail span={span} />
        ) : step ? (
          <StepDetail step={step} label={labels[step.nodeId] ?? step.nodeId} subRuns={children.filter((c) => c.parentStepId === step.id)} />
        ) : (
          <Card className="p-4 text-sm text-muted">Select a step or call to see its details.</Card>
        )}
        {children.length > 0 && !span && !step && <ChildRuns subRuns={children} />}
      </div>
    </div>
  );
}

function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 truncate text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Json({ value, danger }: { value: unknown; danger?: boolean }) {
  return (
    <pre className={cn("max-h-80 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11px] whitespace-pre-wrap", danger && "bg-danger/10 text-danger")}>
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}

function usageRows(u: { inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null; costUsd: number | null }, incomplete = false): [string, ReactNode][] {
  return [
    ["Input tokens", (u.inputTokens ?? 0).toLocaleString()],
    ["  cache read", (u.cacheReadTokens ?? 0).toLocaleString()],
    ["  cache write", (u.cacheWriteTokens ?? 0).toLocaleString()],
    ["Output tokens", (u.outputTokens ?? 0).toLocaleString()],
    ["Cost", <span key="c" className="font-medium">{formatUsd(u.costUsd, incomplete)}</span>],
  ];
}

function StepDetail({ step, label, subRuns }: { step: RunStep; label: string; subRuns: ChildRun[] }) {
  return (
    <>
      <Card className="space-y-3 p-4">
        <div className="flex items-center gap-2">
          <StatusDot status={step.status} />
          <span className="font-medium">{label}</span>
          <Badge>{step.nodeType}</Badge>
          <span className="ml-auto text-xs text-muted">{duration(step.startedAt, step.finishedAt)}</span>
        </div>
        {step.llmCalls ? (
          <KV
            rows={[
              ["LLM calls", step.llmCalls],
              ["Models", (step.models ?? []).join(", ") || "—"],
              ...usageRows(step, step.costIncomplete),
            ]}
          />
        ) : null}
        {subRuns.map((c) => (
          <Link key={c.id} href={`/runs/${c.id}`} className="flex items-center gap-2 rounded-md bg-surface-2 px-2 py-1.5 text-xs hover:bg-surface-2/70">
            <Workflow size={12} className="text-success" /> Sub-workflow <span className="font-medium">{c.workflowName}</span>
            <StatusDot status={c.status} />
            <span className="ml-auto text-muted">{formatUsd(c.costUsd)}</span>
          </Link>
        ))}
      </Card>
      <Card className="p-4">
        <Label>Input (resolved config)</Label>
        <Json value={step.input} />
      </Card>
      <Card className="p-4">
        <Label>{step.error ? "Error" : "Output"}</Label>
        <Json value={step.error ?? step.output} danger={Boolean(step.error)} />
      </Card>
    </>
  );
}

interface MessageView {
  role: string;
  content: unknown;
  name?: string;
  toolCalls?: { name: string; args: unknown; id?: string }[];
  toolCallId?: string;
  stopReason?: string;
}

function contentText(c: unknown): string | null {
  if (typeof c === "string") return c;
  if (Array.isArray(c) && c.every((b) => typeof b === "string" || (b && typeof b === "object" && "type" in b && (b.type === "text" || b.type === "thinking")))) {
    return c.map((b) => (typeof b === "string" ? b : String((b as { text?: string; thinking?: string }).text ?? (b as { thinking?: string }).thinking ?? ""))).join("\n");
  }
  return null;
}

function Message({ m }: { m: MessageView }) {
  const text = contentText(m.content);
  const tone = m.role === "system" ? "warning" : m.role === "ai" ? "accent" : m.role === "tool" ? "success" : "neutral";
  return (
    <div className="space-y-1 rounded-md border border-border p-2">
      <div className="flex items-center gap-1.5">
        <Badge tone={tone}>{m.role}</Badge>
        {m.name && <span className="font-mono text-[10px] text-muted">{m.name}</span>}
        {m.stopReason && <span className="ml-auto font-mono text-[10px] text-muted">stop: {m.stopReason}</span>}
      </div>
      {text !== null ? text && <div className="max-h-60 overflow-auto text-xs leading-relaxed whitespace-pre-wrap">{text}</div> : <Json value={m.content} />}
      {m.toolCalls?.map((t, i) => (
        <div key={i} className="rounded bg-surface-2 px-2 py-1 font-mono text-[11px]">
          <Wrench size={10} className="mr-1 inline text-warning" />
          {t.name}({JSON.stringify(t.args)})
        </div>
      ))}
    </div>
  );
}

function SpanDetail({ span }: { span: RunSpan }) {
  const ms = span.finishedAt ? span.finishedAt - span.startedAt : null;
  const input = span.input as { messages?: MessageView[]; tools?: string[]; truncated?: boolean; preview?: string } | null;
  const output = span.output as MessageView | { truncated?: boolean } | null;
  const tps = span.outputTokens && ms ? Math.round((span.outputTokens / ms) * 1000) : null;
  return (
    <>
      <Card className="space-y-3 p-4">
        <div className="flex items-center gap-2">
          {spanIcon(span.kind)}
          <span className="font-medium">{span.name}</span>
          <Badge>{span.kind === "workflow" ? "sub-workflow" : span.kind}</Badge>
          <StatusDot status={span.status} />
          <span className="ml-auto text-xs text-muted">{formatMs(ms)}</span>
        </div>
        {span.kind === "llm" && (
          <KV
            rows={[
              ["Model", `${span.provider ?? "?"}/${span.model ?? "?"}`],
              ["Latency", formatMs(ms)],
              ...(span.firstTokenAt ? ([["Time to first token", formatMs(span.firstTokenAt - span.startedAt)]] as [string, ReactNode][]) : []),
              ...(tps ? ([["Output speed", `${tps} tok/s`]] as [string, ReactNode][]) : []),
              ...usageRows(span, span.costUsd === null && Boolean(span.inputTokens)),
              ...(span.reasoningTokens ? ([["Reasoning tokens", span.reasoningTokens.toLocaleString()]] as [string, ReactNode][]) : []),
            ]}
          />
        )}
        {span.kind === "workflow" && (
          <>
            <KV rows={usageRows(span)} />
            {span.childRunId && (
              <Link href={`/runs/${span.childRunId}`} className="inline-block text-xs text-accent-ink hover:underline">
                Open sub-workflow run →
              </Link>
            )}
          </>
        )}
      </Card>
      {span.kind === "llm" && input?.messages ? (
        <Card className="space-y-2 p-4">
          <Label hint={input.tools?.length ? `${input.tools.length} tools: ${input.tools.join(", ")}` : undefined}>Prompt ({input.messages.length} messages)</Label>
          {input.messages.map((m, i) => (
            <Message key={i} m={m} />
          ))}
        </Card>
      ) : (
        <Card className="p-4">
          <Label>Input</Label>
          <Json value={span.input} />
        </Card>
      )}
      <Card className="space-y-2 p-4">
        <Label>{span.error ? "Error" : span.kind === "llm" ? "Response" : "Output"}</Label>
        {span.error ? <Json value={span.error} danger /> : span.kind === "llm" && output && "role" in output ? <Message m={output} /> : <Json value={span.output} />}
      </Card>
    </>
  );
}

function ChildRuns({ subRuns }: { subRuns: ChildRun[] }) {
  return (
    <Card className="p-4">
      <Label>Sub-workflow runs</Label>
      <div className="space-y-1">
        {subRuns.map((c) => (
          <Link key={c.id} href={`/runs/${c.id}`} className="flex items-center gap-2 rounded px-1 py-1 text-xs hover:bg-surface-2">
            <StatusDot status={c.status} />
            <span className="font-medium">{c.workflowName}</span>
            <span className="text-muted">{duration(c.startedAt, c.finishedAt)}</span>
            <span className="ml-auto">{formatUsd(c.costUsd)}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

// ---- input & output ----

function InputOutput({ run }: { run: Run }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card className="p-4">
        <Label>Input</Label>
        <Json value={run.input} />
      </Card>
      <Card className="p-4">
        <Label>{run.error ? "Error" : "Output"}</Label>
        {run.error ? <Json value={run.error} danger /> : <OutputView value={run.output} />}
      </Card>
    </div>
  );
}

// ---- audit ----

interface AuditResponse {
  audited: boolean;
  verification: { ok: boolean; events: number; brokenAt?: number | "end"; reason?: string };
  events: RunAuditEvent[];
}

function auditSummary(e: RunAuditEvent, labels: Record<string, string>): string {
  const d = e.data as Record<string, unknown>;
  const node = e.nodeId ? labels[e.nodeId] ?? e.nodeId : "";
  const usage = d.usage as { costUsd?: number | null; inputTokens?: number; outputTokens?: number } | undefined;
  const money = usage?.inputTokens ? ` · ${formatTokens(usage.inputTokens)}→${formatTokens(usage.outputTokens)} tok · ${formatUsd(usage.costUsd ?? null)}` : "";
  switch (e.type) {
    case "run.started": {
      const a = d.actor as { type?: string; label?: string } | null;
      return `v${d.workflowVersion} via ${d.trigger}${a ? ` by ${a.label ?? a.type}` : ""}`;
    }
    case "run.finished":
      return `${d.status}${money}`;
    case "step.started":
      return `${node} (${d.nodeType})`;
    case "step.finished":
      return `${node}${d.route !== undefined ? ` → ${d.route}` : ""} in ${formatMs(d.durationMs as number)}${money}`;
    case "step.failed":
      return `${node}: ${d.error}`;
    case "llm.call":
      return `${node} · ${d.model} · ${formatTokens(d.inputTokens as number)}→${formatTokens(d.outputTokens as number)} tok · ${formatUsd(d.costUsd as number | null)}`;
    case "tool.call":
    case "tool.error":
      return `${node} · ${d.tool}${d.error ? `: ${d.error}` : ""}`;
    case "subrun.started":
    case "subrun.finished":
      return `${d.workflowName ?? ""} ${d.childRunId}${d.status ? ` ${d.status}` : ""}`;
    default:
      return node;
  }
}

function AuditView({ run, labels }: { run: Run; labels: Record<string, string> }) {
  const [data, setData] = useState<AuditResponse | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    if (!run.audited) return;
    api<AuditResponse>(`/api/runs/${run.id}/audit`).then(setData, (e) => setError((e as Error).message));
  }, [run.id, run.audited, run.status]);

  if (!run.audited) {
    return (
      <Card className="p-6 text-sm text-muted">
        This run wasn&apos;t audited. Turn on <span className="font-medium text-fg">Audit log</span> in the workflow settings to keep a hash-chained record of who started each run, the
        workflow version that ran, and every step.
      </Card>
    );
  }
  if (error) return <Card className="p-4 text-sm text-danger">{error}</Card>;
  if (!data) return <Card className="p-4 text-sm text-muted">Loading…</Card>;
  const v = data.verification;
  return (
    <div className="space-y-3">
      <Card className={cn("flex flex-wrap items-center gap-3 p-3 text-sm", v.ok ? "border-success/40" : "border-danger/50")}>
        {v.ok ? <ShieldCheck size={18} className="text-success" /> : <ShieldAlert size={18} className="text-danger" />}
        <div>
          <div className="font-medium">{v.ok ? "Hash chain verified" : "Hash chain broken"}</div>
          <div className="text-xs text-muted">
            {v.ok ? `${v.events} events, each sealed with SHA-256 over the one before it.` : `${v.reason}${typeof v.brokenAt === "number" ? ` (event ${v.brokenAt})` : ""}.`}
            {run.actor?.userAgent && ` Client: ${run.actor.userAgent}`}
          </div>
        </div>
        <a href={`/api/runs/${run.id}/audit?download=1`} className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs font-medium hover:bg-surface-2">
          <Download size={12} /> Export JSON
        </a>
      </Card>
      <Card className="overflow-hidden">
        <div className="grid grid-cols-[40px_90px_130px_1fr_110px] gap-2 border-b border-border px-3 py-2 text-[11px] font-medium text-muted">
          <span>#</span>
          <span>Time</span>
          <span>Event</span>
          <span>Details</span>
          <span className="text-right">Hash</span>
        </div>
        {data.events.map((e) => {
          const broken = !v.ok && typeof v.brokenAt === "number" && e.seq >= v.brokenAt;
          return (
            <div key={e.id} className="border-b border-border/60 last:border-0">
              <button
                onClick={() => setOpen(open === e.seq ? null : e.seq)}
                className={cn("grid w-full grid-cols-[40px_90px_130px_1fr_110px] items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-surface-2", broken && "bg-danger/5 text-danger")}
              >
                <span className="text-muted">{e.seq}</span>
                <span className="font-mono text-[11px] text-muted">{new Date(e.at).toLocaleTimeString([], { hour12: false })}</span>
                <span className="font-mono text-[11px]">{e.type}</span>
                <span className="truncate">{auditSummary(e, labels)}</span>
                <span className="truncate text-right font-mono text-[10px] text-muted" title={e.hash}>
                  {e.hash.slice(0, 12)}…
                </span>
              </button>
              {open === e.seq && (
                <div className="space-y-2 bg-surface-2/50 px-3 py-2">
                  <div className="font-mono text-[10px] break-all text-muted">
                    prev {e.prevHash}
                    <br />
                    hash {e.hash}
                  </div>
                  <Json value={e.data} />
                </div>
              )}
            </div>
          );
        })}
      </Card>
    </div>
  );
}
