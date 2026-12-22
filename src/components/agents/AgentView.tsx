"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Copy, Database, GraduationCap, Mail, MessageSquare, Plus, Rss, Sparkles, Trash2, Workflow as WorkflowIcon, Clock, Webhook, Play } from "lucide-react";
import type { Agent, Session } from "@/db/schema";
import { Badge, Button, Card, EmptyState, Input, Label, Modal, StatusDot, Textarea, api, cn } from "@/components/ui";
import { PageHeader } from "@/components/PageHeader";
import { ModelPicker } from "@/components/ModelPicker";
import { AI_PLACEHOLDER_NAME, queueAssistantPrompt } from "@/components/editor/assistantHandoff";
import { TimeAgo } from "@/components/Time";

interface WorkflowRow {
  id: string;
  agentId: string;
  name: string;
  description: string;
  enabled: boolean;
  updatedAt: number;
  lastRunStatus: string | null;
  runCount: number;
  version: number;
  hasDraft: boolean;
  nodeCount: number;
  triggerMode: string;
  /** Other workflows that call this one; it can't be deleted while there are any. */
  usedBy: { id: string; name: string; agentId: string; agentName: string; draftOnly: boolean }[];
}

type Caller = WorkflowRow["usedBy"][number];

/** Every agent starts with a "Main workflow", so a caller is named with its agent. */
const callerAgent = (c: Caller, agentId: string) => (c.agentId === agentId ? "this agent" : c.agentName);

/** A workflow that calls the one being deleted: a link to it, its agent, and whether only its draft calls it. */
function CallerItem({ caller: c, agentId }: { caller: Caller; agentId: string }) {
  return (
    <li className="flex min-w-0 items-center gap-2">
      <WorkflowIcon size={13} className="shrink-0 text-muted" />
      <Link href={`/workflows/${c.id}`} className="truncate text-accent-ink hover:underline">
        {c.name}
      </Link>
      <span className="min-w-0 truncate text-muted">in {callerAgent(c, agentId)}</span>
      {c.draftOnly && (
        <span title="Only its unpublished draft uses it. Remove it from the draft, or discard the draft.">
          <Badge tone="warning">draft</Badge>
        </span>
      )}
    </li>
  );
}

/** One of the agent's workflows that another agent's workflows call, which blocks deleting the agent. */
interface AgentDeleteBlocker {
  workflowId: string;
  workflowName: string;
  callers: WorkflowRow["usedBy"];
}

const TRIGGER_ICON: Record<string, typeof Play> = { manual: Play, webhook: Webhook, cron: Clock, poll: Rss, email: Mail };

