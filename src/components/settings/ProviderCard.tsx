"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { Badge, Button, Card, Input, Label, Toggle, api, cn } from "@/components/ui";
import { setModelCatalog } from "@/components/useModelCatalog";
import { credentialProblem, type CatalogModel, type ModelCatalog, type ModelPrice, type ModelUsage, type ProviderStatus } from "@/lib/llm/models";
import { TimeAgo } from "@/components/Time";

export type PublicSettings = Record<string, { value: string; isSet: boolean; fromEnv: boolean }>;

export interface CredentialField {
  key: string;
  label: string;
  secret?: boolean;
  placeholder?: string;
  hint?: string;
}

export const CREDENTIALS: Record<string, CredentialField[]> = {
  anthropic: [{ key: "anthropic_api_key", label: "API key", secret: true, placeholder: "sk-ant-…" }],
  openai: [
    { key: "openai_api_key", label: "API key", secret: true, placeholder: "sk-…" },
    { key: "openai_base_url", label: "Base URL", placeholder: "https://api.openai.com/v1", hint: "Optional: OpenRouter, Groq, LM Studio, vLLM…" },
  ],
  ollama: [{ key: "ollama_base_url", label: "Base URL", placeholder: "http://127.0.0.1:11434" }],
};

const usageCount = (u: ModelUsage) => u.agents.length + u.workflows.length;

function StatusBadge({ s }: { s: ProviderStatus }) {
  if (!s.enabled) return <Badge>Off</Badge>;
  if (!s.configured) return <Badge tone="warning">Needs API key</Badge>;
  if (s.lastError) return <Badge tone="danger">Connection failed</Badge>;
  if (s.checkedAt) return <Badge tone="success">Connected</Badge>;
  return <Badge>Not checked</Badge>;
}

