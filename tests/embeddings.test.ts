import { describe, it, expect } from "vitest";
import { nanoid } from "nanoid";
import { embedText, LocalEmbeddings } from "@/lib/llm/localEmbeddings";

const { db, schema } = await import("@/db/client");
const { ingestDocument, listKnowledgeBases, searchKnowledgeBase, setKnowledgeBaseEmbedding } = await import("@/lib/rag/kb");
const { getEmbeddings } = await import("@/lib/llm/embeddings");
const { setSettings } = await import("@/lib/settings");

const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

describe("built-in local embeddings", () => {
  it("is deterministic, normalized, and tolerant of plurals", async () => {
    const e = new LocalEmbeddings();
    const [a] = await e.embedDocuments(["Refunds are issued within 5 days"]);
    expect(a).toHaveLength(1024);
    expect(cos(a, a)).toBeCloseTo(1, 5);
    expect(await e.embedQuery("Refunds are issued within 5 days")).toEqual(a);
    expect(cos(embedText("refund policy"), embedText("our refunds policies"))).toBeGreaterThan(cos(embedText("refund policy"), embedText("password reset link")));
  });

  it("retrieves through a knowledge base with no API key", async () => {
    const kbId = nanoid();
    db.insert(schema.knowledgeBases).values({ id: kbId, name: "Local", embeddingProvider: "local", embeddingModel: "lexical-v1" }).run();
    await ingestDocument(kbId, "billing.md", "Refunds: a double-charged invoice is refunded within 5 business days.");
    await ingestDocument(kbId, "account.md", "To reset your password, open the login page and click the reset link.");
    await ingestDocument(kbId, "shipping.md", "Shipping and delivery take 3-7 days depending on the region.");
    expect(listKnowledgeBases().find((k) => k.id === kbId)).toMatchObject({ documentCount: 3, chunkCount: 3 });
    expect((await searchKnowledgeBase(kbId, "I was charged twice, can I get a refund?", 1))[0].document).toBe("billing.md");
    expect((await searchKnowledgeBase(kbId, "forgot my password", 1))[0].document).toBe("account.md");
    expect((await searchKnowledgeBase(kbId, "how long does delivery take", 1))[0].document).toBe("shipping.md");
  });

  it("switches an existing knowledge base to local and re-embeds its chunks", async () => {
    const kbId = nanoid();
    db.insert(schema.knowledgeBases).values({ id: kbId, name: "Old", embeddingProvider: "ollama", embeddingModel: "nomic-embed-text" }).run();
    const docId = nanoid();
    db.insert(schema.kbDocuments).values({ id: docId, kbId, name: "a.md", content: "x", chunkCount: 1 }).run();
    db.insert(schema.kbChunks).values({ id: nanoid(), kbId, documentId: docId, content: "Password reset steps", metadata: { documentName: "a.md" }, embedding: Buffer.from(new Float32Array(3).buffer) }).run();

    expect(await setKnowledgeBaseEmbedding(kbId, "local", "lexical-v1")).toEqual({ reembedded: 1 });
    const hits = await searchKnowledgeBase(kbId, "reset password", 1);
    expect(hits[0].document).toBe("a.md");
    expect(hits[0].score).toBeGreaterThan(0.3);
  });

  it("explains provider failures instead of surfacing raw errors", async () => {
    setSettings({ ollama_base_url: "http://127.0.0.1:9" });
    await expect(getEmbeddings("ollama", "nomic-embed-text").embedQuery("hi")).rejects.toThrow(/Can't reach Ollama .*Built-in/);
    setSettings({ ollama_base_url: "" });
  });
});
