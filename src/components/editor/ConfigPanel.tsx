"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Trash2, AlertTriangle, Braces, ChevronRight, Database, StickyNote, Activity } from "lucide-react";
import { NODE_META_MAP, NOTES_FIELD, commonFields, errorMode, isFieldVisible, type FieldDef } from "@/engine/nodes/meta";
import { NodeIcon } from "@/components/NodeIcon";
import { ModelPicker } from "@/components/ModelPicker";
import { Badge, Button, Input, Label, Select, Textarea, Toggle, api, cn, formatMs, formatTokens, formatUsd } from "@/components/ui";
import { useEditor, type FlowNode } from "./store";
import { JsonTree } from "./JsonTree";
import { MetadataFilterField } from "./MetadataFilterField";

type Insertable = HTMLInputElement | HTMLTextAreaElement;

export function ConfigPanel({ onDelete }: { onDelete: (id: string) => void }) {
  const selectedId = useEditor((s) => s.selectedId);
  const node = useEditor((s) => s.nodes.find((n) => n.id === s.selectedId));
  if (!selectedId || !node) return <WorkflowSettings />;
  return <NodeConfig key={node.id} node={node} onDelete={onDelete} />;
}

function NodeConfig({ node, onDelete }: { node: FlowNode; onDelete: (id: string) => void }) {
  const meta = NODE_META_MAP[node.type ?? ""];
  const updateConfig = useEditor((s) => s.updateConfig);
  const updateLabel = useEditor((s) => s.updateLabel);
  // Select the stable array and derive here: a selector returning a fresh array loops forever.
  const allIssues = useEditor((s) => s.issues);
  const issues = useMemo(() => allIssues.filter((i) => i.nodeId === node.id), [allIssues, node.id]);
  const runOutput = useEditor((s) => s.run.outputs[node.id]);
  const runError = useEditor((s) => s.run.errors[node.id]);
  const runOutputs = useEditor((s) => s.run.outputs);
  const runWarnings = useEditor((s) => s.run.warnings[node.id]);
  const [copied, setCopied] = useState("");
  const edges = useEditor((s) => s.edges);
  const nodes = useEditor((s) => s.nodes);
  // `apply` is for fields made of several inputs, where the focused input's text isn't the field's value.
  const lastFocused = useRef<{ key: string; el: Insertable; apply?: (next: string) => void } | null>(null);

  const config = node.data.config ?? {};
  const set = (key: string, value: unknown) => updateConfig(node.id, { [key]: value });

  // Upstream nodes (transitively) are valid {{nodes.X}} references.
  const upstream = useMemo(() => {
    const seen = new Set<string>();
    const stack = [node.id];
    while (stack.length) {
      const id = stack.pop()!;
      for (const e of edges) if (e.target === id && !seen.has(e.source)) {
        seen.add(e.source);
        stack.push(e.source);
      }
    }
    seen.delete(node.id);
    const direct = new Set(edges.filter((e) => e.target === node.id).map((e) => e.source));
    return nodes.filter((n) => seen.has(n.id)).sort((a, b) => Number(direct.has(b.id)) - Number(direct.has(a.id)));
  }, [edges, nodes, node.id]);
  const directParents = useMemo(() => new Set(edges.filter((e) => e.target === node.id).map((e) => e.source)), [edges, node.id]);

  if (!meta) return null;

  const insert = (text: string) => {
    const f = lastFocused.current;
    if (!f || !document.body.contains(f.el)) {
      void navigator.clipboard?.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(""), 1800);
      return;
    }
    const { el, key, apply } = f;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    const next = el.value.slice(0, start) + text + el.value.slice(end);
    if (apply) apply(next);
    else set(key, next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  };

  const fields = [...meta.fields, ...commonFields(node.type ?? ""), NOTES_FIELD];
  const notes = String(node.data.config.notes ?? "").trim();

  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l border-border bg-surface">
      <div className="border-b border-border p-3">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-md" style={{ background: `${meta.color}22`, color: meta.color }}>
            <NodeIcon name={meta.icon} size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <input
              value={node.data.label ?? ""}
              placeholder={meta.label}
              onChange={(e) => updateLabel(node.id, e.target.value)}
              className="w-full rounded bg-transparent px-1 text-sm font-semibold outline-none focus:bg-surface-2"
            />
            <button
              onClick={() => navigator.clipboard?.writeText(node.id)}
              className="flex items-center gap-1 px-1 font-mono text-[10.5px] text-muted hover:text-fg"
              title="Copy node id (for {{nodes.<id>}})"
            >
              {node.id} <Copy size={10} />
            </button>
          </div>
          {node.type !== "trigger" && (
            <Button size="sm" variant="ghost" onClick={() => onDelete(node.id)} aria-label="Delete node" title="Delete node">
              <Trash2 size={14} />
            </Button>
          )}
        </div>
        <p className="mt-1.5 text-xs text-muted">{meta.description}</p>
        {notes && (
          <div className="mt-2 flex gap-1.5 rounded-md border border-accent/30 bg-accent-soft/40 px-2 py-1.5 text-xs leading-relaxed">
            <StickyNote size={13} className="mt-0.5 shrink-0 text-accent-ink" />
            <span className="min-w-0 whitespace-pre-wrap break-words">{notes}</span>
          </div>
        )}
        {meta.outputHint && (
          <p className="mt-1 text-[11px] text-muted">
            <span className="font-medium text-fg">Output:</span> <code className="font-mono">{meta.outputHint}</code>
          </p>
        )}
        {runWarnings?.map((w, idx) => (
          <div key={`w${idx}`} className="mt-2 flex gap-1.5 rounded-md bg-warning/10 px-2 py-1.5 text-xs text-warning">
            <AlertTriangle size={13} className="mt-px shrink-0" />
            <span className="min-w-0 break-words">Last run: {w}</span>
          </div>
        ))}
        {issues.map((i, idx) => (
          <div key={idx} className={cn("mt-2 flex gap-1.5 rounded-md px-2 py-1.5 text-xs", i.level === "error" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning")}>
            <AlertTriangle size={13} className="mt-px shrink-0" />
            {i.message}
          </div>
        ))}
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto p-3">
        {node.type !== "trigger" && (
          <div className="rounded-md border border-border">
            <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5 text-[11px] font-medium">
              <Database size={12} className="text-muted" /> Input data
              <span className="font-normal text-muted">· click a field to insert it</span>
            </div>
            <div className="max-h-80 overflow-y-auto p-2 font-mono text-[11px]">
              {upstream.filter((n) => runOutputs[n.id] !== undefined).length === 0 ? (
                <p className="font-sans text-xs text-muted">No data yet. Click Run and every upstream node&apos;s output appears here.</p>
              ) : (
                upstream
                  .filter((n) => runOutputs[n.id] !== undefined)
                  .map((n) => (
                    <UpstreamData
                      key={n.id}
                      title={n.data.label || NODE_META_MAP[n.type ?? ""]?.label || n.id}
                      subtitle={directParents.has(n.id) ? `${n.id} · prev` : n.id}
                      value={runOutputs[n.id]}
                      path={n.type === "trigger" ? "input" : `nodes.${n.id}`}
                      defaultOpen={directParents.has(n.id)}
                      onPick={(p) => insert(`{{${p}}}`)}
                    />
                  ))
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1 border-t border-border px-2 py-1.5">
              <Braces size={11} className="text-muted" />
              {["{{prev}}", "{{input.text}}", "{{run.sessionId}}"].map((v) => (
                <VarChip key={v} onClick={() => insert(v)}>
                  {v}
                </VarChip>
              ))}
            </div>
            {copied && <div className="border-t border-border px-2 py-1 text-[11px] text-success">Copied {copied}. Click into a field first to insert directly.</div>}
          </div>
        )}

        {fields
          .filter((f) => isFieldVisible(f, config, meta))
          .map((f) => {
            if (f.kind === "provider") return null; // rendered together with model
            if (f.kind === "model") {
              return (
                <ModelPicker
                  key="model"
                  allowDefault
                  provider={String(config.provider ?? "")}
                  model={String(config.model ?? "")}
                  onChange={(p, m) => updateConfig(node.id, { provider: p, model: m })}
                />
              );
            }
            return (
              <Field
                key={f.key}
                field={f}
                value={f.key === "onError" ? errorMode(config) : (config[f.key] ?? f.default)}
                // onError replaces the older continueOnError switch: clear it so the two can't disagree.
                onChange={(v) => (f.key === "onError" ? updateConfig(node.id, { onError: v, continueOnError: undefined }) : set(f.key, v))}
                onFocus={(el, apply) => (lastFocused.current = { key: f.key, el, apply })}
                selfId={useEditor.getState().meta.id}
                config={config}
              />
            );
          })}

        {runError && (
          <div>
            <Label>Last run error</Label>
            <pre className="max-h-64 overflow-auto rounded-md bg-danger/10 p-2 font-mono text-[11px] whitespace-pre-wrap text-danger">{runError}</pre>
          </div>
        )}
        {runOutput !== undefined && (
          <div>
            <Label hint="click a field to copy its reference">Last run output</Label>
            <div className="max-h-72 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11px]">
              <JsonTree value={runOutput} path={node.type === "trigger" ? "input" : `nodes.${node.id}`} onPick={(p) => insert(`{{${p}}}`)} />
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

function UpstreamData({ title, subtitle, value, path, defaultOpen, onPick }: { title: string; subtitle: string; value: unknown; path: string; defaultOpen: boolean; onPick: (p: string) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="mb-1.5 last:mb-0">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-1 font-sans text-xs">
        <ChevronRight size={12} className={cn("text-muted transition-transform", open && "rotate-90")} />
        <span className="font-medium">{title}</span>
        <span className="truncate font-mono text-[10px] text-muted">{subtitle}</span>
      </button>
      {open && (
        <div className="mt-0.5 ml-1">
          <JsonTree value={value} path={path} onPick={onPick} defaultDepth={2} />
        </div>
      )}
    </div>
  );
}

function VarChip({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()} // keep focus/selection in the field
      onClick={onClick}
      className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10.5px] text-accent-ink hover:opacity-80"
    >
      {children}
    </button>
  );
}

function Field({
  field,
  value,
  onChange,
  onFocus,
  selfId,
  config,
}: {
  field: FieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  onFocus: (el: Insertable, apply?: (next: string) => void) => void;
  selfId: string;
  config: Record<string, unknown>;
}) {
  const lookups = useEditor((s) => s.lookups);
  const agentId = useEditor((s) => s.meta.agentId);
  const label = <Label hint={field.required ? "required" : undefined}>{field.label}</Label>;
  const help = field.help && <p className="mt-1 text-[11px] leading-snug text-muted">{field.help}</p>;
  const focusProps = { onFocus: (e: React.FocusEvent<Insertable>) => onFocus(e.currentTarget) };

  switch (field.kind) {
    case "boolean":
      return (
        <div>
          <Toggle checked={Boolean(value)} onChange={onChange} label={<span className="text-xs font-medium">{field.label}</span>} />
          {help}
        </div>
      );
    case "select":
      return (
        <div>
          {label}
          <Select value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
            {field.options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          {help}
        </div>
      );
    case "multiselect": {
      const arr = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div>
          {label}
          <div className="space-y-1 rounded-md border border-border p-2">
            {field.options?.map((o) => (
              <label key={o.value} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={arr.includes(o.value)}
                  onChange={(e) => onChange(e.target.checked ? [...arr, o.value] : arr.filter((x) => x !== o.value))}
                />
                {o.label}
              </label>
            ))}
          </div>
          {help}
        </div>
      );
    }
    case "number":
      return (
        <div>
          {label}
          <Input
            type="number"
            value={value === undefined || value === null ? "" : String(value)}
            onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
          />
          {help}
        </div>
      );
    case "json":
      return <JsonField field={field} value={value} onChange={onChange} label={label} help={help} />;
    case "metadataFilter":
      return <MetadataFilterField kbId={String(config.kbId ?? "")} value={value} onChange={onChange} onFocus={onFocus} label={label} help={help} />;
    case "knowledgeBase":
      return (
        <div>
          {label}
          <Select value={String(value ?? "")} onChange={(e) => onChange(e.target.value || undefined)}>
            <option value="">Select…</option>
            {lookups.knowledgeBases.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </Select>
          {!lookups.knowledgeBases.length && <p className="mt-1 text-[11px] text-muted">No knowledge bases yet. Create one under Knowledge.</p>}
          {help}
        </div>
      );
    case "emailAccount": {
      const missing = !!value && !lookups.emailAccounts.some((a) => a.id === value);
      return (
        <div>
          {label}
          <Select value={String(value ?? "")} onChange={(e) => onChange(e.target.value || undefined)}>
            <option value="">{lookups.emailAccounts.length === 1 ? `The only account (${lookups.emailAccounts[0].name})` : "Select…"}</option>
            {lookups.emailAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.user}
              </option>
            ))}
            {missing && <option value={String(value)}>(deleted account)</option>}
          </Select>
          {!lookups.emailAccounts.length && <p className="mt-1 text-[11px] text-muted">No email accounts yet. An admin adds them in Settings → Integrations.</p>}
          {help}
        </div>
      );
    }
    case "workflow": {
      const options = lookups.workflows.filter((w) => w.id !== selfId);
      return (
        <div>
          {label}
          <Select value={String(value ?? "")} onChange={(e) => onChange(e.target.value || undefined)}>
            <option value="">Select…</option>
            {options.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.agentId !== agentId ? " (other agent)" : ""}
              </option>
            ))}
          </Select>
          {!options.length && <p className="mt-1 text-[11px] text-muted">No other workflows yet.</p>}
          {help}
        </div>
      );
    }
    case "workflows": {
      const arr = Array.isArray(value) ? (value as string[]) : [];
      const options = lookups.workflows.filter((w) => w.id !== selfId);
      return (
        <div>
          {label}
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2">
            {options.length === 0 && <p className="text-xs text-muted">No other workflows.</p>}
            {options.map((w) => (
              <label key={w.id} className="flex cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" className="accent-[var(--accent)]" checked={arr.includes(w.id)} onChange={(e) => onChange(e.target.checked ? [...arr, w.id] : arr.filter((x) => x !== w.id))} />
                <span className="truncate">{w.name}</span>
                {w.agentId !== agentId && <Badge>other agent</Badge>}
              </label>
            ))}
          </div>
          {help}
        </div>
      );
    }
    case "mcpServers": {
      const arr = Array.isArray(value) ? (value as string[]) : [];
      const stale = arr.filter((id) => !lookups.mcpServers.some((m) => m.id === id));
      return (
        <div>
          {label}
          <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
            {lookups.mcpServers.length === 0 && (
              <p className="text-xs text-muted">
                No MCP servers yet.{" "}
                <a href="/mcp" target="_blank" className="text-accent-ink hover:underline">
                  Add one
                </a>
              </p>
            )}
            {lookups.mcpServers.map((m) => (
              <label key={m.id} className="flex cursor-pointer items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={arr.includes(m.id)} onChange={(e) => onChange(e.target.checked ? [...arr, m.id] : arr.filter((x) => x !== m.id))} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-mono text-xs">{m.name}</span>
                    {!m.enabled && <Badge>disabled</Badge>}
                    {m.lastError && <Badge tone="danger">error</Badge>}
                  </span>
                  {m.tools.length > 0 && <span className="block truncate text-[11px] text-muted" title={m.tools.join(", ")}>{m.tools.join(", ")}</span>}
                </span>
              </label>
            ))}
            {stale.length > 0 && (
              <button type="button" className="text-xs text-danger hover:underline" onClick={() => onChange(arr.filter((id) => !stale.includes(id)))}>
                Remove {stale.length} deleted server{stale.length > 1 ? "s" : ""}
              </button>
            )}
          </div>
          {help}
        </div>
      );
    }
    case "textarea":
    case "code":
      return (
        <div>
          {label}
          <Textarea
            {...focusProps}
            rows={field.rows ?? (field.kind === "code" ? 6 : 3)}
            spellCheck={field.kind !== "code"}
            className={cn(field.kind === "code" && "font-mono text-xs")}
            placeholder={field.placeholder}
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value)}
          />
          {help}
        </div>
      );
    default:
      return (
        <div>
          {label}
          <Input {...focusProps} placeholder={field.placeholder} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
          {help}
        </div>
      );
  }
}

