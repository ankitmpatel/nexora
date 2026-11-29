"use client";

import { useState } from "react";
import { Badge, Button, Card, Input, Label, Select, api } from "./ui";
import { EMBEDDING_PROVIDERS, EMBEDDING_SUGGESTIONS, type EmbeddingProviderId } from "@/lib/llm/models";

type Pub = Record<string, { value: string; isSet: boolean; fromEnv: boolean }>;

const SECRET = ["anthropic_api_key", "openai_api_key", "embedding_api_key"];

export function SettingsForm({ initial }: { initial: Pub }) {
  const [settings, setSettings] = useState(initial);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");

  const val = (k: string) => (k in edits ? edits[k] : SECRET.includes(k) ? "" : settings[k]?.value ?? "");
  const set = (k: string, v: string) => setEdits((e) => ({ ...e, [k]: v }));

  const save = async (patch = edits) => {
    const res = await api<Pub>("/api/settings", { method: "PUT", json: patch });
    setSettings(res);
    setEdits({});
    setMsg("Saved");
    setTimeout(() => setMsg(""), 1500);
  };

  const status = (k: string) =>
    settings[k]?.isSet ? <Badge tone="success">{settings[k].fromEnv ? "from env" : "set"} · {settings[k].value}</Badge> : <Badge>not set</Badge>;

  const embProvider = (val("embedding_provider") || "local") as EmbeddingProviderId;

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-4">
        <div className="text-sm font-semibold">Anthropic</div>
        <div>
          <Label hint={status("anthropic_api_key")}>API key</Label>
          <div className="flex gap-2">
            <Input type="password" autoComplete="off" placeholder={settings.anthropic_api_key?.isSet ? "•••••• (leave empty to keep)" : "sk-ant-…"} value={val("anthropic_api_key")} onChange={(e) => set("anthropic_api_key", e.target.value)} />
            {settings.anthropic_api_key?.isSet && !settings.anthropic_api_key.fromEnv && (
              <Button variant="ghost" onClick={() => save({ anthropic_api_key: "" })}>
                Remove
              </Button>
            )}
          </div>
        </div>
      </Card>

      <Card className="space-y-4 p-4">
        <div className="text-sm font-semibold">OpenAI / OpenAI-compatible</div>
        <div>
          <Label hint={status("openai_api_key")}>API key</Label>
          <div className="flex gap-2">
            <Input type="password" autoComplete="off" placeholder={settings.openai_api_key?.isSet ? "•••••• (leave empty to keep)" : "sk-…"} value={val("openai_api_key")} onChange={(e) => set("openai_api_key", e.target.value)} />
            {settings.openai_api_key?.isSet && !settings.openai_api_key.fromEnv && (
              <Button variant="ghost" onClick={() => save({ openai_api_key: "" })}>
                Remove
              </Button>
            )}
          </div>
        </div>
        <div>
          <Label hint="Optional: OpenRouter, LM Studio, vLLM…">Base URL</Label>
          <Input placeholder="https://api.openai.com/v1" value={val("openai_base_url")} onChange={(e) => set("openai_base_url", e.target.value)} />
        </div>
      </Card>

      <Card className="space-y-4 p-4">
        <div className="text-sm font-semibold">Ollama</div>
        <div>
          <Label>Base URL</Label>
          <Input value={val("ollama_base_url")} onChange={(e) => set("ollama_base_url", e.target.value)} />
        </div>
      </Card>

      <Card className="space-y-4 p-4">
        <div>
          <div className="text-sm font-semibold">Embeddings (knowledge bases)</div>
          <p className="text-xs text-muted">
            Default for new knowledge bases (each one can be switched later on the Knowledge page). Anthropic and Groq have no embeddings API.
            Built-in works offline with no key and matches keywords; an embedding model also matches meaning.
          </p>
        </div>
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
              Optional. Leave empty to reuse the OpenAI / compatible key and base URL above. Set these when chat uses a provider without embeddings
              (such as Groq) but embeddings should go to OpenAI, Mistral, Jina, etc.
            </p>
            <div>
              <Label hint={status("embedding_api_key")}>Embeddings API key</Label>
              <div className="flex gap-2">
                <Input type="password" autoComplete="off" placeholder={settings.embedding_api_key?.isSet ? "•••••• (leave empty to keep)" : "sk-…"} value={val("embedding_api_key")} onChange={(e) => set("embedding_api_key", e.target.value)} />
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
      </Card>

      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={() => save()} disabled={!Object.keys(edits).length}>
          Save settings
        </Button>
        {msg && <span className="text-sm text-success">{msg}</span>}
      </div>
    </div>
  );
}
