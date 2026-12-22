import { z } from "zod";

/**
 * Chunking strategies for knowledge base documents. Kept free of server-only imports so the UI can
 * use the same definitions and defaults.
 *
 * Each strategy decides two texts per chunk: what is embedded (and so matched against queries), and
 * what retrieval hands back. They differ for markdown (the heading path is embedded too), parent-child
 * (a small child is embedded, its parent returned) and sentence window (one sentence is embedded, the
 * sentences around it returned).
 */

const size = (min: number, max: number, def: number) => z.number().int().min(min).max(max).default(def);

export const ChunkingSchema = z
  .discriminatedUnion("strategy", [
    z.object({ strategy: z.literal("recursive"), chunkSize: size(100, 8000, 1000), chunkOverlap: size(0, 2000, 150) }),
    z.object({ strategy: z.literal("sentence"), chunkSize: size(100, 8000, 800), overlapSentences: size(0, 10, 1) }),
    z.object({ strategy: z.literal("markdown"), chunkSize: size(100, 8000, 1500), chunkOverlap: size(0, 2000, 100), headingContext: z.boolean().default(true) }),
    z.object({ strategy: z.literal("semantic"), breakpointPercentile: size(50, 99, 90), bufferSize: size(0, 3, 1), maxChunkSize: size(200, 8000, 2000) }),
    z.object({ strategy: z.literal("parent_child"), parentSize: size(500, 16000, 2000), childSize: size(100, 4000, 400), childOverlap: size(0, 1000, 50) }),
    z.object({ strategy: z.literal("sentence_window"), windowSize: size(1, 10, 2) }),
  ])
  .superRefine((c, ctx) => {
    const tooBig = (overlap: number, of: number, path: string) =>
      overlap >= of && ctx.addIssue({ code: "custom", path: [path], message: "Overlap must be smaller than the chunk size" });
    if (c.strategy === "recursive" || c.strategy === "markdown") tooBig(c.chunkOverlap, c.chunkSize, "chunkOverlap");
    if (c.strategy === "parent_child") {
      tooBig(c.childOverlap, c.childSize, "childOverlap");
      if (c.childSize >= c.parentSize) ctx.addIssue({ code: "custom", path: ["childSize"], message: "Child chunks must be smaller than parent chunks" });
    }
  });

export type ChunkingConfig = z.output<typeof ChunkingSchema>;
export type ChunkingStrategy = ChunkingConfig["strategy"];

/** What documents ingested before chunking strategies existed were split with. */
export const LEGACY_CHUNKING: ChunkingConfig = { strategy: "recursive", chunkSize: 1000, chunkOverlap: 150 };

interface FieldInfo {
  key: string;
  label: string;
  kind: "number" | "boolean";
  help?: string;
}