function JsonField({ value, onChange, label, help }: { field: FieldDef; value: unknown; onChange: (v: unknown) => void; label: React.ReactNode; help: React.ReactNode }) {
  const [text, setText] = useState(() => (typeof value === "string" ? value : JSON.stringify(value ?? {}, null, 2)));
  const [err, setErr] = useState("");
  return (
    <div>
      {label}
      <Textarea
        rows={4}
        className={cn("font-mono text-xs", err && "border-danger")}
        value={text}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(e.target.value.trim() ? JSON.parse(e.target.value) : {});
            setErr("");
          } catch (x) {
            setErr((x as Error).message);
          }
        }}
      />
      {err ? <p className="mt-1 text-[11px] text-danger">{err}</p> : help}
    </div>
  );
}

function WorkflowSettings() {
  const meta = useEditor((s) => s.meta);
  const setMeta = useEditor((s) => s.setMeta);
  const issues = useEditor((s) => s.issues);
  const select = useEditor((s) => s.select);
  const trigger = useEditor((s) => s.nodes.find((n) => n.type === "trigger"));
  const mode = String(trigger?.data.config.mode ?? "manual");
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const secret = String(trigger?.data.config.webhookSecret ?? "");

  return (
    <aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-l border-border bg-surface p-3">
      <div className="mb-3 text-sm font-semibold">Workflow settings</div>
      <div className="space-y-3">
        <div>
          <Label>Name</Label>
          <Input value={meta.name} onChange={(e) => setMeta({ name: e.target.value })} />
        </div>
        <div>
          <Label hint="Shown when another agent calls this as a tool">Description</Label>
          <Textarea rows={3} value={meta.description} onChange={(e) => setMeta({ description: e.target.value })} />
        </div>
        <Toggle checked={meta.enabled} onChange={(v) => setMeta({ enabled: v })} label={<span className="text-sm">Enabled (webhook & schedule)</span>} />
        <div>
          <Label hint="Max graph steps per run (bounds loops)">Recursion limit</Label>
          <Input type="number" min={2} max={1000} value={meta.recursionLimit} onChange={(e) => setMeta({ recursionLimit: Number(e.target.value) || 50 })} />
        </div>

        <ObservabilitySettings />

        {mode === "webhook" && (
          <div className="rounded-md bg-surface-2 p-2.5 text-xs">
            <div className="mb-1 font-medium">Webhook</div>
            <code className="block font-mono text-[11px] break-all">
              curl -X POST {origin}/api/hooks/{meta.id}?wait=true \<br />
              &nbsp;&nbsp;-H &apos;content-type: application/json&apos;{secret ? " \\" : ""}
              {secret && (
                <>
                  <br />
                  &nbsp;&nbsp;-H &apos;x-webhook-secret: {secret}&apos;
                </>
              )}{" "}
              \<br />
              &nbsp;&nbsp;-d &apos;{"{"}&quot;text&quot;:&quot;hello&quot;{"}"}&apos;
            </code>
          </div>
        )}
        {mode === "cron" && (
          <div className="rounded-md bg-surface-2 p-2.5 text-xs text-muted">
            Runs on schedule <code className="font-mono text-fg">{String(trigger?.data.config.cron)}</code> while the server is running and the workflow is enabled.
          </div>
        )}

        <div>
          <Label>Problems</Label>
          {issues.length === 0 ? (
            <p className="text-xs text-success">No problems found.</p>
          ) : (
            <div className="space-y-1">
              {issues.map((i, idx) => (
                <button
                  key={idx}
                  onClick={() => i.nodeId && select(i.nodeId)}
                  className={cn("flex w-full gap-1.5 rounded-md px-2 py-1.5 text-left text-xs", i.level === "error" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning")}
                >
                  <AlertTriangle size={13} className="mt-px shrink-0" />
                  {i.message}
                </button>
              ))}
            </div>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-muted">
          Tip: select a node to configure it. Connect outputs to inputs by dragging between handles. Backspace deletes the selection.
        </p>
      </div>
    </aside>
  );
}

interface UsageSummary {
  days: number;
  runs: number;
  failed: number | null;
  inputTokens: number;
  outputTokens: number;
  llmCalls: number;
  costUsd: number;
  costIncomplete: number | null;
  avgMs: number | null;
}

function ObservabilitySettings() {
  const meta = useEditor((s) => s.meta);
  const setMeta = useEditor((s) => s.setMeta);
  const runStatus = useEditor((s) => s.run.status);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  useEffect(() => {
    if (!meta.id || runStatus === "running") return;
    api<UsageSummary>(`/api/workflows/${meta.id}/usage`).then(setUsage).catch(() => {});
  }, [meta.id, runStatus]);

  return (
    <div className="space-y-2.5 rounded-md border border-border p-2.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <Activity size={13} className="text-accent-ink" /> Observability
      </div>
      <p className="text-[11px] leading-relaxed text-muted">Every run records tokens and cost per step. These add more detail to new runs.</p>
      <div>
        <Toggle checked={meta.traceEnabled} onChange={(v) => setMeta({ traceEnabled: v })} label={<span className="text-sm">Record traces</span>} />
        <p className="mt-1 text-[11px] leading-relaxed text-muted">
          Saves each LLM and tool call: prompt, response, timing, tokens and cost. Prompts and responses can hold sensitive data.
        </p>
      </div>
      <div>
        <Toggle checked={meta.auditEnabled} onChange={(v) => setMeta({ auditEnabled: v })} label={<span className="text-sm">Audit log</span>} />
        <p className="mt-1 text-[11px] leading-relaxed text-muted">
          Records who started each run (with IP address and user agent), a snapshot of the workflow as it ran, and a hash-chained log of every step that can be verified and exported.
        </p>
      </div>
      {usage && usage.runs > 0 && (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 rounded bg-surface-2 p-2 text-[11px]">
          <span className="col-span-2 font-medium text-fg">Last {usage.days} days</span>
          <span className="text-muted">Runs</span>
          <span className="text-right">
            {usage.runs}
            {usage.failed ? <span className="text-danger"> · {usage.failed} failed</span> : null}
          </span>
          <span className="text-muted">Cost</span>
          <span className="text-right font-medium">{formatUsd(usage.costUsd, Boolean(usage.costIncomplete))}</span>
          <span className="text-muted">Tokens</span>
          <span className="text-right">
            {formatTokens(usage.inputTokens)} in · {formatTokens(usage.outputTokens)} out
          </span>
          <span className="text-muted">LLM calls</span>
          <span className="text-right">{usage.llmCalls.toLocaleString()}</span>
          {usage.avgMs !== null && (
            <>
              <span className="text-muted">Avg. duration</span>
              <span className="text-right">{formatMs(usage.avgMs)}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
