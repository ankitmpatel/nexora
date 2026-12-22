"use client";

import { useEffect, useState } from "react";
import { History, RotateCcw } from "lucide-react";
import { Badge, Button, Input, Label, Textarea, api, cn } from "@/components/ui";
import { TimeAgo } from "@/components/Time";
import { describeChunking, readChunking, type ChunkingConfig } from "@/lib/rag/chunkingConfig";
import { ChunkingFields } from "./ChunkingFields";
import { MetadataChips, MetadataEditor, fromRows, toRows, type MetaRow } from "./MetadataEditor";

interface StoredChunk {
  id: string;
  chunkIndex: number;
  version: number;
  content: string;
  embedText: string | null;
  context: string | null;
  metadata: Record<string, unknown> | null;
}
interface DocDetail {
  document: { id: string; name: string; content: string; version: number; chunking: ChunkingConfig; metadata: Record<string, unknown> };
  chunks: StoredChunk[];
}
interface VersionRow {
  version: number;
  name: string;
  metadata: Record<string, unknown> | null;
  chunking: unknown;
  chunkCount: number;
  note: string;
  size: number;
  createdAt: number;
}

export function ChunkCard({ index, content, embedText, context, meta }: { index: number; content: string; embedText?: string | null; context?: string | null; meta?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md bg-surface-2 p-2.5 text-sm">
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
        <span className="font-mono font-medium text-fg">#{index}</span>
        <span>{content.length} chars</span>
        {meta && <span>{meta}</span>}
        {(embedText || context) && (
          <button className="ml-auto text-accent-ink hover:underline" onClick={() => setOpen((v) => !v)}>
            {open ? "Hide" : embedText ? "Show embedded text" : "Show returned context"}
          </button>
        )}
      </div>
      <div className={cn("whitespace-pre-wrap", !open && "line-clamp-4")}>{content}</div>
      {open && embedText && (
        <div className="mt-2 border-t border-border pt-2">
          <div className="mb-0.5 text-xs font-medium text-muted">Embedded as</div>
          <div className="whitespace-pre-wrap text-xs">{embedText}</div>
        </div>
      )}
      {open && context && (
        <div className="mt-2 border-t border-border pt-2">
          <div className="mb-0.5 text-xs font-medium text-muted">Retrieval returns</div>
          <div className="max-h-60 overflow-auto whitespace-pre-wrap text-xs">{context}</div>
        </div>
      )}
    </div>
  );
}

