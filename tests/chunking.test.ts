import { describe, it, expect } from "vitest";
import { nanoid } from "nanoid";
import { eq } from "drizzle-orm";
import { LocalEmbeddings } from "@/lib/llm/localEmbeddings";
import { chunkText, markdownSections, sentences } from "@/lib/rag/chunking";
import { ChunkingSchema, defaultChunking, MetadataSchema, readChunking, LEGACY_CHUNKING } from "@/lib/rag/chunkingConfig";

const { db, schema } = await import("@/db/client");
const kb = await import("@/lib/rag/kb");
const { buildTools } = await import("@/engine/tools");
const { retrieveFilter } = await import("@/engine/nodes/core");
const { runWorkflow } = await import("@/engine/run");
const { makeAgent, makeWorkflow, node, edge } = await import("./helpers");

const embeddings = new LocalEmbeddings();
const opts = { documentName: "doc.md", embeddings };

const MARKDOWN = `# Billing

Intro to billing.

## Refunds

A refund for a double-charged invoice is issued within 5 days.

\`\`\`
# not a heading
\`\`\`

## Invoices

Invoices are emailed monthly.

# Account

### Password

Use the reset link on the login page.`;

const PROSE =
  "Refunds are issued within five days. The billing team checks every invoice. Double charges are reversed automatically. " +
  "Passwords can be reset from the login page. The reset link expires after an hour. Two-factor codes are sent by text. " +
  "Shipping takes three to seven days. Delivery is tracked by the courier. International parcels may take longer.";

function makeKb(chunking?: unknown) {
  const id = nanoid();
  db.insert(schema.knowledgeBases)
    .values({ id, name: "KB", embeddingProvider: "local", embeddingModel: "lexical-v1", chunking: chunking as never })
    .run();
  return id;
}

describe("chunking strategies", () => {
  it("splits sentences with offsets, keeping paragraphs apart", () => {
    const text = "# Title\n\nFirst one. Second one is\nhard-wrapped here?\n\nThird.";
    const s = sentences(text);
    expect(s.map((x) => x.text)).toEqual(["# Title", "First one.", "Second one is\nhard-wrapped here?", "Third."]);
    for (const x of s) expect(text.slice(x.start, x.end)).toBe(x.text);
  });

  it("recursive keeps each chunk locatable in the document", async () => {
    const text = PROSE.repeat(4);
    const chunks = await chunkText(text, { strategy: "recursive", chunkSize: 200, chunkOverlap: 40 }, opts);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.content.length).toBeLessThanOrEqual(200);
      expect(text.slice(c.start, c.end)).toBe(c.content);
      expect(c.embedText).toBe(c.content);
    }
  });

  it("sentence chunks never cut a sentence and overlap by whole sentences", async () => {
    const chunks = await chunkText(PROSE, { strategy: "sentence", chunkSize: 150, overlapSentences: 1 }, opts);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.content).toMatch(/[.?!]$/);
    const lastOfFirst = chunks[0].content.split(/(?<=\.) /).pop()!;
    expect(chunks[1].content.startsWith(lastOfFirst)).toBe(true);
  });

  it("markdown chunks by section, ignores headings in code, and embeds the heading path", async () => {
    expect(markdownSections(MARKDOWN).map((s) => s.headings.join("/"))).toEqual(["Billing", "Billing/Refunds", "Billing/Invoices", "Account/Password"]);
    const chunks = await chunkText(MARKDOWN, defaultChunking("markdown"), opts);
    const refunds = chunks.find((c) => c.content.includes("double-charged"))!;
    expect(refunds.content).toContain("# not a heading");
    expect(refunds.headings).toEqual(["Billing", "Refunds"]);
    expect(refunds.embedText.startsWith("doc.md › Billing › Refunds\n\n")).toBe(true);

    const plain = await chunkText(MARKDOWN, { strategy: "markdown", chunkSize: 1500, chunkOverlap: 0, headingContext: false }, opts);
    expect(plain.every((c) => c.embedText === c.content)).toBe(true);
  });

  it("semantic chunking breaks where the topic changes", async () => {
    const chunks = await chunkText(PROSE, { strategy: "semantic", breakpointPercentile: 75, bufferSize: 0, maxChunkSize: 2000 }, opts);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.length).toBeLessThan(9);
    expect(chunks.map((c) => c.content).join(" ")).toBe(PROSE.trim());
    await expect(chunkText(PROSE, defaultChunking("semantic"), { documentName: "x" })).rejects.toThrow(/embedding model/);
  });

  it("parent-child embeds children and returns their parent", async () => {
    const text = PROSE.repeat(3);
    const chunks = await chunkText(text, { strategy: "parent_child", parentSize: 600, childSize: 150, childOverlap: 0 }, opts);
    const parents = new Set(chunks.map((c) => c.context));
    expect(parents.size).toBeGreaterThan(1);
    expect(parents.size).toBeLessThan(chunks.length);
    for (const c of chunks) {
      expect(c.content.length).toBeLessThanOrEqual(150);
      expect(c.context).toContain(c.content);
      expect(c.context!.length).toBeLessThanOrEqual(600);
    }
  });

  it("sentence window embeds one sentence and returns its neighbours", async () => {
    const chunks = await chunkText(PROSE, { strategy: "sentence_window", windowSize: 1 }, opts);
    expect(chunks).toHaveLength(9);
    expect(chunks[4].content).toBe("The reset link expires after an hour.");
    expect(chunks[4].context).toBe("Passwords can be reset from the login page. The reset link expires after an hour. Two-factor codes are sent by text.");
    expect(chunks[0].context).toBe("Refunds are issued within five days. The billing team checks every invoice.");
  });

  it("validates configs and metadata", () => {
    expect(ChunkingSchema.safeParse({ strategy: "recursive", chunkSize: 200, chunkOverlap: 300 }).success).toBe(false);
    expect(ChunkingSchema.safeParse({ strategy: "parent_child", parentSize: 500, childSize: 800 }).success).toBe(false);
    expect(readChunking(null)).toEqual(LEGACY_CHUNKING);
    expect(MetadataSchema.safeParse({ author: "Sam", tags: ["a"], year: 2026 }).success).toBe(true);
    expect(MetadataSchema.safeParse({ version: 3 }).success).toBe(false);
    expect(MetadataSchema.safeParse({ "bad key": 1 }).success).toBe(false);
  });
});

