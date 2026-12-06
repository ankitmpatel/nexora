"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, FileText, Plus, Search, Trash2, Upload } from "lucide-react";
import { Badge, Button, Card, EmptyState, Input, Label, Modal, Select, Textarea, api, cn } from "@/components/ui";
import { EMBEDDING_PROVIDERS, EMBEDDING_SUGGESTIONS, type EmbeddingProviderId } from "@/lib/llm/models";
import { TimeAgo } from "@/components/Time";

interface KbRow {
  id: string;
  name: string;
  description: string;
  embeddingProvider: string;
  embeddingModel: string;
  documentCount: number;
  chunkCount: number;
}
interface Doc {
  id: string;
  name: string;
  chunkCount: number;
  createdAt: number;
}

export function KnowledgeView({ initial, defaults }: { initial: KbRow[]; defaults: { provider: string; model: string } }) {
  const [kbs, setKbs] = useState(initial);
  const [selected, setSelected] = useState<string | null>(initial[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const refresh = async () => setKbs(await api<KbRow[]>("/api/knowledge"));

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-4 px-6 py-6 md:grid-cols-[260px_1fr]">
      <div className="space-y-2">
        <Button variant="primary" className="w-full" onClick={() => setCreating(true)}>
          <Plus size={14} /> New knowledge base
        </Button>
        {kbs.map((k) => (
          <button
            key={k.id}
            onClick={() => setSelected(k.id)}
            className={cn("w-full rounded-lg border p-3 text-left", selected === k.id ? "border-accent bg-accent-soft/50" : "border-border bg-surface hover:border-border-strong")}
          >
            <div className="truncate text-sm font-medium">{k.name}</div>
            <div className="mt-0.5 text-xs text-muted">
              {k.documentCount} docs · {k.chunkCount} chunks
            </div>
          </button>
        ))}
      </div>
      <div>
        {selected ? (
          <KbDetail key={selected} kbId={selected} onChange={refresh} onDeleted={() => (setSelected(null), refresh())} />
        ) : (
          <EmptyState icon={<BookOpen size={22} />} title="No knowledge base selected">
            Create a knowledge base, then add text or upload .txt / .md files.
          </EmptyState>
        )}
      </div>
      <CreateKbModal
        open={creating}
        defaults={defaults}
        onClose={() => setCreating(false)}
        onCreated={async (id) => {
          setCreating(false);
          await refresh();
          setSelected(id);
        }}
      />
    </div>
  );
}

function CreateKbModal({ open, onClose, onCreated, defaults }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; defaults: { provider: string; model: string } }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [err, setErr] = useState("");
  const create = async () => {
    try {
      const kb = await api<{ id: string }>("/api/knowledge", { method: "POST", json: { name, description } });
      setName("");
      setDescription("");
      onCreated(kb.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="New knowledge base" footer={<Button variant="primary" disabled={!name.trim()} onClick={create}>Create</Button>}>
      <div className="space-y-3">
        <div>
          <Label>Name</Label>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Product docs" />
        </div>
        <div>
          <Label>Description</Label>
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <p className="text-xs text-muted">
          Embeddings: <code className="font-mono">{EMBEDDING_PROVIDERS.find((p) => p.id === defaults.provider)?.label ?? defaults.provider} / {defaults.model}</code>. You can switch it later.
        </p>
        {err && <p className="text-sm text-danger">{err}</p>}
      </div>
    </Modal>
  );
}

function KbDetail({ kbId, onChange, onDeleted }: { kbId: string; onChange: () => void; onDeleted: () => void }) {
  const [data, setData] = useState<{ kb: KbRow & { createdAt: number }; documents: Doc[] } | null>(null);
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ content: string; score: number; document: string }[] | null>(null);
  const [editingEmb, setEditingEmb] = useState(false);
  const [notice, setNotice] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () => api<{ kb: KbRow & { createdAt: number }; documents: Doc[] }>(`/api/knowledge/${kbId}`).then(setData);
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kbId]);

  const ingest = async (body: RequestInit & { json?: unknown }) => {
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      await api(`/api/knowledge/${kbId}/documents`, { method: "POST", ...body });
      setName("");
      setContent("");
      await load();
      onChange();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) {
      const form = new FormData();
      form.append("file", f);
      await ingest({ body: form });
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  const search = async () => {
    setErr("");
    try {
      setHits(await api(`/api/knowledge/${kbId}/search`, { method: "POST", json: { query, k: 4 } }));
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const removeDoc = async (docId: string) => {
    await api(`/api/knowledge/${kbId}/documents/${docId}`, { method: "DELETE" });
    await load();
    onChange();
  };

  const removeKb = async () => {
    await api(`/api/knowledge/${kbId}`, { method: "DELETE" });
    onDeleted();
  };

  if (!data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{data.kb.name}</h2>
          <p className="text-sm text-muted">{data.kb.description}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Badge>
              {EMBEDDING_PROVIDERS.find((p) => p.id === data.kb.embeddingProvider)?.label ?? data.kb.embeddingProvider} / {data.kb.embeddingModel}
            </Badge>
            <Badge>id: {data.kb.id}</Badge>
            <button className="text-xs text-accent-ink hover:underline" onClick={() => setEditingEmb((v) => !v)}>
              {editingEmb ? "Cancel" : "Change embeddings"}
            </button>
          </div>
        </div>
        <Button variant="danger" size="sm" onClick={removeKb}>
          <Trash2 size={13} /> Delete
        </Button>
      </div>

      {editingEmb && (
        <EmbeddingSwitcher
          kb={data.kb}
          onDone={async (n) => {
            setEditingEmb(false);
            setErr("");
            setNotice(n ? `Re-embedded ${n} chunks.` : "Embeddings updated.");
            await load();
            onChange();
          }}
        />
      )}
      {notice && <div className="rounded-md bg-success/10 px-3 py-2 text-sm text-success">{notice}</div>}
      {err && <div className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>}

      <Card className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">Add document</div>
          <input ref={fileRef} type="file" multiple accept=".txt,.md,.markdown,.json,.csv,.html" className="hidden" onChange={(e) => upload(e.target.files)} />
          <Button size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Upload size={13} /> Upload files
          </Button>
        </div>
        <Input placeholder="Document name" value={name} onChange={(e) => setName(e.target.value)} />
        <Textarea rows={6} placeholder="Paste text…" value={content} onChange={(e) => setContent(e.target.value)} />
        <Button variant="primary" disabled={busy || !name.trim() || !content.trim()} onClick={() => ingest({ json: { name, content } })}>
          {busy ? "Embedding…" : "Add & embed"}
        </Button>
      </Card>

      <Card className="space-y-3 p-4">
        <div className="text-sm font-semibold">Test search</div>
        <div className="flex gap-2">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ask something…" onKeyDown={(e) => e.key === "Enter" && query && search()} />
          <Button onClick={search} disabled={!query}>
            <Search size={13} /> Search
          </Button>
        </div>
        {hits && (hits.length === 0 ? <p className="text-sm text-muted">No results.</p> : null)}
        {hits?.map((h, i) => (
          <div key={i} className="rounded-md bg-surface-2 p-2.5 text-sm">
            <div className="mb-1 flex gap-2 text-xs text-muted">
              <span className="font-medium text-fg">{h.document}</span> score {h.score}
            </div>
            <div className="line-clamp-4 whitespace-pre-wrap">{h.content}</div>
          </div>
        ))}
      </Card>

      <Card>
        <div className="border-b border-border px-4 py-2.5 text-sm font-semibold">Documents ({data.documents.length})</div>
        {data.documents.length === 0 && <p className="p-4 text-sm text-muted">No documents yet.</p>}
        {data.documents.map((d) => (
          <div key={d.id} className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm last:border-0">
            <FileText size={14} className="text-muted" />
            <span className="min-w-0 flex-1 truncate">{d.name}</span>
            <span className="text-xs text-muted">{d.chunkCount} chunks</span>
            <span className="text-xs text-muted">
              <TimeAgo ts={d.createdAt} />
            </span>
            <button onClick={() => removeDoc(d.id)} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-danger" aria-label="Delete document">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </Card>
    </div>
  );
}

function EmbeddingSwitcher({ kb, onDone }: { kb: KbRow; onDone: (reembedded: number) => void }) {
  const [provider, setProvider] = useState<EmbeddingProviderId>((EMBEDDING_PROVIDERS.some((p) => p.id === kb.embeddingProvider) ? kb.embeddingProvider : "local") as EmbeddingProviderId);
  const [model, setModel] = useState(kb.embeddingModel);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const apply = async () => {
    setBusy(true);
    setErr("");
    try {
      const res = await api<{ reembedded: number }>(`/api/knowledge/${kb.id}`, { method: "PATCH", json: { embeddingProvider: provider, embeddingModel: model } });
      onDone(res.reembedded);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-3 p-4">
      <div className="text-sm font-semibold">Embeddings for this knowledge base</div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label>Provider</Label>
          <Select
            value={provider}
            onChange={(e) => {
              const p = e.target.value as EmbeddingProviderId;
              setProvider(p);
              setModel(EMBEDDING_SUGGESTIONS[p][0]);
            }}
          >
            {EMBEDDING_PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Model</Label>
          <Input list="kb-emb-models" className="font-mono text-xs" disabled={provider === "local"} value={model} onChange={(e) => setModel(e.target.value)} />
          <datalist id="kb-emb-models">
            {EMBEDDING_SUGGESTIONS[provider].map((m) => <option key={m} value={m} />)}
          </datalist>
        </div>
      </div>
      <p className="text-xs text-muted">
        {kb.chunkCount ? `All ${kb.chunkCount} chunks are re-embedded with the new model. If that fails, nothing changes.` : "No chunks yet, so nothing needs re-embedding."}
      </p>
      {err && <p className="text-sm text-danger">{err}</p>}
      <Button variant="primary" size="sm" disabled={busy || !model.trim() || (provider === kb.embeddingProvider && model === kb.embeddingModel)} onClick={apply}>
        {busy ? "Re-embedding…" : "Apply"}
      </Button>
    </Card>
  );
}
