"use client";

import { useState } from "react";
import { Badge, Button, Card, Input, Label, Select, api, cn } from "./ui";
import { ModelPicker } from "./ModelPicker";
import { loadModelCatalog, useModelCatalog } from "./useModelCatalog";
import { ProviderCard, type PublicSettings } from "./settings/ProviderCard";
import { EMBEDDING_PROVIDERS, EMBEDDING_SUGGESTIONS, type EmbeddingProviderId, type ModelCatalog } from "@/lib/llm/models";

const EMBEDDING_KEYS = ["embedding_provider", "embedding_model", "embedding_api_key", "embedding_base_url"];
const INTEGRATION_KEYS = ["search_provider", "search_api_key", "search_base_url", "imap_host", "imap_port", "imap_secure", "imap_user", "imap_password"];
/** Secrets are never sent back: their inputs start empty, and empty means "keep". */
const BLANK_KEYS = ["embedding_api_key", "search_api_key", "imap_password"];

function DefaultModelCard({ catalog, onSave }: { catalog: ModelCatalog; onSave: (patch: Record<string, string>) => Promise<void> }) {
  const [draft, setDraft] = useState<{ provider: string; model: string } | null>(null);
  const value = draft ?? catalog.defaults;
  const changed = draft && (draft.provider !== catalog.defaults.provider || draft.model !== catalog.defaults.model);
  return (
    <Card className="space-y-3 p-4">
      <div>
        <div className="text-sm font-semibold">Default model</div>
        <p className="text-xs text-muted">Preselected for new agents. Workflow nodes left on “Agent default” use their agent’s model, which you can change per agent.</p>
      </div>
      <ModelPicker provider={value.provider} model={value.model} onChange={(provider, model) => setDraft({ provider, model })} />
      {changed && (
        <div className="flex gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={!value.model.trim()}
            onClick={async () => {
              await onSave({ default_provider: value.provider, default_model: value.model.trim() });
              await loadModelCatalog(true);
              setDraft(null);
            }}
          >
            Save default
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
      )}
    </Card>
  );
}