function UsageList({ usage }: { usage: ModelUsage }) {
  return (
    <ul className="space-y-0.5 text-xs">
      {usage.agents.map((a) => (
        <li key={`a-${a.id}`}>
          Default model of agent{" "}
          <Link className="text-accent-ink hover:underline" href={`/agents/${a.id}`}>
            {a.name}
          </Link>
        </li>
      ))}
      {usage.workflows.map((w) => (
        <li key={`w-${w.id}`}>
          {w.nodes} node{w.nodes === 1 ? "" : "s"} in workflow{" "}
          <Link className="text-accent-ink hover:underline" href={`/workflows/${w.id}`}>
            {w.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}

type PriceInput = Partial<Record<keyof ModelPrice, number | null>>;

const usd = (n: number | undefined) => (n === undefined ? "—" : `$${n}`);

function PriceEditor({ m, onSave, onClose }: { m: CatalogModel; onSave: (p: PriceInput) => Promise<void>; onClose: () => void }) {
  const keys: [keyof ModelPrice, string][] = [
    ["input", "Input"],
    ["output", "Output"],
    ["cacheRead", "Cache read"],
    ["cacheWrite", "Cache write"],
  ];
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(keys.map(([k]) => [k, m.price?.[k] !== undefined ? String(m.price[k]) : ""])));
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const bad = keys.some(([k]) => draft[k].trim() !== "" && !(Number(draft[k]) >= 0));
  const missing = num(draft.input) === null || num(draft.output) === null;
  const save = async (p: PriceInput) => {
    await onSave(p);
    onClose();
  };
  return (
    <div className="mt-1.5 ml-11 space-y-2 rounded-md bg-surface-2/60 px-3 py-2">
      <div className="text-[11px] text-muted">
        USD per million tokens. Each call is charged at the price when it finishes, and past runs keep their cost. Without cache prices, cached tokens cost the input price.
      </div>
      <div className="grid grid-cols-4 gap-2">
        {keys.map(([k, label]) => (
          <label key={k} className="space-y-0.5">
            <span className="text-[11px] text-muted">{label}</span>
            <Input className="h-7 text-xs" inputMode="decimal" placeholder={k.startsWith("cache") ? "optional" : "0.00"} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
          </label>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={bad || missing} onClick={() => save(Object.fromEntries(keys.map(([k]) => [k, num(draft[k])])) as PriceInput)}>
          Save price
        </Button>
        {m.priceSource === "custom" && (
          <Button size="sm" variant="ghost" onClick={() => save({ input: null, output: null, cacheRead: null, cacheWrite: null })}>
            {m.provider === "anthropic" || m.provider === "ollama" ? "Reset to built-in" : "Clear price"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {bad && <span className="text-[11px] text-danger">Prices must be numbers of 0 or more.</span>}
      </div>
    </div>
  );
}

function PriceButton({ m, onClick }: { m: CatalogModel; onClick: () => void }) {
  const source = m.priceSource === "custom" ? "set here" : m.priceSource === "free" ? "runs locally" : "built-in list price";
  const title = m.price
    ? `Per million tokens: input ${usd(m.price.input)}, output ${usd(m.price.output)}, cache read ${usd(m.price.cacheRead)}, cache write ${usd(m.price.cacheWrite)} (${source}). Click to change.`
    : "No price: runs that use this model show tokens but no cost. Click to set one.";
  return (
    <button type="button" onClick={onClick} title={title} className={cn("shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] hover:bg-surface-2", m.price ? "text-muted" : "text-warning")}>
      {m.priceSource === "free" ? "free" : m.price ? `${usd(m.price.input)} / ${usd(m.price.output)}` : "set price"}
      {m.priceSource === "custom" && "*"}
    </button>
  );
}

function ModelRow({ m, isDefault, onToggle, onRemove, onPrice }: { m: CatalogModel; isDefault: boolean; onToggle: (v: boolean) => void; onRemove: () => void; onPrice: (p: PriceInput) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [editPrice, setEditPrice] = useState(false);
  const used = usageCount(m.usage);
  const nodes = m.usage.workflows.reduce((n, w) => n + w.nodes, 0);
  const summary = [
    m.usage.agents.length && `${m.usage.agents.length} agent${m.usage.agents.length === 1 ? "" : "s"}`,
    m.usage.workflows.length && `${nodes} node${nodes === 1 ? "" : "s"} in ${m.usage.workflows.length} workflow${m.usage.workflows.length === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="px-4 py-2">
      <div className="flex items-center gap-3">
        <Toggle checked={m.enabled} onChange={onToggle} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-mono text-xs">{m.model}</span>
            {isDefault && <Badge tone="accent">default</Badge>}
            {!m.enabled && used > 0 && <Badge tone="warning">in use · not enabled</Badge>}
            {m.available === false && (
              <span title="The provider didn't list this model on the last refresh. It may be retired, renamed, or need different access.">
                <Badge tone="warning">not listed by provider</Badge>
              </span>
            )}
            {m.source === "custom" && m.inCatalog && <Badge>custom</Badge>}
          </div>
          {m.label && <div className="truncate text-[11px] text-muted">{m.label}</div>}
        </div>
        {used > 0 ? (
          <button type="button" onClick={() => setOpen(!open)} className="flex shrink-0 items-center gap-0.5 text-[11px] text-muted hover:text-fg">
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {summary}
          </button>
        ) : (
          <span className="shrink-0 text-[11px] text-muted/70">unused</span>
        )}
        <PriceButton m={m} onClick={() => setEditPrice(!editPrice)} />
        {m.source === "custom" && m.inCatalog ? (
          <button type="button" onClick={onRemove} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-danger" title="Remove" aria-label={`Remove ${m.model}`}>
            <Trash2 size={13} />
          </button>
        ) : (
          <span className="w-[21px]" />
        )}
      </div>
      {open && (
        <div className="mt-1.5 ml-11 rounded-md bg-surface-2/60 px-3 py-2">
          <UsageList usage={m.usage} />
        </div>
      )}
      {editPrice && <PriceEditor m={m} onSave={onPrice} onClose={() => setEditPrice(false)} />}
    </div>
  );
}

export function ProviderCard({
  status,
  catalog,
  settings,
  edits,
  onEdit,
  onSave,
}: {
  status: ProviderStatus;
  catalog: ModelCatalog;
  settings: PublicSettings;
  edits: Record<string, string>;
  onEdit: (key: string, value: string) => void;
  onSave: (patch: Record<string, string>) => Promise<void>;
}) {
  const id = status.id;
  const fields = CREDENTIALS[id] ?? [];
  const models = catalog.models.filter((m) => m.provider === id);
  const shown = models.filter((m) => m.enabled || !m.inCatalog || usageCount(m.usage) > 0);
  const more = models.filter((m) => !shown.includes(m));
  const enabledCount = models.filter((m) => m.enabled).length;

  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [query, setQuery] = useState("");
  const [newModel, setNewModel] = useState("");
  const [error, setError] = useState("");

  const pending = Object.fromEntries(fields.filter((f) => f.key in edits).map((f) => [f.key, edits[f.key]]));
  const dirty = Object.keys(pending).length > 0;
  const problems = Object.fromEntries(Object.entries(pending).map(([k, v]) => [k, credentialProblem(k, v)]).filter(([, p]) => p));
  const invalid = Object.keys(problems).length > 0;
  const val = (f: CredentialField) => (f.key in edits ? edits[f.key] : f.secret ? "" : (settings[f.key]?.value ?? ""));

  const call = async (fn: () => Promise<ModelCatalog>) => {
    setError("");
    try {
      setModelCatalog(await fn());
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const toggleModel = (m: CatalogModel, enabled: boolean) => call(() => api("/api/models", { method: "PATCH", json: { provider: id, model: m.model, enabled } }));
  const removeModel = (m: CatalogModel) => call(() => api("/api/models", { method: "DELETE", json: { provider: id, model: m.model } }));
  const setPrice = (m: CatalogModel, price: PriceInput) => call(() => api("/api/models", { method: "PATCH", json: { provider: id, model: m.model, price } }));
  const toggleProvider = (enabled: boolean) => call(() => api("/api/models/providers", { method: "PATCH", json: { provider: id, enabled } }));
  const addModel = async () => {
    if (!newModel.trim()) return;
    await call(() => api("/api/models", { method: "POST", json: { provider: id, model: newModel.trim() } }));
    setNewModel("");
  };

  const refresh = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await api<{ result: { ok: boolean; found: number; added: number; error?: string }; catalog: ModelCatalog }>("/api/models/refresh", { method: "POST", json: { provider: id } });
      setModelCatalog(res.catalog);
      const r = res.result;
      setNote(
        r.ok
          ? { ok: true, text: `Connected. ${r.found} model${r.found === 1 ? "" : "s"} available${r.added ? `, ${r.added} new (switched ${id === "ollama" && r.added === r.found ? "on" : "off"})` : ""}.` }
          : { ok: false, text: r.error ?? "Failed" },
      );
      if (r.ok && r.added && id !== "ollama") setShowMore(true);
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const saveCredentials = async () => {
    try {
      await onSave(pending);
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
      return;
    }
    await refresh();
  };

  const q = query.trim().toLowerCase();
  const filtered = q ? more.filter((m) => m.model.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)) : more;
  const isDefault = (m: CatalogModel) => catalog.defaults.provider === id && catalog.defaults.model === m.model;

  return (
    <div id={`provider-${id}`} className="scroll-mt-6 rounded-lg target:ring-2 target:ring-accent">
      <Card>
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-sm font-semibold">
              {status.label} <StatusBadge s={status} />
            </div>
            <div className="text-xs text-muted">
              {status.host} · {enabledCount} model{enabledCount === 1 ? "" : "s"} enabled
              {status.checkedAt ? (
                <>
                  {" · checked "}
                  <TimeAgo ts={status.checkedAt} />
                </>
              ) : null}
            </div>
          </div>
          <Toggle checked={status.enabled} onChange={toggleProvider} label={<span className="text-xs text-muted">{status.enabled ? "On" : "Off"}</span>} />
        </div>

        {!status.enabled && (
          <p className="border-b border-border bg-surface-2/50 px-4 py-2 text-xs text-muted">
            Off: pickers mark it, and any agent, node, or assistant still set to it fails with a clear error instead of calling {status.label}.
          </p>
        )}

        <div className="space-y-3 px-4 py-3">
          {fields.map((f) => (
            <div key={f.key}>
              <Label
                hint={
                  f.secret ? (
                    settings[f.key]?.isSet ? (
                      <Badge tone="success">
                        {settings[f.key].fromEnv ? "from env" : "set"} · {settings[f.key].value}
                      </Badge>
                    ) : (
                      <Badge>not set</Badge>
                    )
                  ) : (
                    f.hint
                  )
                }
              >
                {f.label}
              </Label>
              <div className="flex gap-2">
                <Input
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  placeholder={f.secret && settings[f.key]?.isSet ? "•••••• (leave empty to keep)" : f.placeholder}
                  value={val(f)}
                  onChange={(e) => onEdit(f.key, e.target.value)}
                />
                {f.secret && settings[f.key]?.isSet && !settings[f.key].fromEnv && (
                  <Button variant="ghost" onClick={() => onSave({ [f.key]: "" })}>
                    Remove
                  </Button>
                )}
              </div>
              {problems[f.key] && <p className="mt-1 text-xs text-danger">{problems[f.key]}</p>}
            </div>
          ))}
          {status.lastError && !note && <p className="text-xs text-danger">Last check: {status.lastError}</p>}
          {note && <p className={cn("text-xs", note.ok ? "text-success" : "text-danger")}>{note.text}</p>}
          <div className="flex gap-2">
            {dirty && (
              <Button variant="primary" size="sm" onClick={saveCredentials} disabled={busy || invalid}>
                Save & test
              </Button>
            )}
            <Button size="sm" onClick={refresh} disabled={busy || !status.configured} title={status.configured ? undefined : "Add credentials first"}>
              <RefreshCw size={13} className={cn(busy && "animate-spin")} /> {status.checkedAt ? "Refresh models" : "Test connection & list models"}
            </Button>
          </div>
        </div>

        <div className={cn("border-t border-border", !status.enabled && "opacity-60")}>
          <div className="flex items-baseline justify-between px-4 pt-3 pb-1">
            <div className="text-xs font-semibold tracking-wide text-muted uppercase">Models</div>
            <div className="text-[11px] text-muted">Enabled models appear in model pickers</div>
          </div>
          {shown.length ? (
            <div className="divide-y divide-border/60">
              {shown.map((m) => (
                <ModelRow key={m.model} m={m} isDefault={isDefault(m)} onToggle={(v) => toggleModel(m, v)} onRemove={() => removeModel(m)} onPrice={(p) => setPrice(m, p)} />
              ))}
            </div>
          ) : (
            <p className="px-4 py-2 text-xs text-muted">
              {id === "ollama" ? "No models yet. Use Test connection to list the models installed in Ollama." : "No models enabled."}
            </p>
          )}

          {more.length > 0 && (
            <div className="border-t border-border/60">
              <button type="button" onClick={() => setShowMore(!showMore)} className="flex w-full items-center gap-1 px-4 py-2 text-xs text-muted hover:text-fg">
                {showMore ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {more.length} more available from {status.label}
              </button>
              {showMore && (
                <>
                  {more.length > 8 && (
                    <div className="relative px-4 pb-2">
                      <Search size={13} className="pointer-events-none absolute top-2.5 left-6.5 text-muted" />
                      <Input className="pl-7 text-xs" placeholder="Filter models" value={query} onChange={(e) => setQuery(e.target.value)} />
                    </div>
                  )}
                  <div className="max-h-80 divide-y divide-border/60 overflow-y-auto">
                    {filtered.map((m) => (
                      <ModelRow key={m.model} m={m} isDefault={isDefault(m)} onToggle={(v) => toggleModel(m, v)} onRemove={() => removeModel(m)} onPrice={(p) => setPrice(m, p)} />
                    ))}
                    {!filtered.length && <p className="px-4 py-2 text-xs text-muted">No match.</p>}
                  </div>
                </>
              )}
            </div>
          )}

          <div className="flex gap-2 border-t border-border/60 px-4 py-3">
            <Input
              className="font-mono text-xs"
              placeholder="Add a model by id (a fine-tune, a new release…)"
              value={newModel}
              onChange={(e) => setNewModel(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addModel()}
            />
            <Button size="sm" onClick={addModel} disabled={!newModel.trim()}>
              <Plus size={13} /> Add
            </Button>
          </div>
          {error && <p className="px-4 pb-3 text-xs text-danger">{error}</p>}
        </div>
      </Card>
    </div>
  );
}