describe("knowledge base documents", () => {
  it("uses the knowledge base's default chunking and stores what each chunk embeds and returns", async () => {
    const kbId = makeKb({ strategy: "sentence_window", windowSize: 1 });
    const r = await kb.ingestDocument(kbId, "prose.txt", PROSE, { metadata: { team: "support" } });
    expect(r).toMatchObject({ created: true, version: 1, chunkCount: 9 });
    const { document, chunks } = kb.getDocument(kbId, r.id);
    expect(document.chunking.strategy).toBe("sentence_window");
    expect(chunks[4]).toMatchObject({ chunkIndex: 4, version: 1, content: "The reset link expires after an hour." });
    expect(chunks[4].context).toContain("Two-factor codes");
    expect(chunks[4].metadata).toMatchObject({ team: "support", documentName: "prose.txt", version: 1, strategy: "sentence_window", chunkIndex: 4 });

    const [hit] = await kb.searchKnowledgeBase(kbId, "when does the reset link expire", 1);
    expect(hit.matched).toBe("The reset link expires after an hour.");
    expect(hit.content).toContain("Passwords can be reset");
    expect(hit.metadata).toMatchObject({ team: "support", strategy: "sentence_window" });
  });

  it("returns each parent once when several of its children match", async () => {
    const kbId = makeKb();
    await kb.ingestDocument(kbId, "p.txt", PROSE, { chunking: { strategy: "parent_child", parentSize: 2000, childSize: 120, childOverlap: 0 } });
    const hits = await kb.searchKnowledgeBase(kbId, "refunds invoice password reset shipping", 4);
    expect(hits).toHaveLength(1);
    expect(hits[0].content).toBe(PROSE);
  });

  it("markdown search results carry their section", async () => {
    const kbId = makeKb(defaultChunking("markdown"));
    await kb.ingestDocument(kbId, "help.md", MARKDOWN);
    const [hit] = await kb.searchKnowledgeBase(kbId, "reset link login", 1);
    expect(hit.section).toBe("Account › Password");
    const row = db.select().from(schema.kbChunks).where(eq(schema.kbChunks.kbId, kbId)).all().find((c) => c.content.includes("reset link"))!;
    expect(row.embedText).toBe(`help.md › Account › Password\n\n${row.content}`);
  });

  it("versions documents: same name adds a version, identical content doesn't, old versions restore", async () => {
    const kbId = makeKb();
    const v1 = await kb.ingestDocument(kbId, "policy.md", "Refunds take 5 days.", { metadata: { owner: "billing" } });
    expect(await kb.ingestDocument(kbId, "policy.md", "Refunds take 5 days.")).toMatchObject({ id: v1.id, version: 1, unchanged: true });

    const v2 = await kb.ingestDocument(kbId, "policy.md", "Refunds take 10 days.", { note: "Slower refunds" });
    expect(v2).toMatchObject({ id: v1.id, version: 2, created: false });
    expect(kb.listKnowledgeBases().find((k) => k.id === kbId)).toMatchObject({ documentCount: 1 });
    // Only the current version is searchable; metadata carries over to the new version.
    const [hit] = await kb.searchKnowledgeBase(kbId, "refunds days", 5);
    expect(hit).toMatchObject({ content: "Refunds take 10 days.", version: 2 });
    expect(hit.metadata.owner).toBe("billing");

    const v3 = await kb.updateDocument(kbId, v1.id, { chunking: { strategy: "sentence", chunkSize: 500, overlapSentences: 0 } });
    expect(v3.version).toBe(3);
    expect(kb.getDocument(kbId, v1.id).chunks[0].metadata).toMatchObject({ strategy: "sentence", version: 3 });

    const restored = await kb.restoreDocumentVersion(kbId, v1.id, 1);
    expect(restored.version).toBe(4);
    const { document, chunks } = kb.getDocument(kbId, v1.id);
    expect(document).toMatchObject({ content: "Refunds take 5 days.", version: 4, chunking: LEGACY_CHUNKING });
    expect(chunks.every((c) => c.version === 4)).toBe(true);

    const versions = kb.listDocumentVersions(kbId, v1.id);
    expect(versions.map((v) => [v.version, v.note])).toEqual([
      [4, "Restored from v1"],
      [3, ""],
      [2, "Slower refunds"],
      [1, ""],
    ]);
    expect(kb.getDocumentVersion(kbId, v1.id, 2).content).toBe("Refunds take 10 days.");
  });

  it("a metadata-only change adds a version without re-embedding", async () => {
    const kbId = makeKb();
    const { id } = await kb.ingestDocument(kbId, "a.txt", "Shipping takes three days.", { metadata: { region: "eu" } });
    const before = db.select().from(schema.kbChunks).where(eq(schema.kbChunks.documentId, id)).all();
    const r = await kb.updateDocument(kbId, id, { metadata: { region: "us", tags: ["shipping"] } });
    const after = db.select().from(schema.kbChunks).where(eq(schema.kbChunks.documentId, id)).all();
    expect(r.version).toBe(2);
    expect(after.map((c) => c.id)).toEqual(before.map((c) => c.id));
    expect(after[0].metadata).toMatchObject({ region: "us", tags: ["shipping"], version: 2 });
    expect(after[0].version).toBe(2);
  });

  it("filters search by metadata", async () => {
    const kbId = makeKb();
    await kb.ingestDocument(kbId, "pro.md", "Refunds for Pro plans take 2 days.", { metadata: { plan: "pro", tags: ["billing", "refunds"] } });
    await kb.ingestDocument(kbId, "free.md", "Refunds for Free plans take 10 days.", { metadata: { plan: "free", tags: ["billing"] } });
    const q = "how long do refunds take";
    expect((await kb.searchKnowledgeBase(kbId, q, 4, { plan: "free" })).map((h) => h.document)).toEqual(["free.md"]);
    expect((await kb.searchKnowledgeBase(kbId, q, 4, { tags: "refunds" })).map((h) => h.document)).toEqual(["pro.md"]);
    expect(await kb.searchKnowledgeBase(kbId, q, 4, { plan: ["pro", "free"] })).toHaveLength(2);
    expect((await kb.searchKnowledgeBase(kbId, q, 4, { documentName: "pro.md" })).map((h) => h.document)).toEqual(["pro.md"]);
    expect(await kb.searchKnowledgeBase(kbId, q, 4, { plan: "enterprise" })).toEqual([]);
  });

  it("re-embeds from each chunk's embed text and re-chunks semantic documents when the model changes", async () => {
    const kbId = makeKb();
    const md = await kb.ingestDocument(kbId, "help.md", MARKDOWN, { chunking: defaultChunking("markdown") });
    const sem = await kb.ingestDocument(kbId, "prose.txt", PROSE, { chunking: { strategy: "semantic", breakpointPercentile: 75, bufferSize: 0, maxChunkSize: 2000 } });
    const semBefore = db.select().from(schema.kbChunks).where(eq(schema.kbChunks.documentId, sem.id)).all();
    // Pretend both were embedded by another model.
    db.update(schema.kbChunks).set({ embedding: Buffer.from(new Float32Array(3).buffer) }).where(eq(schema.kbChunks.kbId, kbId)).run();

    const { reembedded } = await kb.setKnowledgeBaseEmbedding(kbId, "local", "lexical-v1");
    expect(reembedded).toBe(md.chunkCount + sem.chunkCount);
    const semAfter = db.select().from(schema.kbChunks).where(eq(schema.kbChunks.documentId, sem.id)).all();
    expect(semAfter.map((c) => c.id)).not.toEqual(semBefore.map((c) => c.id));

    const mdRow = db.select().from(schema.kbChunks).where(eq(schema.kbChunks.documentId, md.id)).all().find((c) => c.embedText)!;
    const [expected] = await embeddings.embedDocuments([mdRow.embedText!]);
    expect(Array.from(new Float32Array(mdRow.embedding.buffer, mdRow.embedding.byteOffset, mdRow.embedding.byteLength / 4))).toEqual(Array.from(Float32Array.from(expected)));
  });

  it("previews chunks without saving", async () => {
    const kbId = makeKb();
    const preview = await kb.previewChunks(kbId, MARKDOWN, defaultChunking("markdown"), "help.md");
    expect(preview.length).toBe(4);
    expect(preview[1].embedText).toMatch(/^help\.md › Billing › Refunds/);
    expect(db.select().from(schema.kbChunks).where(eq(schema.kbChunks.kbId, kbId)).all()).toHaveLength(0);
  });

  it("lets the agent's search tool filter by metadata, naming the keys it can use", async () => {
    const kbId = makeKb();
    await kb.ingestDocument(kbId, "pro.md", "Refunds for Pro plans take 2 days.", { metadata: { plan: "pro", year: 2026, tags: ["billing", "refunds"] } });
    await kb.ingestDocument(kbId, "free.md", "Refunds for Free plans take 10 days.", { metadata: { plan: "free", year: 2025, summary: "x".repeat(100) } });
    const [search] = buildTools({ tools: ["kb_search"], kbId, run: {} as never });

    expect(search.name).toBe("knowledge_base_search");
    expect(search.description).toContain('documentName ("pro.md", "free.md")');
    expect(search.description).toContain('plan ("pro", "free")');
    expect(search.description).toContain('tags ("billing", "refunds")');
    expect(search.description).toMatch(/; summary; |; summary\. /);

    const q = "how long do refunds take";
    expect(await search.invoke({ query: q, filter: { plan: "free" } })).toMatch(/^\[1\] \(free\.md[\s\S]*10 days\.$/);
    // Models often send numbers as strings.
    expect(await search.invoke({ query: q, filter: { year: "2026" } })).toContain("pro.md");
    expect(await search.invoke({ query: q, filter: {} })).toContain("[2]");
    expect(await search.invoke({ query: q, filter: { plan: "enterprise" } })).toBe('No passages match the filter {"plan":"enterprise"}. Try another filter, or none.');
  });

  it("describes the search tool without filters when the knowledge base is empty", () => {
    const [search] = buildTools({ tools: ["kb_search"], kbId: makeKb(), run: {} as never });
    expect(search.description).not.toContain("filter");
    expect(kb.metadataFacets(makeKb())).toEqual([]);
  });

  it("normalises the Retrieve node's filter, dropping conditions that came out empty", () => {
    expect(retrieveFilter(undefined)).toBeUndefined();
    expect(retrieveFilter({})).toBeUndefined();
    expect(retrieveFilter("")).toBeUndefined();
    expect(retrieveFilter('{"plan": "pro"}')).toEqual({ plan: "pro" });
    expect(retrieveFilter({ plan: "", lang: ["en", "", null], year: 2026, tag: [] })).toEqual({ lang: ["en"], year: 2026 });
    expect(retrieveFilter({ plan: undefined })).toBeUndefined();
    expect(() => retrieveFilter("not json")).toThrow(/expression must give an object/);
    expect(() => retrieveFilter(["pro"])).toThrow(/object of key → value/);
    expect(() => retrieveFilter({ plan: { nested: 1 } })).toThrow(/text, numbers/);
  });

  it("the Retrieve node filters by metadata from the run input, and searches everything when it's unset", async () => {
    const kbId = makeKb();
    await kb.ingestDocument(kbId, "pro.md", "Refunds for Pro plans take 2 days.", { metadata: { plan: "pro" } });
    await kb.ingestDocument(kbId, "free.md", "Refunds for Free plans take 10 days.", { metadata: { plan: "free" } });
    const wf = makeWorkflow(makeAgent(), {
      nodes: [
        node("t", "trigger"),
        node("kb", "kb_retrieve", { kbId, query: "{{input.text}}", topK: 4, filter: { plan: "{{input.plan}}" } }),
        node("out", "output", { name: "docs", value: "{{nodes.kb.chunks}}" }),
      ],
      edges: [edge("t", "kb"), edge("kb", "out")],
    });
    const docs = (run: { output?: unknown }) => (run.output as { document: string }[]).map((c) => c.document).sort();

    const filtered = await runWorkflow({ workflowId: wf, input: { text: "how long do refunds take", plan: "free" } });
    expect(filtered.status).toBe("succeeded");
    expect(docs(filtered)).toEqual(["free.md"]);

    const all = await runWorkflow({ workflowId: wf, input: { text: "how long do refunds take" } });
    expect(all.status).toBe("succeeded");
    expect(docs(all)).toEqual(["free.md", "pro.md"]);
  });
});
