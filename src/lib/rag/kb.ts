import { eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { Document } from "@langchain/core/documents";
import { db, schema } from "@/db/client";
import { getEmbeddings } from "@/lib/llm/embeddings";
import { SqliteVectorStore } from "./SqliteVectorStore";

export function getKnowledgeBase(kbId: string) {
  const kb = db.select().from(schema.knowledgeBases).where(eq(schema.knowledgeBases.id, kbId)).get();
  if (!kb) throw new Error(`Knowledge base not found: ${kbId}`);
  return kb;
}

export function getVectorStore(kbId: string) {
  const kb = getKnowledgeBase(kbId);
  return new SqliteVectorStore(getEmbeddings(kb.embeddingProvider, kb.embeddingModel), kb.id);
}

export async function ingestDocument(kbId: string, name: string, content: string, opts = { chunkSize: 1000, chunkOverlap: 150 }) {
  const store = getVectorStore(kbId);
  const docId = nanoid();
  const splitter = new RecursiveCharacterTextSplitter(opts);
  const chunks = await splitter.splitDocuments([new Document({ pageContent: content, metadata: { documentId: docId, documentName: name } })]);
  // Embed before writing the document row so a provider error leaves nothing half-ingested.
  const vectors = await store.embeddings.embedDocuments(chunks.map((c) => c.pageContent));
  db.insert(schema.kbDocuments).values({ id: docId, kbId, name, content, chunkCount: chunks.length }).run();
  await store.addVectors(vectors, chunks);
  return { id: docId, chunkCount: chunks.length };
}

export interface RetrievedChunk {
  content: string;
  score: number;
  document: string;
}

export async function searchKnowledgeBase(kbId: string, query: string, k = 4): Promise<RetrievedChunk[]> {
  const store = getVectorStore(kbId);
  const results = await store.similaritySearchWithScore(query, k);
  return results.map(([doc, score]) => ({
    content: doc.pageContent,
    score: Math.round(score * 1000) / 1000,
    document: String(doc.metadata.documentName ?? ""),
  }));
}

export function listKnowledgeBases() {
  return db
    .select({
      id: schema.knowledgeBases.id,
      name: schema.knowledgeBases.name,
      description: schema.knowledgeBases.description,
      embeddingProvider: schema.knowledgeBases.embeddingProvider,
      embeddingModel: schema.knowledgeBases.embeddingModel,
      createdAt: schema.knowledgeBases.createdAt,
      documentCount: sql<number>`(select count(*) from kb_documents d where d.kb_id = ${schema.knowledgeBases.id})`,
      chunkCount: sql<number>`(select count(*) from kb_chunks c where c.kb_id = ${schema.knowledgeBases.id})`,
    })
    .from(schema.knowledgeBases)
    .all();
}
