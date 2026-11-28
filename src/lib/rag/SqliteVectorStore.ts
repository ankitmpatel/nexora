import { VectorStore } from "@langchain/core/vectorstores";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import { Document, type DocumentInterface } from "@langchain/core/documents";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";

type ChunkMeta = { documentId: string; documentName?: string; [k: string]: unknown };

/**
 * LangChain VectorStore over the kb_chunks table. Similarity is brute-force cosine in JS,
 * which is fine for local knowledge bases (tens of thousands of chunks).
 */
export class SqliteVectorStore extends VectorStore {
  declare FilterType: (doc: DocumentInterface) => boolean;

  constructor(embeddings: EmbeddingsInterface, private kbId: string) {
    super(embeddings, {});
  }

  _vectorstoreType() {
    return "sqlite-brute-force";
  }

  async addDocuments(documents: DocumentInterface[]) {
    const vectors = await this.embeddings.embedDocuments(documents.map((d) => d.pageContent));
    return this.addVectors(vectors, documents);
  }

  async addVectors(vectors: number[][], documents: DocumentInterface[]) {
    const ids: string[] = [];
    db.transaction((tx) => {
      documents.forEach((doc, i) => {
        const meta = doc.metadata as ChunkMeta;
        const id = nanoid();
        ids.push(id);
        tx.insert(schema.kbChunks)
          .values({
            id,
            kbId: this.kbId,
            documentId: meta.documentId,
            content: doc.pageContent,
            metadata: doc.metadata,
            embedding: Buffer.from(new Float32Array(vectors[i]).buffer),
          })
          .run();
      });
    });
    return ids;
  }

  async similaritySearchVectorWithScore(query: number[], k: number, filter?: this["FilterType"]) {
    const rows = db.select().from(schema.kbChunks).where(eq(schema.kbChunks.kbId, this.kbId)).all();
    const q = Float32Array.from(query);
    const qNorm = norm(q);
    const scored: [DocumentInterface, number][] = [];
    for (const row of rows) {
      const buf = row.embedding;
      const v = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
      if (v.length !== q.length) continue; // embedding model changed; skip stale chunks
      const doc = new Document({ pageContent: row.content, metadata: { ...(row.metadata ?? {}), chunkId: row.id } });
      if (filter && !filter(doc)) continue;
      scored.push([doc, dot(q, v) / (qNorm * norm(v) || 1)]);
    }
    scored.sort((a, b) => b[1] - a[1]);
    return scored.slice(0, k);
  }
}

function dot(a: Float32Array, b: Float32Array) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
function norm(a: Float32Array) {
  return Math.sqrt(dot(a, a));
}
