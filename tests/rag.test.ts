import { describe, it, expect, vi } from "vitest";
import { nanoid } from "nanoid";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";

// Deterministic bag-of-words embeddings: enough to make retrieval meaningful in tests.
const VOCAB = ["refund", "invoice", "billing", "password", "login", "reset", "shipping", "delivery", "days"];
const embed = (t: string) => VOCAB.map((w) => (t.toLowerCase().match(new RegExp(w, "g"))?.length ?? 0) + 0.01);
vi.mock("@/lib/llm/embeddings", () => ({
  getEmbeddings: () => ({
    embedDocuments: async (docs: string[]) => docs.map(embed),
    embedQuery: async (q: string) => embed(q),
  }),
}));

const { db, schema } = await import("@/db/client");
const { ingestDocument, searchKnowledgeBase } = await import("@/lib/rag/kb");
const { runWorkflow } = await import("@/engine/run");

describe("knowledge base", () => {
  it("ingests, chunks, and retrieves the relevant passage", async () => {
    const kbId = nanoid();
    db.insert(schema.knowledgeBases).values({ id: kbId, name: "Help", embeddingProvider: "openai", embeddingModel: "fake" }).run();
    const filler = "Lorem ipsum dolor sit amet. ".repeat(40);
    await ingestDocument(kbId, "billing.md", `Refunds: a refund for a double-charged invoice is issued within 5 days by billing.\n\n${filler}`);
    const r = await ingestDocument(kbId, "account.md", `To reset your password, use the login page reset link.\n\n${filler}\n\nShipping and delivery take 3-7 days.`);
    expect(r.chunkCount).toBeGreaterThan(1);

    const hits = await searchKnowledgeBase(kbId, "how do I reset my password?", 2);
    expect(hits[0].document).toBe("account.md");
    expect(hits[0].content).toContain("reset your password");

    const agentId = makeAgent();
    const wf = makeWorkflow(agentId, {
      nodes: [node("t", "trigger"), node("kb", "kb_retrieve", { kbId, query: "{{input.text}}", topK: 1 }), node("out", "output", { name: "result", value: "{{prev.text}}" })],
      edges: [edge("t", "kb"), edge("kb", "out")],
    });
    const run = await runWorkflow({ workflowId: wf, input: { text: "I need a refund for my invoice" } });
    expect(run.status).toBe("succeeded");
    expect(run.output).toContain("billing.md");
    expect(run.output).toContain("double-charged");
  });
});