export function SettingsForm({ initial, initialCatalog }: { initial: PublicSettings; initialCatalog: ModelCatalog }) {
  const catalog = useModelCatalog(initialCatalog) ?? initialCatalog;
  const [settings, setSettings] = useState(initial);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");

  const val = (k: string) => (k in edits ? edits[k] : BLANK_KEYS.includes(k) ? "" : (settings[k]?.value ?? ""));
  const set = (k: string, v: string) => setEdits((e) => ({ ...e, [k]: v }));

  /** Save some settings; drops just those keys from the pending edits. */
  const save = async (patch: Record<string, string>) => {
    const res = await api<PublicSettings>("/api/settings", { method: "PUT", json: patch });
    setSettings(res);
    setEdits((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !(k in patch))));
  };

  const embPending = Object.fromEntries(Object.entries(edits).filter(([k]) => EMBEDDING_KEYS.includes(k)));
  const saveEmbeddings = async () => {
    await save(embPending);
    setMsg("Saved");
    setTimeout(() => setMsg(""), 1500);
  };

  const intPending = Object.fromEntries(Object.entries(edits).filter(([k]) => INTEGRATION_KEYS.includes(k)));
  const [intMsg, setIntMsg] = useState("");
  const saveIntegrations = async () => {
    try {
      await save(intPending);
      setIntMsg("Saved");
    } catch (e) {
      setIntMsg((e as Error).message);
    }
    setTimeout(() => setIntMsg(""), 2500);
  };
  const searchProvider = val("search_provider");

  const status = (k: string) =>
    settings[k]?.isSet ? (
      <Badge tone="success">
        {settings[k].fromEnv ? "from env" : "set"} · {settings[k].value}
      </Badge>
    ) : (
      <Badge>not set</Badge>
    );

  const embProvider = (val("embedding_provider") || "local") as EmbeddingProviderId;

  const ready = catalog.providers.filter((p) => p.enabled && p.configured);
  const active = catalog.models.filter((m) => m.enabled && ready.some((p) => p.id === m.provider));
  const broken = catalog.models.filter((m) => m.usage.agents.length + m.usage.workflows.length > 0 && (!m.enabled || !ready.some((p) => p.id === m.provider)));

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div>
          <h2 className="text-base font-semibold">Models & providers</h2>
          <p className="text-sm text-muted">
            <span className="font-medium text-fg">{active.length}</span> model{active.length === 1 ? "" : "s"} ready to use across{" "}
            <span className="font-medium text-fg">{ready.length}</span> provider{ready.length === 1 ? "" : "s"}. Enabled models are what the pickers in agents, workflow nodes, and the
            assistant offer.
          </p>
          {broken.length > 0 && (
            <p className="mt-1 text-sm text-warning">
              {broken.length} model{broken.length === 1 ? " is" : "s are"} used by agents or workflows but not enabled, or their provider is off or not set up:{" "}
              {broken.map((m, i) => (
                <span key={`${m.provider}:${m.model}`}>
                  {i > 0 && ", "}
                  <a href={`#provider-${m.provider}`} className="font-mono text-xs underline underline-offset-2">
                    {m.model}
                  </a>
                </span>
              ))}
              .
            </p>
          )}
        </div>

        <DefaultModelCard catalog={catalog} onSave={save} />

        {catalog.providers.map((p) => (
          <ProviderCard key={p.id} status={p} catalog={catalog} settings={settings} edits={edits} onEdit={set} onSave={save} />
        ))}
      </section>

      <section className="space-y-4">
        <div>
          <h2 className="text-base font-semibold">Embeddings</h2>
          <p className="text-sm text-muted">
            Default for new knowledge bases (each one can be switched later on the Knowledge page). Anthropic and Groq have no embeddings API. Built-in works offline with no key and
            matches keywords; an embedding model also matches meaning.
          </p>
        </div>
        <Card className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>Provider</Label>
              <Select value={embProvider} onChange={(e) => (set("embedding_provider", e.target.value), set("embedding_model", EMBEDDING_SUGGESTIONS[e.target.value as EmbeddingProviderId][0]))}>
                {EMBEDDING_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Model</Label>
              <Input list="emb-models" className="font-mono text-xs" disabled={embProvider === "local"} value={val("embedding_model")} onChange={(e) => set("embedding_model", e.target.value)} />
              <datalist id="emb-models">
                {EMBEDDING_SUGGESTIONS[embProvider]?.map((m) => <option key={m} value={m} />)}
              </datalist>
            </div>
          </div>
          {embProvider === "openai" && (
            <div className="space-y-3 rounded-md border border-border p-3">
              <p className="text-xs text-muted">
                Optional. Leave empty to reuse the OpenAI / compatible key and base URL above. Set these when chat uses a provider without embeddings (such as Groq) but embeddings
                should go to OpenAI, Mistral, Jina, etc.
              </p>
              <div>
                <Label hint={status("embedding_api_key")}>Embeddings API key</Label>
                <div className="flex gap-2">
                  <Input
                    type="password"
                    autoComplete="off"
                    placeholder={settings.embedding_api_key?.isSet ? "•••••• (leave empty to keep)" : "sk-…"}
                    value={val("embedding_api_key")}
                    onChange={(e) => set("embedding_api_key", e.target.value)}
                  />
                  {settings.embedding_api_key?.isSet && (
                    <Button variant="ghost" onClick={() => save({ embedding_api_key: "" })}>
                      Remove
                    </Button>
                  )}
                </div>
              </div>
              <div>
                <Label>Embeddings base URL</Label>
                <Input placeholder="https://api.openai.com/v1" value={val("embedding_base_url")} onChange={(e) => set("embedding_base_url", e.target.value)} />
              </div>
            </div>
          )}
          <div className="flex items-center gap-3">
            <Button variant="primary" size="sm" onClick={saveEmbeddings} disabled={!Object.keys(embPending).length}>
              Save embeddings
            </Button>
            {msg && <span className="text-sm text-success">{msg}</span>}
          </div>
        </Card>
      </section>

      <section className="space-y-4" id="integrations">
        <div>
          <h2 className="text-base font-semibold">Integrations</h2>
          <p className="text-sm text-muted">Web search for the Web search node and agent tool, and the mailbox the &quot;Email received&quot; trigger reads.</p>
        </div>
        <Card className="space-y-4 p-4">
          <div className="text-sm font-medium">Web search</div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Provider</Label>
              <Select value={searchProvider} onChange={(e) => set("search_provider", e.target.value)}>
                <option value="">Not set up</option>
                <option value="tavily">Tavily</option>
                <option value="brave">Brave Search</option>
                <option value="searxng">SearXNG (self-hosted)</option>
              </Select>
            </div>
            {searchProvider === "searxng" ? (
              <div>
                <Label>SearXNG URL</Label>
                <Input placeholder="http://localhost:8888" value={val("search_base_url")} onChange={(e) => set("search_base_url", e.target.value)} />
                <p className="mt-1 text-[11px] text-muted">Enable the json format in its settings.yml.</p>
              </div>
            ) : searchProvider ? (
              <div>
                <Label hint={status("search_api_key")}>API key</Label>
                <Input type="password" autoComplete="off" placeholder={settings.search_api_key?.isSet ? "•••••• (leave empty to keep)" : "API key"} value={val("search_api_key")} onChange={(e) => set("search_api_key", e.target.value)} />
              </div>
            ) : null}
          </div>

          <div className="border-t border-border pt-4 text-sm font-medium">Email account (IMAP)</div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Server</Label>
              <Input placeholder="imap.example.com" value={val("imap_host")} onChange={(e) => set("imap_host", e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Port</Label>
                <Input value={val("imap_port")} onChange={(e) => set("imap_port", e.target.value)} />
              </div>
              <div>
                <Label>TLS</Label>
                <Select value={val("imap_secure") || "true"} onChange={(e) => set("imap_secure", e.target.value)}>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </Select>
              </div>
            </div>
            <div>
              <Label>Username</Label>
              <Input autoComplete="off" value={val("imap_user")} onChange={(e) => set("imap_user", e.target.value)} />
            </div>
            <div>
              <Label hint={status("imap_password")}>Password</Label>
              <Input type="password" autoComplete="new-password" placeholder={settings.imap_password?.isSet ? "•••••• (leave empty to keep)" : "App password"} value={val("imap_password")} onChange={(e) => set("imap_password", e.target.value)} />
            </div>
          </div>
          <p className="text-[11px] text-muted">Use an app password where the provider offers one. Messages the trigger starts a run for are marked read.</p>
          <div className="flex items-center gap-3">
            <Button variant="primary" size="sm" onClick={saveIntegrations} disabled={!Object.keys(intPending).length}>
              Save integrations
            </Button>
            {intMsg && <span className={cn("text-sm", intMsg === "Saved" ? "text-success" : "text-danger")}>{intMsg}</span>}
          </div>
        </Card>
      </section>
    </div>
  );
}