export function DocumentPanel({ kbId, docId, onChanged }: { kbId: string; docId: string; onChanged: () => void }) {
  const [tab, setTab] = useState<"chunks" | "versions" | "edit">("chunks");
  const [detail, setDetail] = useState<DocDetail | null>(null);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [viewing, setViewing] = useState<{ version: number; content: string } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/api/knowledge/${kbId}/documents/${docId}`;

  const load = () =>
    Promise.all([api<DocDetail>(base), api<VersionRow[]>(`${base}/versions`)]).then(([d, v]) => {
      setDetail(d);
      setVersions(v);
    });
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
      setViewing(null);
      await load();
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!detail) return <p className="px-4 py-3 text-sm text-muted">Loading…</p>;
  const doc = detail.document;
  return (
    <div className="space-y-3 border-t border-border bg-bg/40 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {(["chunks", "versions", "edit"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn("rounded-md px-2.5 py-1 text-xs font-medium", tab === t ? "bg-accent-soft text-accent-ink" : "text-muted hover:bg-surface-2")}
          >
            {t === "chunks" ? `Chunks (${detail.chunks.length})` : t === "versions" ? `Versions (${versions.length})` : "New version"}
          </button>
        ))}
        <span className="ml-auto text-xs text-muted">{describeChunking(doc.chunking)}</span>
      </div>
      <MetadataChips metadata={doc.metadata} />
      {err && <div className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>}

      {tab === "chunks" && (
        <div className="max-h-[32rem] space-y-2 overflow-auto">
          {detail.chunks.map((c) => {
            const m = c.metadata ?? {};
            const headings = Array.isArray(m.headings) ? (m.headings as string[]).join(" › ") : "";
            const at = typeof m.start === "number" ? `chars ${m.start}–${m.end}` : "";
            return <ChunkCard key={c.id} index={c.chunkIndex} content={c.content} embedText={c.embedText} context={c.context} meta={[headings, at].filter(Boolean).join(" · ")} />;
          })}
          {detail.chunks.length === 0 && <p className="text-sm text-muted">No chunks.</p>}
        </div>
      )}

      {tab === "versions" && (
        <div className="space-y-1.5">
          {versions.map((v) => (
            <div key={v.version} className="rounded-md border border-border bg-surface px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={v.version === doc.version ? "accent" : "neutral"}>v{v.version}</Badge>
                {v.version === doc.version && <span className="text-xs text-accent-ink">current</span>}
                <span className="text-xs text-muted">{describeChunking(readChunking(v.chunking))}</span>
                <span className="text-xs text-muted">
                  {v.chunkCount} chunks · {v.size.toLocaleString("en-US")} chars
                </span>
                <span className="text-xs text-muted">
                  <TimeAgo ts={v.createdAt} />
                </span>
                <div className="ml-auto flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => setViewing(viewing?.version === v.version ? null : { version: v.version, content: (await api<{ content: string }>(`${base}/versions/${v.version}`)).content })}
                  >
                    <History size={12} /> {viewing?.version === v.version ? "Hide" : "View"}
                  </Button>
                  {v.version !== doc.version && (
                    <Button size="sm" disabled={busy} onClick={() => act(() => api(`${base}/versions/${v.version}`, { method: "POST" }))}>
                      <RotateCcw size={12} /> Restore
                    </Button>
                  )}
                </div>
              </div>
              {v.note && <div className="mt-1 text-xs text-muted">{v.note}</div>}
              {v.name !== doc.name && <div className="mt-1 text-xs text-muted">Named “{v.name}”</div>}
              {v.metadata && Object.keys(v.metadata).length > 0 && (
                <div className="mt-1">
                  <MetadataChips metadata={v.metadata} />
                </div>
              )}
              {viewing?.version === v.version && <pre className="mt-2 max-h-72 overflow-auto rounded bg-surface-2 p-2 text-xs whitespace-pre-wrap">{viewing.content}</pre>}
            </div>
          ))}
        </div>
      )}

      {tab === "edit" && <EditForm key={doc.version} doc={doc} busy={busy} onSave={(body) => act(() => api(base, { method: "PATCH", json: body }))} />}
    </div>
  );
}

function EditForm({ doc, busy, onSave }: { doc: DocDetail["document"]; busy: boolean; onSave: (body: Record<string, unknown>) => void }) {
  const [name, setName] = useState(doc.name);
  const [content, setContent] = useState(doc.content);
  const [chunking, setChunking] = useState<ChunkingConfig>(doc.chunking);
  const [meta, setMeta] = useState<MetaRow[]>(() => toRows(doc.metadata));
  const [note, setNote] = useState("");
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">Saving adds version {doc.version + 1}. New content or chunking re-chunks and re-embeds the document; a new name or metadata alone only updates the chunks&apos; metadata.</p>
      <div>
        <Label>Name</Label>
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <Label>Content</Label>
        <Textarea rows={8} value={content} onChange={(e) => setContent(e.target.value)} className="font-mono text-xs" />
      </div>
      <ChunkingFields value={chunking} onChange={setChunking} />
      <div>
        <Label>Metadata</Label>
        <MetadataEditor rows={meta} onChange={setMeta} />
      </div>
      <div>
        <Label>Version note</Label>
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed (optional)" />
      </div>
      <Button variant="primary" size="sm" disabled={busy || !name.trim() || !content.trim()} onClick={() => onSave({ name, content, chunking, metadata: fromRows(meta), note: note || undefined })}>
        {busy ? "Saving…" : `Save as v${doc.version + 1}`}
      </Button>
    </div>
  );
}