export const CHUNKING_STRATEGIES: { id: ChunkingStrategy; label: string; description: string; fields: FieldInfo[] }[] = [
  {
    id: "recursive",
    label: "Recursive (general text)",
    description: "Splits on paragraphs, then lines, then words, to stay under the chunk size. Embeds each chunk as is.",
    fields: [
      { key: "chunkSize", label: "Chunk size (chars)", kind: "number" },
      { key: "chunkOverlap", label: "Overlap (chars)", kind: "number" },
    ],
  },
  {
    id: "sentence",
    label: "Sentences",
    description: "Packs whole sentences into chunks, never cutting one in half. Good for prose and FAQs.",
    fields: [
      { key: "chunkSize", label: "Max chunk size (chars)", kind: "number" },
      { key: "overlapSentences", label: "Sentences of overlap", kind: "number" },
    ],
  },
  {
    id: "markdown",
    label: "Markdown sections",
    description: "One chunk per heading section, split further only when too long. Can add the heading path to the embedded text so a chunk matches on its section's topic.",
    fields: [
      { key: "chunkSize", label: "Max chunk size (chars)", kind: "number" },
      { key: "chunkOverlap", label: "Overlap (chars)", kind: "number" },
      { key: "headingContext", label: "Embed with heading path", kind: "boolean", help: "Prefixes the document name and parent headings before embedding." },
    ],
  },
  {
    id: "semantic",
    label: "Semantic",
    description: "Embeds every sentence and starts a new chunk where the meaning shifts most. This costs one extra embedding per sentence, and the chunks are redone when the embedding model changes.",
    fields: [
      { key: "breakpointPercentile", label: "Breakpoint percentile", kind: "number", help: "Higher means fewer, larger chunks." },
      { key: "bufferSize", label: "Neighbour sentences", kind: "number", help: "Sentences on each side embedded with a sentence to smooth out noise." },
      { key: "maxChunkSize", label: "Max chunk size (chars)", kind: "number" },
    ],
  },
  {
    id: "parent_child",
    label: "Parent-child",
    description: "Embeds small child chunks for precise matching, but returns the larger parent chunk around the match for context.",
    fields: [
      { key: "parentSize", label: "Parent size (chars)", kind: "number" },
      { key: "childSize", label: "Child size (chars)", kind: "number" },
      { key: "childOverlap", label: "Child overlap (chars)", kind: "number" },
    ],
  },
  {
    id: "sentence_window",
    label: "Sentence window",
    description: "Embeds each sentence on its own and returns it with the sentences around it. Most precise matching, the most chunks.",
    fields: [{ key: "windowSize", label: "Sentences on each side", kind: "number" }],
  },
];

/** A strategy's defaults, e.g. when the user picks it in a form. */
export const defaultChunking = (strategy: ChunkingStrategy): ChunkingConfig => ChunkingSchema.parse({ strategy });

/** Reads a stored config, falling back to the legacy splitter for rows written before strategies. */
export function readChunking(value: unknown): ChunkingConfig {
  const parsed = ChunkingSchema.safeParse(value);
  return parsed.success ? parsed.data : LEGACY_CHUNKING;
}

export function describeChunking(c: ChunkingConfig): string {
  const label = CHUNKING_STRATEGIES.find((s) => s.id === c.strategy)?.label ?? c.strategy;
  switch (c.strategy) {
    case "recursive":
    case "markdown":
      return `${label} · ${c.chunkSize}/${c.chunkOverlap}`;
    case "sentence":
      return `${label} · ≤${c.chunkSize}`;
    case "semantic":
      return `${label} · p${c.breakpointPercentile}`;
    case "parent_child":
      return `${label} · ${c.parentSize}→${c.childSize}`;
    case "sentence_window":
      return `${label} · ±${c.windowSize}`;
  }
}

/** Document metadata: flat key/values stored with the document and copied onto every chunk. */
const MetaValue = z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)]);
export type MetadataValue = z.infer<typeof MetaValue>;

/** Keys every chunk carries itself; user metadata can't overwrite them. */
export const RESERVED_METADATA_KEYS = ["documentId", "documentName", "version", "strategy", "chunkIndex", "start", "end", "headings", "chunkId"] as const;

export const MetadataSchema = z
  .record(z.string().regex(/^[A-Za-z_][\w.-]{0,63}$/, "Metadata keys use letters, digits, _ . - and start with a letter or _"), MetaValue)
  .refine((m) => Object.keys(m).length <= 50, "At most 50 metadata keys")
  .refine((m) => !Object.keys(m).some((k) => (RESERVED_METADATA_KEYS as readonly string[]).includes(k)), `Metadata keys can't be any of: ${RESERVED_METADATA_KEYS.join(", ")}`);

export type DocumentMetadata = z.infer<typeof MetadataSchema>;

/** Search filter: every key must match. A list value matches any of its items; a list in the chunk matches if it contains the value. */
export const MetadataFilterSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number(), z.boolean()]))]));
export type MetadataFilter = z.infer<typeof MetadataFilterSchema>;