export function AgentView({ agent, workflows, sessions }: { agent: Agent; workflows: WorkflowRow[]; sessions: Session[] }) {
  const [tab, setTab] = useState<"workflows" | "sessions" | "data" | "settings">("workflows");
  return (
    <>
      <PageHeader
        back={<Link href="/" className="hover:text-fg">← Agents</Link>}
        title={agent.name}
        description={agent.description || undefined}
        actions={
          <div className="flex gap-2">
            <ExamplesButton agentId={agent.id} />
            <NewWorkflowButton agentId={agent.id} />
          </div>
        }
      />
      <div className="mx-auto max-w-6xl px-6">
        <div className="flex gap-4 border-b border-border">
          {(["workflows", "sessions", "data", "settings"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn("-mb-px border-b-2 py-2.5 text-sm font-medium capitalize", tab === t ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg")}
            >
              {t === "sessions" ? `Memory sessions (${sessions.length})` : t === "workflows" ? `Workflows (${workflows.length})` : t === "data" ? "Stored data" : t}
            </button>
          ))}
        </div>
        <div className="py-6">
          {tab === "workflows" && <WorkflowList agentId={agent.id} workflows={workflows} />}
          {tab === "sessions" && <SessionList agentId={agent.id} sessions={sessions} />}
          {tab === "data" && <StoredData agentId={agent.id} />}
          {tab === "settings" && <AgentSettings agent={agent} workflows={workflows} />}
        </div>
      </div>
    </>
  );
}

function WorkflowList({ agentId, workflows }: { agentId: string; workflows: WorkflowRow[] }) {
  const router = useRouter();
  const [deleting, setDeleting] = useState<WorkflowRow | null>(null);
  if (!workflows.length) return <EmptyState icon={<WorkflowIcon size={22} />} title="No workflows yet">Create a workflow to define what this agent does.</EmptyState>;
  const duplicate = async (wf: WorkflowRow) => {
    const copy = await api<{ id: string }>("/api/workflows", { method: "POST", json: { agentId, name: `${wf.name} (copy)`, description: wf.description, duplicateOf: wf.id } });
    router.push(`/workflows/${copy.id}`);
  };
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {workflows.map((wf) => {
        const TIcon = TRIGGER_ICON[wf.triggerMode] ?? Play;
        return (
          <Card key={wf.id} className="group flex flex-col p-4 transition-colors hover:border-accent/60">
            <Link href={`/workflows/${wf.id}`} className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium group-hover:text-accent-ink">{wf.name}</span>
                {!wf.enabled && <Badge>disabled</Badge>}
                {wf.hasDraft && (
                  <span title={`Unpublished changes. Triggers run v${wf.version} until they're published.`}>
                    <Badge tone="warning">draft</Badge>
                  </span>
                )}
              </div>
              <p className="mt-0.5 line-clamp-2 text-sm text-muted">{wf.description || "No description"}</p>
            </Link>
            <div className="mt-3 flex items-center gap-3 text-xs text-muted">
              <span className="inline-flex items-center gap-1 capitalize">
                <TIcon size={12} /> {wf.triggerMode}
              </span>
              <span>{wf.nodeCount} nodes</span>
              <span className="inline-flex items-center gap-1">
                <StatusDot status={wf.lastRunStatus} /> {wf.runCount} runs
              </span>
              <span className="ml-auto">
                <TimeAgo ts={wf.updatedAt} />
              </span>
              <button onClick={() => duplicate(wf)} className="rounded p-1 opacity-0 hover:bg-surface-2 group-hover:opacity-100" title="Duplicate">
                <Copy size={13} />
              </button>
              <button
                onClick={() => setDeleting(wf)}
                className="rounded p-1 opacity-0 hover:bg-surface-2 hover:text-danger group-hover:opacity-100"
                title={wf.usedBy.length ? `Used by ${wf.usedBy.map((c) => `${c.name} (${callerAgent(c, agentId)})`).join(", ")}` : "Delete"}
                aria-label={`Delete ${wf.name}`}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </Card>
        );
      })}
      {deleting && (
        <DeleteWorkflowModal
          key={deleting.id}
          workflow={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

/** Confirms a delete, or explains which workflows still call this one and so block it. */
function DeleteWorkflowModal({ workflow, onClose, onDeleted }: { workflow: WorkflowRow; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The server checks again: a workflow may have started calling this one since the page loaded.
  const [usedBy, setUsedBy] = useState(workflow.usedBy);
  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/workflows/${workflow.id}`, { method: "DELETE" });
      onDeleted();
    } catch (e) {
      const callers = (e as { details?: { callers?: WorkflowRow["usedBy"] } }).details?.callers;
      if (callers?.length) setUsedBy(callers);
      else setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const blocked = usedBy.length > 0;
  return (
    <Modal
      open
      onClose={onClose}
      title={blocked ? "Can't delete this workflow" : "Delete workflow"}
      footer={
        blocked ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove} disabled={busy}>
              <Trash2 size={14} /> {busy ? "Deleting…" : "Delete"}
            </Button>
          </>
        )
      }
    >
      {blocked ? (
        <div className="space-y-3 text-sm">
          <p>
            <span className="font-medium">{workflow.name}</span> is used by {usedBy.length === 1 ? "another workflow" : `${usedBy.length} other workflows`}. Remove it from{" "}
            {usedBy.length === 1 ? "that workflow" : "them"} first, then delete it.
          </p>
          <ul className="space-y-1">
            {usedBy.map((c) => (
              <CallerItem key={c.id} caller={c} agentId={workflow.agentId} />
            ))}
          </ul>
        </div>
      ) : (
        <div className="space-y-2 text-sm">
          <p>
            Delete <span className="font-medium">{workflow.name}</span>? Its version history and {workflow.runCount === 1 ? "1 run" : `${workflow.runCount} runs`} are deleted too. This can&apos;t be undone.
          </p>
          {error && <p className="text-xs text-danger">{error}</p>}
        </div>
      )}
    </Modal>
  );
}

const EXAMPLES = {
  "support-tour": { label: "Support triage: guided tour", hint: "A support desk that uses almost every node type, with notes on each node" },
  "order-digest": { label: "Order digest: For each, Switch, Send email", hint: "Loops over orders, routes each by status, and emails a digest" },
} as const;

/** Adds a ready-made example workflow (with notes on each node) and opens it. */
function ExamplesButton({ agentId }: { agentId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const add = async (example: keyof typeof EXAMPLES) => {
    setBusy(true);
    try {
      const { workflowId } = await api<{ workflowId: string }>(`/api/agents/${agentId}/examples`, { method: "POST", json: { example } });
      router.push(`/workflows/${workflowId}`);
    } catch (e) {
      alert((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="relative">
      <Button onClick={() => setOpen((o) => !o)} disabled={busy} aria-expanded={open}>
        <GraduationCap size={14} /> {busy ? "Adding…" : "Add example"}
      </Button>
      {open && !busy && (
        <div className="absolute right-0 z-20 mt-1 w-80 rounded-lg border border-border bg-surface p-1 shadow-lg">
          {(Object.keys(EXAMPLES) as (keyof typeof EXAMPLES)[]).map((k) => (
            <button key={k} onClick={() => add(k)} className="block w-full rounded-md px-3 py-2 text-left hover:bg-bg">
              <div className="text-sm font-medium">{EXAMPLES[k].label}</div>
              <div className="text-xs text-muted">{EXAMPLES[k].hint}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function NewWorkflowButton({ agentId }: { agentId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"blank" | "ai">("blank");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = mode === "ai" ? prompt.trim().length > 0 : name.trim().length > 0;

  const create = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const wf = await api<{ id: string }>("/api/workflows", {
        method: "POST",
        json: { agentId, name: name.trim() || AI_PLACEHOLDER_NAME, description },
      });
      // The editor's assistant dock picks this up, opens, and starts building.
      if (mode === "ai") queueAssistantPrompt(wf.id, prompt.trim());
      router.push(`/workflows/${wf.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const tab = (m: typeof mode, label: ReactNode) => (
    <button
      role="tab"
      aria-selected={mode === m}
      onClick={() => setMode(m)}
      className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium", mode === m ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg")}
    >
      {label}
    </button>
  );

  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <Plus size={14} /> New workflow
      </Button>
      <Modal
        open={open}
        onClose={() => !busy && setOpen(false)}
        title="New workflow"
        footer={
          <Button variant="primary" disabled={!ready || busy} onClick={create}>
            {mode === "ai" ? <Sparkles size={14} /> : null}
            {busy ? "Creating…" : mode === "ai" ? "Create & build with AI" : "Create & open editor"}
          </Button>
        }
      >
        <div className="space-y-3">
          <div role="tablist" aria-label="How to start" className="flex gap-1 rounded-lg bg-surface-2 p-1">
            {tab("blank", "Start blank")}
            {tab("ai", (
              <>
                <Sparkles size={12} /> Describe with AI
              </>
            ))}
          </div>
          {mode === "ai" && (
            <div>
              <Label hint="The assistant builds it in the editor; you can undo or refine">What should it do?</Label>
              <Textarea
                autoFocus
                rows={5}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void create();
                }}
                placeholder="e.g. When a support email arrives by webhook, classify its urgency with an LLM. Draft a reply for urgent ones and return everything else unchanged."
              />
              <p className="mt-1 text-[11px] text-muted">Uses the assistant model chosen in the editor (the agent&apos;s default unless you changed it). ⌘/Ctrl+Enter to create.</p>
            </div>
          )}
          <div>
            <Label hint={mode === "ai" ? "Optional: the assistant names it if you don't" : undefined}>Name</Label>
            <Input
              autoFocus={mode === "blank"}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void create()}
              placeholder="Summarize inbound emails"
            />
          </div>
          {mode === "blank" && (
            <div>
              <Label hint="Shown to agents that can call this workflow as a tool">Description</Label>
              <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
          )}
          {error && <p className="text-xs text-danger">{error}</p>}
        </div>
      </Modal>
    </>
  );
}

interface StoreEntry {
  scope: string;
  scopeLabel: string;
  key: string;
  value: unknown;
  updatedAt: number;
  expiresAt: number | null;
}

/** Values saved by Data store nodes and the agent's store_* tools. */
function StoredData({ agentId }: { agentId: string }) {
  const [entries, setEntries] = useState<StoreEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    api<{ entries: StoreEntry[] }>(`/api/agents/${agentId}/store`).then(
      (r) => setEntries(r.entries),
      (e) => setError((e as Error).message),
    );
  }, [agentId, version]);
  const remove = async (scope: string, key?: string) => {
    await api(`/api/agents/${agentId}/store`, { method: "DELETE", json: { scope, key } });
    setVersion((v) => v + 1);
  };

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!entries) return <p className="text-sm text-muted">Loading…</p>;
  if (!entries.length)
    return (
      <EmptyState icon={<Database size={22} />} title="Nothing stored yet">
        Data store nodes and the agent&apos;s data store tools save values here. They last between runs.
      </EmptyState>
    );
  const groups = [...new Set(entries.map((e) => e.scope))];
  return (
    <div className="space-y-4">
      {groups.map((scope) => {
        const rows = entries.filter((e) => e.scope === scope);
        return (
          <Card key={scope}>
            <div className="flex items-center gap-2 border-b border-border px-4 py-2">
              <Database size={14} className="text-muted" />
              <span className="text-sm font-medium">{rows[0].scopeLabel}</span>
              <Badge>{rows.length}</Badge>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => remove(scope)}>
                Clear all
              </Button>
            </div>
            {rows.map((e, i) => (
              <div key={e.key} className={cn("flex items-start gap-3 px-4 py-2", i && "border-t border-border")}>
                <span className="w-56 shrink-0 truncate font-mono text-xs" title={e.key}>
                  {e.key}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted" title={JSON.stringify(e.value)}>
                  {JSON.stringify(e.value)}
                </span>
                <span className="shrink-0 text-xs text-muted">
                  <TimeAgo ts={e.updatedAt} />
                  {e.expiresAt ? " · expires" : ""}
                </span>
                <button onClick={() => remove(scope, e.key)} className="shrink-0 text-muted hover:text-danger" aria-label={`Delete ${e.key}`}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </Card>
        );
      })}
    </div>
  );
}

function SessionList({ agentId, sessions }: { agentId: string; sessions: Session[] }) {
  const router = useRouter();
  const [viewing, setViewing] = useState<string | null>(null);
  const [data, setData] = useState<{ threads: { memoryKey: string; messages: { role: string; content: string }[] }[] } | null>(null);
  const key = (s: Session) => s.id.slice(agentId.length + 1);

  const open = async (k: string) => {
    setViewing(k);
    setData(null);
    setData(await api(`/api/agents/${agentId}/sessions/${encodeURIComponent(k)}`));
  };
  const clear = async (k: string) => {
    await api(`/api/agents/${agentId}/sessions/${encodeURIComponent(k)}`, { method: "DELETE" });
    setViewing(null);
    router.refresh();
  };

  if (!sessions.length)
    return (
      <EmptyState icon={<MessageSquare size={22} />} title="No sessions yet">
        A session is created on each run (default: <code className="font-mono">default</code>). Nodes with conversation memory store their history per session.
      </EmptyState>
    );
  return (
    <>
      <Card>
        {sessions.map((s, i) => (
          <div key={s.id} className={cn("flex items-center gap-3 px-4 py-2.5", i && "border-t border-border")}>
            <MessageSquare size={14} className="text-muted" />
            <button onClick={() => open(key(s))} className="font-mono text-sm hover:text-accent-ink">
              {key(s)}
            </button>
            <span className="ml-auto text-xs text-muted">
              last used <TimeAgo ts={s.lastUsedAt} />
            </span>
            <Button size="sm" variant="ghost" onClick={() => open(key(s))}>
              View memory
            </Button>
          </div>
        ))}
      </Card>
      <Modal
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title={`Session: ${viewing}`}
        wide
        footer={
          <Button variant="danger" onClick={() => viewing && clear(viewing)}>
            <Trash2 size={14} /> Clear memory
          </Button>
        }
      >
        {!data ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : data.threads.length === 0 ? (
          <p className="text-sm text-muted">No stored conversation memory in this session.</p>
        ) : (
          <div className="space-y-5">
            {data.threads.map((t) => (
              <div key={t.memoryKey}>
                <div className="mb-2 text-xs font-medium text-muted">
                  Memory key <code className="font-mono text-fg">{t.memoryKey}</code> · {t.messages.length} messages
                </div>
                <div className="space-y-2">
                  {t.messages.map((m, i) => (
                    <div key={i} className={cn("rounded-lg px-3 py-2 text-sm whitespace-pre-wrap", m.role === "human" ? "ml-10 bg-accent-soft" : "mr-10 bg-surface-2")}>
                      <div className="mb-0.5 text-[10px] font-semibold tracking-wide text-muted uppercase">{m.role}</div>
                      {m.content || <span className="text-muted">(empty)</span>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </>
  );
}

function AgentSettings({ agent, workflows }: { agent: Agent; workflows: WorkflowRow[] }) {
  const router = useRouter();
  const [form, setForm] = useState({
    name: agent.name,
    description: agent.description,
    defaultProvider: agent.defaultProvider,
    defaultModel: agent.defaultModel,
    systemPrompt: agent.systemPrompt,
  });
  const [saved, setSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  // Calls between this agent's own workflows don't block: they're deleted together. The server checks again on delete.
  const [blockers, setBlockers] = useState<AgentDeleteBlocker[]>(() =>
    workflows
      .map((wf) => ({ workflowId: wf.id, workflowName: wf.name, callers: wf.usedBy.filter((c) => c.agentId !== agent.id) }))
      .filter((b) => b.callers.length),
  );
  const save = async () => {
    await api(`/api/agents/${agent.id}`, { method: "PATCH", json: form });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
    router.refresh();
  };
  const remove = async () => {
    setDeleteError("");
    try {
      await api(`/api/agents/${agent.id}`, { method: "DELETE" });
      router.push("/");
    } catch (e) {
      const found = (e as { details?: { blockers?: AgentDeleteBlocker[] } }).details?.blockers;
      if (found?.length) setBlockers(found);
      else setDeleteError(e instanceof Error ? e.message : String(e));
      setConfirmDelete(false);
    }
  };
  return (
    <div className="max-w-2xl space-y-4">
      <Card className="space-y-3 p-4">
        <div>
          <Label>Name</Label>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div>
          <Label>Description</Label>
          <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </div>
        <div>
          <div className="mb-1 text-xs text-muted">Default model, used by LLM/Agent nodes that don&apos;t pick one</div>
          <ModelPicker provider={form.defaultProvider} model={form.defaultModel} onChange={(p, m) => setForm({ ...form, defaultProvider: p, defaultModel: m })} />
        </div>
        <div>
          <Label hint="Used when a node has no system prompt">Default instructions</Label>
          <Textarea rows={4} value={form.systemPrompt} onChange={(e) => setForm({ ...form, systemPrompt: e.target.value })} placeholder="You are a concise, friendly assistant for ACME Corp." />
        </div>
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={save}>
            Save
          </Button>
          {saved && <span className="text-sm text-success">Saved</span>}
        </div>
      </Card>
      <Card className="p-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium">Delete agent</div>
            <div className="text-sm text-muted">
              {blockers.length ? "Other agents' workflows use some of this agent's workflows. Remove them from those workflows first." : "Deletes its workflows, runs and sessions."}
            </div>
            {deleteError && <div className="mt-1 text-xs text-danger">{deleteError}</div>}
          </div>
          {blockers.length ? (
            <Button variant="danger" disabled title="Used by other agents' workflows">
              <Trash2 size={14} /> Delete
            </Button>
          ) : confirmDelete ? (
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={remove}>
                Confirm delete
              </Button>
            </div>
          ) : (
            <Button variant="danger" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={14} /> Delete
            </Button>
          )}
        </div>
        {blockers.length > 0 && (
          <ul className="mt-3 space-y-2 border-t border-border pt-3 text-sm">
            {blockers.map((b) => (
              <li key={b.workflowId}>
                <Link href={`/workflows/${b.workflowId}`} className="font-medium hover:underline">
                  {b.workflowName}
                </Link>{" "}
                <span className="text-muted">is used by</span>
                <ul className="mt-1 space-y-1 pl-4">
                  {b.callers.map((c) => (
                    <CallerItem key={c.id} caller={c} agentId={agent.id} />
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
