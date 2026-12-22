import { and, asc, desc, eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import type { DocumentInterface } from "@langchain/core/documents";
import { db, schema } from "@/db/client";
import { HttpError } from "@/lib/api";
import { getEmbeddings } from "@/lib/llm/embeddings";
import { SqliteVectorStore } from "./SqliteVectorStore";
import { chunkText, embedAll, type ChunkDraft } from "./chunking";
import { readChunking, type ChunkingConfig, type DocumentMetadata, type MetadataFilter } from "./chunkingConfig";

export function getKnowledgeBase(kbId: string) {
  const kb = db.select().from(schema.knowledgeBases).where(eq(schema.knowledgeBases.id, kbId)).get();
  if (!kb) throw new HttpError(404, `Knowledge base not found: ${kbId}`);
  return kb;
}

export function getVectorStore(kbId: string) {
  const kb = getKnowledgeBase(kbId);
  return new SqliteVectorStore(getEmbeddings(kb.embeddingProvider, kb.embeddingModel), kb.id);
}

const kbEmbeddings = (kb: { embeddingProvider: string; embeddingModel: string }) => getEmbeddings(kb.embeddingProvider, kb.embeddingModel);
const toBlob = (v: number[]) => Buffer.from(new Float32Array(v).buffer);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

interface DocState {
  id: string;
  kbId: string;
  name: string;
  version: number;
  content: string;
  chunking: ChunkingConfig;
  metadata: DocumentMetadata;
}

/** What every chunk of a document version carries: the document's metadata plus where the chunk came from. */
function chunkMetadata(doc: DocState, d: Pick<ChunkDraft, "start" | "end" | "headings" | "extra">, chunkIndex: number) {
  return {
    ...doc.metadata,
    ...d.extra,
    documentId: doc.id,
    documentName: doc.name,
    version: doc.version,
    strategy: doc.chunking.strategy,
    chunkIndex,
    ...(d.start !== undefined && { start: d.start, end: d.end }),
    ...(d.headings?.length && { headings: d.headings }),
  };
}

type ChunkRow = typeof schema.kbChunks.$inferInsert;

/** Chunks a document version with its strategy and embeds each chunk's embed text. Writes nothing. */
async function buildChunks(doc: DocState, embeddings: EmbeddingsInterface): Promise<ChunkRow[]> {
  const drafts = await chunkText(doc.content, doc.chunking, { documentName: doc.name, embeddings });
  const vectors = await embedAll(embeddings, drafts.map((d) => d.embedText));
  return drafts.map((d, i) => ({
    id: nanoid(),
    kbId: doc.kbId,
    documentId: doc.id,
    version: doc.version,
    chunkIndex: i,
    content: d.content,
    embedText: d.embedText === d.content ? null : d.embedText,
    context: d.context && d.context !== d.content ? d.context : null,
    metadata: chunkMetadata(doc, d, i),
    embedding: toBlob(vectors[i]),
  }));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function replaceChunks(tx: Tx, documentId: string, rows: ChunkRow[]) {
  tx.delete(schema.kbChunks).where(eq(schema.kbChunks.documentId, documentId)).run();
  for (const row of rows) tx.insert(schema.kbChunks).values(row).run();
}

function recordVersion(tx: Tx, doc: DocState, chunkCount: number, note: string) {
  tx.insert(schema.kbDocumentVersions)
    .values({ id: nanoid(), documentId: doc.id, version: doc.version, name: doc.name, content: doc.content, metadata: doc.metadata, chunking: doc.chunking, chunkCount, note })
    .run();
}

function docState(row: typeof schema.kbDocuments.$inferSelect): DocState {
  return { id: row.id, kbId: row.kbId, name: row.name, version: row.version, content: row.content, chunking: readChunking(row.chunking), metadata: row.metadata ?? {} };
}

function findDocument(kbId: string, docId: string) {
  const row = db.select().from(schema.kbDocuments).where(and(eq(schema.kbDocuments.id, docId), eq(schema.kbDocuments.kbId, kbId))).get();
  if (!row) throw new HttpError(404, "Document not found");
  return row;
}

export interface IngestOptions {
  chunking?: ChunkingConfig;
  metadata?: DocumentMetadata;
  note?: string;
}

export interface IngestResult {
  id: string;
  name: string;
  version: number;
  chunkCount: number;
  /** A new document, rather than a new version of one with the same name. */
  created: boolean;
  /** Nothing differed from the current version, so no version was added. */
  unchanged: boolean;
}

/**
 * Adds a document, or a new version of the document with the same name in this knowledge base.
 * A new version keeps the document's chunking and metadata unless others are given. Chunks are
 * embedded before anything is written, so a provider error leaves the knowledge base as it was.
 */
export async function ingestDocument(kbId: string, name: string, content: string, opts: IngestOptions = {}): Promise<IngestResult> {
  const kb = getKnowledgeBase(kbId);
  const existing = db
    .select()
    .from(schema.kbDocuments)
    .where(and(eq(schema.kbDocuments.kbId, kbId), eq(schema.kbDocuments.name, name)))
    .orderBy(desc(schema.kbDocuments.updatedAt))
    .get();
  if (existing) return updateDocument(kbId, existing.id, { content, chunking: opts.chunking, metadata: opts.metadata, note: opts.note });

  const doc: DocState = { id: nanoid(), kbId, name, version: 1, content, chunking: opts.chunking ?? readChunking(kb.chunking), metadata: opts.metadata ?? {} };
  const rows = await buildChunks(doc, kbEmbeddings(kb));
  db.transaction((tx) => {
    tx.insert(schema.kbDocuments).values({ id: doc.id, kbId, name, content, chunkCount: rows.length, version: 1, metadata: doc.metadata, chunking: doc.chunking }).run();
    recordVersion(tx, doc, rows.length, opts.note ?? "");
    replaceChunks(tx, doc.id, rows);
  });
  return { id: doc.id, name, version: 1, chunkCount: rows.length, created: true, unchanged: false };
}

export interface DocumentChanges {
  name?: string;
  content?: string;
  chunking?: ChunkingConfig;
  metadata?: DocumentMetadata;
  note?: string;
}

/**
 * Saves a new version of a document. New content or chunking re-chunks and re-embeds it; a change
 * of name or metadata alone only rewrites the chunks' metadata, unless the name is part of what
 * was embedded (markdown with heading context).
 */
export async function updateDocument(kbId: string, docId: string, changes: DocumentChanges): Promise<IngestResult> {
  const kb = getKnowledgeBase(kbId);
  const cur = docState(findDocument(kbId, docId));
  const next: DocState = {
    ...cur,
    name: changes.name ?? cur.name,
    content: changes.content ?? cur.content,
    chunking: changes.chunking ?? cur.chunking,
    metadata: changes.metadata ?? cur.metadata,
    version: cur.version + 1,
  };
  const rechunk =
    next.content !== cur.content || !sameJson(next.chunking, cur.chunking) || (next.name !== cur.name && next.chunking.strategy === "markdown" && next.chunking.headingContext);
  if (!rechunk && next.name === cur.name && sameJson(next.metadata, cur.metadata)) {
    return { id: cur.id, name: cur.name, version: cur.version, chunkCount: chunkCountOf(cur.id), created: false, unchanged: true };
  }
  if (next.name !== cur.name) {
    const clash = db.select({ id: schema.kbDocuments.id }).from(schema.kbDocuments).where(and(eq(schema.kbDocuments.kbId, kbId), eq(schema.kbDocuments.name, next.name))).get();
    if (clash) throw new HttpError(409, `A document named "${next.name}" already exists in this knowledge base`);
  }

  let rows: ChunkRow[] | null = null;
  if (rechunk) rows = await buildChunks(next, kbEmbeddings(kb));
  const chunkCount = rows?.length ?? chunkCountOf(cur.id);
  db.transaction((tx) => {
    if (rows) replaceChunks(tx, cur.id, rows);
    else {
      const old = tx.select().from(schema.kbChunks).where(eq(schema.kbChunks.documentId, cur.id)).all();
      for (const c of old) {
        const m = (c.metadata ?? {}) as Partial<ChunkDraft>;
        tx.update(schema.kbChunks)
          .set({ version: next.version, metadata: chunkMetadata(next, { start: m.start, end: m.end, headings: m.headings, extra: pickExtra(c.metadata) }, c.chunkIndex) })
          .where(eq(schema.kbChunks.id, c.id))
          .run();
      }
    }
    tx.update(schema.kbDocuments)
      .set({ name: next.name, content: next.content, chunking: next.chunking, metadata: next.metadata, version: next.version, chunkCount, updatedAt: Date.now() })
      .where(eq(schema.kbDocuments.id, cur.id))
      .run();
    recordVersion(tx, next, chunkCount, changes.note ?? "");
  });
  return { id: cur.id, name: next.name, version: next.version, chunkCount, created: false, unchanged: false };
}

/** Strategy-specific fields chunks carry in their metadata (e.g. parentIndex), kept across metadata-only edits. */
function pickExtra(meta: Record<string, unknown> | null): Record<string, number | string> | undefined {
  return typeof meta?.parentIndex === "number" ? { parentIndex: meta.parentIndex } : undefined;
}

const chunkCountOf = (docId: string) => db.select({ n: sql<number>`count(*)` }).from(schema.kbChunks).where(eq(schema.kbChunks.documentId, docId)).get()?.n ?? 0;

/** Makes an earlier version current again, as a new version, so history is never rewritten. */
export async function restoreDocumentVersion(kbId: string, docId: string, version: number) {
  const v = getDocumentVersion(kbId, docId, version);
  return updateDocument(kbId, docId, { content: v.content, chunking: readChunking(v.chunking), metadata: v.metadata ?? {}, note: `Restored from v${version}` });
}

export function listDocumentVersions(kbId: string, docId: string) {
  findDocument(kbId, docId);
  return db
    .select({
      version: schema.kbDocumentVersions.version,
      name: schema.kbDocumentVersions.name,
      metadata: schema.kbDocumentVersions.metadata,
      chunking: schema.kbDocumentVersions.chunking,
      chunkCount: schema.kbDocumentVersions.chunkCount,
      note: schema.kbDocumentVersions.note,
      size: sql<number>`length(${schema.kbDocumentVersions.content})`,
      createdAt: schema.kbDocumentVersions.createdAt,
    })
    .from(schema.kbDocumentVersions)
    .where(eq(schema.kbDocumentVersions.documentId, docId))
    .orderBy(desc(schema.kbDocumentVersions.version))
    .all();
}

export function getDocumentVersion(kbId: string, docId: string, version: number) {
  findDocument(kbId, docId);
  const v = db
    .select()
    .from(schema.kbDocumentVersions)
    .where(and(eq(schema.kbDocumentVersions.documentId, docId), eq(schema.kbDocumentVersions.version, version)))
    .get();
  if (!v) throw new HttpError(404, `Version ${version} not found`);
  return v;
}

/** A document with its current chunks, as stored: what was embedded and what retrieval returns. */
export function getDocument(kbId: string, docId: string) {
  const doc = findDocument(kbId, docId);
  const chunks = db
    .select({
      id: schema.kbChunks.id,
      chunkIndex: schema.kbChunks.chunkIndex,
      version: schema.kbChunks.version,
      content: schema.kbChunks.content,
      embedText: schema.kbChunks.embedText,
      context: schema.kbChunks.context,
      metadata: schema.kbChunks.metadata,
    })
    .from(schema.kbChunks)
    .where(eq(schema.kbChunks.documentId, docId))
    .orderBy(asc(schema.kbChunks.chunkIndex))
    .all();
  return { document: { ...doc, chunking: readChunking(doc.chunking), metadata: doc.metadata ?? {} }, chunks };
}

/** Chunks a text the way ingesting it would, without embedding the chunks or saving anything. */
export async function previewChunks(kbId: string, content: string, chunking: ChunkingConfig, name = "Untitled") {
  const kb = getKnowledgeBase(kbId);
  const embeddings = chunking.strategy === "semantic" ? kbEmbeddings(kb) : undefined;
  const drafts = await chunkText(content, chunking, { documentName: name, embeddings });
  return drafts.map((d, i) => ({ chunkIndex: i, content: d.content, embedText: d.embedText === d.content ? null : d.embedText, context: d.context ?? null, start: d.start, end: d.end, headings: d.headings }));
}

/**
 * Switches a knowledge base to another embedding provider/model. Chunks are re-embedded from what
 * their strategy embedded (heading path included), and documents chunked semantically are
 * re-chunked, since their breakpoints came from the old model. Everything is computed first, so a
 * failing provider leaves the knowledge base unchanged.
 */
export async function setKnowledgeBaseEmbedding(kbId: string, provider: string, model: string) {
  getKnowledgeBase(kbId);
  const embeddings = getEmbeddings(provider, model);
  const docs = db.select().from(schema.kbDocuments).where(eq(schema.kbDocuments.kbId, kbId)).all().map(docState);
  const semantic = docs.filter((d) => d.chunking.strategy === "semantic");
  const semanticIds = new Set(semantic.map((d) => d.id));

  const rechunked = new Map<string, ChunkRow[]>();
  for (const d of semantic) rechunked.set(d.id, await buildChunks(d, embeddings));

  const kept = db
    .select({ id: schema.kbChunks.id, documentId: schema.kbChunks.documentId, content: schema.kbChunks.content, embedText: schema.kbChunks.embedText })
    .from(schema.kbChunks)
    .where(eq(schema.kbChunks.kbId, kbId))
    .all()
    .filter((c) => !semanticIds.has(c.documentId));
  const vectors = await embedAll(embeddings, kept.map((c) => c.embedText ?? c.content));

  db.transaction((tx) => {
    kept.forEach((c, i) => tx.update(schema.kbChunks).set({ embedding: toBlob(vectors[i]) }).where(eq(schema.kbChunks.id, c.id)).run());
    for (const d of semantic) {
      const rows = rechunked.get(d.id)!;
      replaceChunks(tx, d.id, rows);
      tx.update(schema.kbDocuments).set({ chunkCount: rows.length }).where(eq(schema.kbDocuments.id, d.id)).run();
      tx.update(schema.kbDocumentVersions)
        .set({ chunkCount: rows.length })
        .where(and(eq(schema.kbDocumentVersions.documentId, d.id), eq(schema.kbDocumentVersions.version, d.version)))
        .run();
    }
    tx.update(schema.knowledgeBases).set({ embeddingProvider: provider, embeddingModel: model }).where(eq(schema.knowledgeBases.id, kbId)).run();
  });
  return { reembedded: kept.length + [...rechunked.values()].reduce((n, r) => n + r.length, 0) };
}

export interface RetrievedChunk {
  /** What to give the model: the chunk, or its parent / sentence window. */
  content: string;
  score: number;
  document: string;
  documentId: string;
  version: number;
  chunkIndex: number;
  /** The heading path, for markdown chunks. */
  section?: string;
  /** The text that matched, when `content` is a larger context around it. */
  matched?: string;
  /** The document's metadata and the chunk's own (strategy, offsets, …). */
  metadata: Record<string, unknown>;
}

const SYSTEM_KEYS = new Set(["documentId", "documentName", "chunkId", "matched"]);

function matches(meta: Record<string, unknown>, filter: MetadataFilter) {
  return Object.entries(filter).every(([key, want]) => {
    const have = meta[key];
    const wants = Array.isArray(want) ? want : [want];
    const haves = Array.isArray(have) ? have : [have];
    // Loose on type: a model or a URL may send 2026 as "2026" or true as "true".
    return wants.some((w) => haves.some((h) => h === w || (h !== null && h !== undefined && typeof h !== "object" && String(h) === String(w))));
  });
}

export interface MetadataFacet {
  key: string;
  /** A sample of the values documents use, list items included. */
  values: (string | number | boolean)[];
  /** Whether there are more values than `values` lists. */
  more: boolean;
}

/**
 * The metadata keys a knowledge base's documents use, with some of their values, so a model can be
 * told what it may filter on. Document names come first, as `documentName`.
 */
export function metadataFacets(kbId: string, maxValues = 12, maxKeys = 30): MetadataFacet[] {
  const docs = db.select({ name: schema.kbDocuments.name, metadata: schema.kbDocuments.metadata }).from(schema.kbDocuments).where(eq(schema.kbDocuments.kbId, kbId)).all();
  const seen = new Map<string, Set<string | number | boolean>>();
  const add = (key: string, v: unknown) => {
    if (!seen.has(key)) seen.set(key, new Set());
    for (const item of Array.isArray(v) ? v : [v]) {
      // Long text (descriptions, URLs) is filterable but useless to list.
      if ((typeof item === "string" && item.length <= 60) || typeof item === "number" || typeof item === "boolean") seen.get(key)!.add(item);
    }
  };
  for (const d of docs) add("documentName", d.name);
  for (const d of docs) for (const [k, v] of Object.entries(d.metadata ?? {}).sort(([a], [b]) => a.localeCompare(b))) add(k, v);
  return [...seen.entries()].slice(0, maxKeys).map(([key, values]) => ({ key, values: [...values].slice(0, maxValues), more: values.size > maxValues }));
}

/**
 * Searches the current version of every document. Several chunks can share what they return (children
 * of one parent, overlapping windows); only the best-scoring one is kept.
 */
export async function searchKnowledgeBase(kbId: string, query: string, k = 4, filter?: MetadataFilter): Promise<RetrievedChunk[]> {
  const store = getVectorStore(kbId);
  const active = filter && Object.keys(filter).length ? filter : undefined;
  const results = await store.similaritySearchWithScore(query, k * 5, active ? (doc: DocumentInterface) => matches(doc.metadata, active) : undefined);
  const seen = new Set<string>();
  const out: RetrievedChunk[] = [];
  for (const [doc, score] of results) {
    const m = doc.metadata as Record<string, unknown>;
    const key = `${m.documentId}\u0000${doc.pageContent}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const headings = Array.isArray(m.headings) ? (m.headings as string[]) : [];
    out.push({
      content: doc.pageContent,
      score: Math.round(score * 1000) / 1000,
      document: String(m.documentName ?? ""),
      documentId: String(m.documentId ?? ""),
      version: Number(m.version ?? 1),
      chunkIndex: Number(m.chunkIndex ?? 0),
      ...(headings.length && { section: headings.join(" › ") }),
      ...(typeof m.matched === "string" && { matched: m.matched }),
      metadata: Object.fromEntries(Object.entries(m).filter(([key]) => !SYSTEM_KEYS.has(key))),
    });
    if (out.length >= k) break;
  }
  return out;
}

export function listKnowledgeBases() {
  return db
    .select({
      id: schema.knowledgeBases.id,
      name: schema.knowledgeBases.name,
      description: schema.knowledgeBases.description,
      embeddingProvider: schema.knowledgeBases.embeddingProvider,
      embeddingModel: schema.knowledgeBases.embeddingModel,
      chunking: schema.knowledgeBases.chunking,
      createdAt: schema.knowledgeBases.createdAt,
      documentCount: sql<number>`(select count(*) from kb_documents d where d.kb_id = "knowledge_bases"."id")`,
      chunkCount: sql<number>`(select count(*) from kb_chunks c where c.kb_id = "knowledge_bases"."id")`,
    })
    .from(schema.knowledgeBases)
    .all()
    .map((k) => ({ ...k, chunking: readChunking(k.chunking) }));
}
