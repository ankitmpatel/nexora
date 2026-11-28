"use client";

import { useState } from "react";
import type { Run, RunStep } from "@/db/schema";
import { Badge, Card, Label, StatusDot, cn, duration } from "./ui";
import { OutputView } from "./editor/RunPanel";

export function RunDetail({ run, steps, labels }: { run: Run; steps: RunStep[]; labels: Record<string, string> }) {
  const [open, setOpen] = useState<string | null>(steps.find((s) => s.status === "failed")?.id ?? null);
  const tokens = steps.reduce((a, s) => ({ in: a.in + (s.inputTokens ?? 0), out: a.out + (s.outputTokens ?? 0) }), { in: 0, out: 0 });
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-4 px-6 py-6 lg:grid-cols-[1fr_380px]">
      <Card>
        <div className="border-b border-border px-4 py-2.5 text-sm font-medium">Steps ({steps.length})</div>
        {steps.map((s) => (
          <div key={s.id} className="border-b border-border last:border-0">
            <button onClick={() => setOpen(open === s.id ? null : s.id)} className="flex w-full items-center gap-3 px-4 py-2 text-left text-sm hover:bg-surface-2">
              <StatusDot status={s.status} />
              <span className="font-medium">{labels[s.nodeId] ?? s.nodeId}</span>
              <Badge>{s.nodeType}</Badge>
              {s.error && <span className="min-w-0 flex-1 truncate text-xs text-danger">{s.error}</span>}
              <span className="ml-auto text-xs text-muted">
                {(s.inputTokens || s.outputTokens) ? `${s.inputTokens ?? 0}→${s.outputTokens ?? 0} tok · ` : ""}
                {duration(s.startedAt, s.finishedAt)}
              </span>
            </button>
            {open === s.id && (
              <div className="grid grid-cols-1 gap-3 bg-surface-2/50 px-4 py-3 md:grid-cols-2">
                <div className="min-w-0">
                  <Label>Input (resolved config)</Label>
                  <pre className="max-h-80 overflow-auto rounded-md bg-surface p-2 font-mono text-[11px] whitespace-pre-wrap">{JSON.stringify(s.input, null, 2)}</pre>
                </div>
                <div className="min-w-0">
                  <Label>{s.error ? "Error" : "Output"}</Label>
                  <pre className={cn("max-h-80 overflow-auto rounded-md bg-surface p-2 font-mono text-[11px] whitespace-pre-wrap", s.error && "text-danger")}>
                    {s.error ?? JSON.stringify(s.output, null, 2)}
                  </pre>
                </div>
              </div>
            )}
          </div>
        ))}
      </Card>
      <div className="space-y-4">
        <Card className="space-y-2 p-4 text-sm">
          <div className="flex items-center gap-2">
            <StatusDot status={run.status} /> <span className="font-medium capitalize">{run.status}</span>
            <span className="ml-auto text-xs text-muted">{duration(run.startedAt, run.finishedAt)}</span>
          </div>
          <div className="text-xs text-muted">Started {new Date(run.startedAt).toLocaleString()}</div>
          {(tokens.in > 0 || tokens.out > 0) && <div className="text-xs text-muted">Tokens: {tokens.in.toLocaleString()} in · {tokens.out.toLocaleString()} out</div>}
        </Card>
        <Card className="p-4">
          <Label>Input</Label>
          <pre className="max-h-60 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11px] whitespace-pre-wrap">{JSON.stringify(run.input, null, 2)}</pre>
        </Card>
        <Card className="p-4">
          <Label>{run.error ? "Error" : "Output"}</Label>
          {run.error ? <pre className="rounded-md bg-danger/10 p-2 font-mono text-[11px] whitespace-pre-wrap text-danger">{run.error}</pre> : <OutputView value={run.output} />}
        </Card>
      </div>
    </div>
  );
}
