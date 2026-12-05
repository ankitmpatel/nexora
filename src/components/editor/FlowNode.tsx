"use client";

import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { AlertTriangle, CheckCircle2, Loader2, StickyNote, XCircle } from "lucide-react";
import { NODE_META_MAP } from "@/engine/nodes/meta";
import { NodeIcon } from "@/components/NodeIcon";
import { cn, formatUsd } from "@/components/ui";
import { useEditor, type FlowNode as FlowNodeType } from "./store";

function FlowNodeImpl({ id, type, data, selected }: NodeProps<FlowNodeType>) {
  const meta = NODE_META_MAP[type];
  const status = useEditor((s) => s.run.nodeStatus[id]);
  const issue = useEditor((s) => s.issues.find((i) => i.nodeId === id));
  const tokens = useEditor((s) => (s.run.nodeStatus[id] === "running" ? s.run.tokens[id] : undefined));
  const duration = useEditor((s) => s.run.durations[id]);
  const warningCount = useEditor((s) => s.run.warnings[id]?.length ?? 0);
  const usage = useEditor((s) => s.run.usage[id]);
  if (!meta) return <div className="rounded border border-danger bg-surface p-2 text-xs text-danger">Unknown node: {type}</div>;

  const summary = meta.summary?.(data.config ?? {}) ?? "";
  const notes = String(data.config?.notes ?? "").trim();
  const multiOut = meta.outputs.length > 1;

  return (
    <div
      className={cn(
        "w-[230px] rounded-xl border bg-surface shadow-sm shadow-black/5 transition-shadow dark:shadow-md dark:shadow-black/30",
        selected ? "border-accent ring-2 ring-accent/30 shadow-[0_0_24px_-6px_var(--accent)]" : "border-border hover:border-border-strong",
        status === "running" && "node-running border-accent",
        status === "succeeded" && "border-success/70",
        status === "failed" && "border-danger",
      )}
    >
      {meta.inputs.map((h) => (
        <Handle key={h} type="target" position={Position.Left} id={h} />
      ))}

      <div className="flex items-center gap-2 border-b border-border px-2.5 py-1.5">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded" style={{ background: `${meta.color}22`, color: meta.color }}>
          <NodeIcon name={meta.icon} size={12} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold">{data.label || meta.label}</span>
        {notes && <StickyNote size={12} className="shrink-0 text-accent-ink" aria-label="Has notes" />}
        {status === "running" && <Loader2 size={13} className="animate-spin text-accent-ink" />}
        {status === "succeeded" && (
          <span className="flex items-center gap-1 text-[10px] text-muted">
            {usage && usage.costUsd !== null && (
              <span title={`${usage.inputTokens.toLocaleString()} in · ${usage.outputTokens.toLocaleString()} out · ${usage.llmCalls} LLM call${usage.llmCalls === 1 ? "" : "s"}`}>
                {formatUsd(usage.costUsd, usage.costIncomplete)} ·
              </span>
            )}
            {duration !== undefined && (duration < 1000 ? `${duration}ms` : `${(duration / 1000).toFixed(1)}s`)}
            {warningCount > 0 ? (
              <AlertTriangle size={13} className="text-warning" aria-label="A reference resolved to nothing. Select the node for details." />
            ) : (
              <CheckCircle2 size={13} className="text-success" />
            )}
          </span>
        )}
        {status === "failed" && <XCircle size={13} className="text-danger" />}
        {!status && issue && <AlertTriangle size={13} className={issue.level === "error" ? "text-danger" : "text-warning"} aria-label={issue.message} />}
      </div>

      <div className="px-2.5 py-1.5">
        <div className="truncate font-mono text-[10.5px] text-muted" title={summary}>
          {summary || meta.description}
        </div>
        {notes && (
          <div className="mt-1 line-clamp-2 text-[10.5px] leading-snug text-fg/70" title={notes}>
            {notes}
          </div>
        )}
        {tokens ? <div className="mt-1 line-clamp-3 text-[11px] leading-snug text-fg/80">{tokens}</div> : null}
        {multiOut && (
          <div className="mt-1.5 flex flex-col items-end gap-2.5 pb-0.5">
            {meta.outputs.map((h) => (
              <div key={h} className="relative pr-1 text-[10px] font-medium text-muted">
                {h}
                <Handle
                  type="source"
                  position={Position.Right}
                  id={h}
                  style={{ top: "50%", right: -14, background: h === "true" ? "var(--success)" : h === "false" ? "var(--danger)" : undefined }}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {!multiOut && meta.outputs.map((h) => <Handle key={h} type="source" position={Position.Right} id={h} />)}
    </div>
  );
}

export const FlowNode = memo(FlowNodeImpl);
