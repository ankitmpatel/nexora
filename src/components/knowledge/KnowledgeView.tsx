"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, Eye, FileText, Plus, Search, Trash2, Upload } from "lucide-react";
import { Badge, Button, Card, EmptyState, Input, Label, Modal, Select, Textarea, api, cn } from "@/components/ui";
import { EMBEDDING_PROVIDERS, EMBEDDING_SUGGESTIONS, type EmbeddingProviderId } from "@/lib/llm/models";
import { TimeAgo } from "@/components/Time";
import { describeChunking, type ChunkingConfig } from "@/lib/rag/chunkingConfig";
import { ChunkingFields } from "./ChunkingFields";
import { ChunkCard, DocumentPanel } from "./DocumentPanel";
import { MetadataChips, MetadataEditor, fromRows, parseFilter, type MetaRow } from "./MetadataEditor";

interface KbRow {
  id: string;
  name: string;
  description: string;
  embeddingProvider: string;
  embeddingModel: string;
  chunking: ChunkingConfig;
  documentCount: number;
  chunkCount: number;
}
interface Doc {
  id: string;
  name: string;
  chunkCount: number;
  version: number;
  chunking: ChunkingConfig;
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}
interface IngestResult {
  id: string;
  name: string;
  version: number;
  chunkCount: number;
  created: boolean;
  unchanged: boolean;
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

interface Hit {
  content: string;
  score: number;
  document: string;
  version: number;
  chunkIndex: number;
  section?: string;
  matched?: string;
  metadata: Record<string, unknown>;
}
interface PreviewChunk {
  chunkIndex: number;
  content: string;
  embedText: string | null;
  context: string | null;
  headings?: string[];
}

/** Chunk metadata that isn't the document's own, hidden from search result chips. */
const CHUNK_META = ["version", "strategy", "chunkIndex", "start", "end", "headings", "parentIndex"];

function KbDetail({ kbId, onChange, onDeleted }: { kbId: string; onChange: () => void; onDeleted: () => void }) {
  const [data, setData] = useState<{ kb: KbRow & { createdAt: number }; documents: Doc[] } | null>(null);
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [chunking, setChunking] = useState<ChunkingConfig | null>(null);
  const [meta, setMeta] = useState<MetaRow[]>([]);
  const [preview, setPreview] = useState<PreviewChunk[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [editingEmb, setEditingEmb] = useState(false);
  const [notice, setNotice] = useState("");
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () =>
    api<{ kb: KbRow & { createdAt: number }; documents: Doc[] }>(`/api/knowledge/${kbId}`).then((d) => {
      setData(d);
      setChunking((c) => c ?? d.kb.chunking);
    });
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kbId]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reportIngest = (r: IngestResult) =>
    r.unchanged ? `${r.name} is unchanged (still v${r.version}).` : r.created ? `Added ${r.name}: ${r.chunkCount} chunks.` : `Saved ${r.name} as v${r.version}: ${r.chunkCount} chunks.`;

  const addText = () =>
    run(async () => {
      const r = await api<IngestResult>(`/api/knowledge/${kbId}/documents`, { method: "POST", json: { name, content, chunking, metadata: fromRows(meta) } });
      setNotice(reportIngest(r));
      setName("");
      setContent("");
      setPreview(null);
      await load();
      onChange();
    });

  const upload = (files: FileList | null) =>
    run(async () => {
      const done: string[] = [];
      for (const f of Array.from(files ?? [])) {
        const form = new FormData();
        form.append("file", f);
        if (chunking) form.append("chunking", JSON.stringify(chunking));
        form.append("metadata", JSON.stringify(fromRows(meta)));
        done.push(reportIngest(await api<IngestResult>(`/api/knowledge/${kbId}/documents`, { method: "POST", body: form })));
      }
      if (fileRef.current) fileRef.current.value = "";
      setNotice(done.join(" "));
      await load();
      onChange();
    });

  const showPreview = () =>
    run(async () => {
      setPreview(await api<PreviewChunk[]>(`/api/knowledge/${kbId}/chunk-preview`, { method: "POST", json: { content, chunking, name: name || undefined } }));
    });

  const saveDefault = () =>
    run(async () => {
      await api(`/api/knowledge/${kbId}`, { method: "PATCH", json: { chunking } });
      setNotice("New documents in this knowledge base now default to this chunking.");
      await load();
    });

  const search = () =>
    run(async () => {
      setHits(await api<Hit[]>(`/api/knowledge/${kbId}/search`, { method: "POST", json: { query, k: 4, filter: parseFilter(filter) } }));
    });

  const removeDoc = async (docId: string) => {
    await api(`/api/knowledge/${kbId}/documents/${docId}`, { method: "DELETE" });
    if (openDoc === docId) setOpenDoc(null);
    await load();
    onChange();
  };

  const removeKb = async () => {
    await api(`/api/knowledge/${kbId}`, { method: "DELETE" });
    onDeleted();
  };

  if (!data || !chunking) return <p className="text-sm text-muted">Loading…</p>;
  const isDefault = JSON.stringify(chunking) === JSON.stringify(data.kb.chunking);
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
            <Badge>Default chunking: {describeChunking(data.kb.chunking)}</Badge>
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
        <p className="text-xs text-muted">A document with the same name as an existing one is saved as its next version. Uploads use the chunking and metadata below.</p>
        <Input placeholder="Document name" value={name} onChange={(e) => setName(e.target.value)} />
        <Textarea rows={6} placeholder="Paste text…" value={content} onChange={(e) => (setContent(e.target.value), setPreview(null))} />
        <div className="rounded-lg border border-border p-3">
          <ChunkingFields value={chunking} onChange={(c) => (setChunking(c), setPreview(null))} />
          {!isDefault && (
            <button className="mt-2 text-xs text-accent-ink hover:underline" onClick={saveDefault} disabled={busy}>
              Make this the knowledge base default
            </button>
          )}
        </div>
        <div>
          <Label>Metadata</Label>
          <MetadataEditor rows={meta} onChange={setMeta} />
        </div>
        <div className="flex gap-2">
          <Button disabled={busy || !content.trim()} onClick={showPreview}>
            <Eye size={13} /> Preview chunks
          </Button>
          <Button variant="primary" disabled={busy || !name.trim() || !content.trim()} onClick={addText}>
            {busy ? "Working…" : "Add & embed"}
          </Button>
        </div>
        {preview && (
          <div className="space-y-2">
            <div className="text-xs text-muted">
              {preview.length} chunks{preview.length ? `, ${Math.round(preview.reduce((n, c) => n + c.content.length, 0) / preview.length)} chars on average` : ""}. Nothing saved yet.
            </div>
            <div className="max-h-96 space-y-2 overflow-auto">
              {preview.map((c) => (
                <ChunkCard key={c.chunkIndex} index={c.chunkIndex} content={c.content} embedText={c.embedText} context={c.context} meta={c.headings?.join(" › ")} />
              ))}
            </div>
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-4">
        <div className="text-sm font-semibold">Test search</div>
        <div className="flex gap-2">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ask something…" onKeyDown={(e) => e.key === "Enter" && query && search()} />
          <Button onClick={search} disabled={!query || busy}>
            <Search size={13} /> Search
          </Button>
        </div>
        <Input className="font-mono text-xs" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Metadata filter (optional): plan=pro, lang=en, lang=de" />
        {hits && (hits.length === 0 ? <p className="text-sm text-muted">No results.</p> : null)}
        {hits?.map((h, i) => (
          <div key={i} className="space-y-1 rounded-md bg-surface-2 p-2.5 text-sm">
            <div className="flex flex-wrap gap-2 text-xs text-muted">
              <span className="font-medium text-fg">{h.document}</span>
              {h.section && <span>› {h.section}</span>}
              <span>v{h.version}</span>
              <span>#{h.chunkIndex}</span>
              <span>{String(h.metadata.strategy ?? "")}</span>
              <span>score {h.score}</span>
            </div>
            {h.matched && <div className="rounded bg-accent-soft/60 px-1.5 py-1 text-xs">Matched: {h.matched}</div>}
            <div className="line-clamp-4 whitespace-pre-wrap">{h.content}</div>
            <MetadataChips metadata={h.metadata} skip={CHUNK_META} />
          </div>
        ))}
      </Card>

      <Card>
        <div className="border-b border-border px-4 py-2.5 text-sm font-semibold">Documents ({data.documents.length})</div>
        {data.documents.length === 0 && <p className="p-4 text-sm text-muted">No documents yet.</p>}
        {data.documents.map((d) => (
          <div key={d.id} className="border-b border-border last:border-0">
            <div className="flex items-center gap-3 px-4 py-2 text-sm">
              <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpenDoc(openDoc === d.id ? null : d.id)}>
                {openDoc === d.id ? <ChevronDown size={14} className="text-muted" /> : <ChevronRight size={14} className="text-muted" />}
                <FileText size={14} className="text-muted" />
                <span className="truncate">{d.name}</span>
                <Badge tone="accent">v{d.version}</Badge>
              </button>
              <span className="hidden text-xs text-muted sm:inline">{describeChunking(d.chunking)}</span>
              <span className="text-xs text-muted">{d.chunkCount} chunks</span>
              <span className="text-xs text-muted">
                <TimeAgo ts={d.updatedAt || d.createdAt} />
              </span>
              <button onClick={() => removeDoc(d.id)} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-danger" aria-label="Delete document">
                <Trash2 size={13} />
              </button>
            </div>
            {openDoc === d.id && (
              <DocumentPanel
                kbId={kbId}
                docId={d.id}
                onChanged={async () => {
                  await load();
                  onChange();
                }}
              />
            )}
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
