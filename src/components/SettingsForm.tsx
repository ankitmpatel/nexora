"use client";

import { useState } from "react";
import { Badge, Button, Card, Input, Label, Select, api, cn } from "./ui";
import { ModelPicker } from "./ModelPicker";
import { loadModelCatalog, useModelCatalog } from "./useModelCatalog";
import { ProviderCard, type PublicSettings } from "./settings/ProviderCard";
import { EmailAccounts } from "./settings/EmailAccounts";
import type { PublicEmailAccount } from "@/lib/emailAccounts";
import { EMBEDDING_PROVIDERS, EMBEDDING_SUGGESTIONS, type EmbeddingProviderId, type ModelCatalog } from "@/lib/llm/models";

const EMBEDDING_KEYS = ["embedding_provider", "embedding_model", "embedding_api_key", "embedding_base_url"];
const INTEGRATION_KEYS = ["search_provider", "search_api_key", "search_base_url"];
/** Secrets are never sent back: their inputs start empty, and empty means "keep". */
const BLANK_KEYS = ["embedding_api_key", "search_api_key"];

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

type FormTab = "models" | "embeddings" | "integrations";

/** One settings tab's panel; inactive ones stay mounted but hidden so their edits survive. */
const Panel = ({ id, tab, children }: { id: FormTab; tab: string; children: React.ReactNode }) => (
  <section id={`panel-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} hidden={tab !== id} className="space-y-4">
    {children}
  </section>
);

export function SettingsForm({
  tab,
  initial,
  initialCatalog,
  emailAccounts,
}: {
  /** The settings tab being shown; this form holds the models, embeddings and integrations tabs. */
  tab: string;
  initial: PublicSettings;
  initialCatalog: ModelCatalog;
  /** Admins only. */
  emailAccounts?: PublicEmailAccount[];
}) {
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
  const [searchTest, setSearchTest] = useState<{ ok: boolean; text: string } | null>(null);
  const testSearch = async () => {
    setSearchTest({ ok: true, text: "Searching…" });
    try {
      const r = await api<{ ok: boolean; count?: number; first?: string | null; error?: string }>("/api/settings/search-test", {
        method: "POST",
        json: { search_provider: searchProvider, search_api_key: val("search_api_key"), search_base_url: val("search_base_url") },
      });
      setSearchTest(r.ok ? { ok: true, text: `Works: ${r.count} result${r.count === 1 ? "" : "s"}${r.first ? `, first: "${r.first}"` : ""}.` } : { ok: false, text: r.error ?? "Failed" });
    } catch (e) {
      setSearchTest({ ok: false, text: (e as Error).message });
    }
  };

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
    <>
      <Panel id="models" tab={tab}>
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
      </Panel>

      <Panel id="embeddings" tab={tab}>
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
      </Panel>

      <Panel id="integrations" tab={tab}>
        <div>
          <h2 className="text-base font-semibold">Integrations</h2>
          <p className="text-sm text-muted">Web search for the Web search node and agent tool, and the mailboxes &quot;Email received&quot; triggers read.</p>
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

          <div className="flex items-center gap-3">
            <Button variant="primary" size="sm" onClick={saveIntegrations} disabled={!Object.keys(intPending).length}>
              Save web search
            </Button>
            <Button size="sm" onClick={testSearch} disabled={!searchProvider}>
              Test search
            </Button>
            {intMsg && <span className={cn("text-sm", intMsg === "Saved" ? "text-success" : "text-danger")}>{intMsg}</span>}
            {!intMsg && searchTest && <span className={cn("min-w-0 truncate text-xs", searchTest.ok ? "text-success" : "text-danger")} title={searchTest.text}>{searchTest.text}</span>}
          </div>
        </Card>
        <Card className="space-y-3 p-4">
          <div>
            <div className="text-sm font-medium">Email accounts (IMAP)</div>
            <p className="text-xs text-muted">Each Email received trigger picks one of these.</p>
          </div>
          {emailAccounts ? <EmailAccounts initial={emailAccounts} /> : <p className="text-xs text-muted">Only admins can manage email accounts.</p>}
        </Card>
      </Panel>
    </>
  );
}
