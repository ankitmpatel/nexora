import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import type { ChunkingConfig } from "./chunkingConfig";

/**
 * One chunk of a document, before embedding.
 * - `content` is the unit that was matched: shown as the chunk, and what `embedText` is built from.
 * - `embedText` is what gets embedded. Usually `content`; markdown can prefix the heading path.
 * - `context`, when set, is what retrieval returns instead of `content` (parent chunk, sentence window).
 */
export interface ChunkDraft {
  content: string;
  embedText: string;
  context?: string;
  /** Character offsets of `content` in the document, when it could be located. */
  start?: number;
  end?: number;
  headings?: string[];
  extra?: Record<string, number | string>;
}

export interface ChunkOptions {
  documentName: string;
  /** Needed by the semantic strategy, which embeds sentences to find breakpoints. */
  embeddings?: EmbeddingsInterface;
}

const EMBED_BATCH = 100;

/** Embeds texts in batches so large documents don't hit provider request limits. */
export async function embedAll(embeddings: EmbeddingsInterface, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) out.push(...(await embeddings.embedDocuments(texts.slice(i, i + EMBED_BATCH))));
  return out;
}

export async function chunkText(text: string, config: ChunkingConfig, opts: ChunkOptions): Promise<ChunkDraft[]> {
  const chunks = await split(text, config, opts);
  return chunks.filter((c) => c.content.trim());
}

async function split(text: string, c: ChunkingConfig, opts: ChunkOptions): Promise<ChunkDraft[]> {
  switch (c.strategy) {
    case "recursive":
      return located(text, await recursive(text, c.chunkSize, c.chunkOverlap));
    case "sentence":
      return bySentence(text, c.chunkSize, c.overlapSentences);
    case "markdown":
      return byMarkdown(text, c.chunkSize, c.chunkOverlap, c.headingContext, opts.documentName);
    case "semantic":
      if (!opts.embeddings) throw new Error("Semantic chunking needs the knowledge base's embedding model");
      return bySemantics(text, c.breakpointPercentile, c.bufferSize, c.maxChunkSize, opts.embeddings);
    case "parent_child":
      return parentChild(text, c.parentSize, c.childSize, c.childOverlap);
    case "sentence_window":
      return sentenceWindow(text, c.windowSize);
  }
}

// ── building blocks ─────────────────────────────────────────────────────────

const recursive = (text: string, chunkSize: number, chunkOverlap: number) => new RecursiveCharacterTextSplitter({ chunkSize, chunkOverlap }).splitText(text);

/** Finds each piece in the text, in order, so chunks carry their offsets. Overlapping pieces are fine. */
function locate(text: string, pieces: string[], base = 0): { start?: number; end?: number }[] {
  let from = 0;
  return pieces.map((p) => {
    const i = text.indexOf(p, from);
    if (i < 0) return {};
    from = i + 1;
    return { start: base + i, end: base + i + p.length };
  });
}

function located(text: string, pieces: string[]): ChunkDraft[] {
  const locs = locate(text, pieces);
  return pieces.map((p, i) => ({ content: p, embedText: p, ...locs[i] }));
}

interface Span {
  text: string;
  start: number;
  end: number;
}

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

/**
 * Sentences with their offsets. Paragraphs (blank-line separated) are segmented separately, so a
 * heading or list without end punctuation doesn't run into the next sentence. Within a paragraph a
 * single line break is read as a space: ICU would otherwise end a sentence at every hard wrap.
 */
export function sentences(text: string, maxLength = 4000): Span[] {
  const out: Span[] = [];
  for (const para of text.matchAll(/\S[\s\S]*?(?=\n[ \t]*\n|$)/g)) {
    const base = para.index;
    for (const seg of segmenter.segment(para[0].replace(/\r?\n/g, (m) => " ".repeat(m.length)))) {
      const lead = seg.segment.length - seg.segment.trimStart().length;
      const len = seg.segment.trim().length;
      if (!len) continue;
      const start = base + seg.index + lead;
      out.push(...capSpan({ text: text.slice(start, start + len), start, end: start + len }, maxLength));
    }
  }
  return out;
}

/** Cuts a run-on "sentence" (minified text, tables) into pieces of at most `max` chars, at whitespace when it can. */
function capSpan(s: Span, max: number): Span[] {
  if (s.text.length <= max) return [s];
  const out: Span[] = [];
  let i = 0;
  while (i < s.text.length) {
    let j = Math.min(i + max, s.text.length);
    if (j < s.text.length) {
      const ws = s.text.lastIndexOf(" ", j);
      if (ws > i + max / 2) j = ws;
    }
    const piece = s.text.slice(i, j).trim();
    if (piece) {
      const lead = s.text.slice(i, j).length - s.text.slice(i, j).trimStart().length;
      out.push({ text: piece, start: s.start + i + lead, end: s.start + i + lead + piece.length });
    }
    i = j;
  }
  return out;
}

/** The document text from the first span to the last, keeping its original spacing and line breaks. */
const slice = (text: string, spans: Span[]) => text.slice(spans[0].start, spans[spans.length - 1].end);

// ── strategies ──────────────────────────────────────────────────────────────

function bySentence(text: string, chunkSize: number, overlap: number): ChunkDraft[] {
  const spans = sentences(text, chunkSize);
  const out: ChunkDraft[] = [];
  let cur: Span[] = [];
  const flush = () => {
    const content = slice(text, cur);
    out.push({ content, embedText: content, start: cur[0].start, end: cur[cur.length - 1].end });
  };
  for (const s of spans) {
    if (cur.length && s.end - cur[0].start > chunkSize) {
      flush();
      // Carry the last sentences over, unless that alone would overflow the next chunk.
      cur = overlap ? cur.slice(-overlap) : [];
      while (cur.length && s.end - cur[0].start > chunkSize) cur.shift();
    }
    cur.push(s);
  }
  if (cur.length) flush();
  return out;
}

interface Section {
  start: number;
  end: number;
  headings: string[];
  /** Whether the section has text besides its heading line. */
  hasBody: boolean;
}

/** Heading sections of a markdown document. Lines in code fences are never headings. */
export function markdownSections(text: string): Section[] {
  const sections: Section[] = [];
  const stack: { level: number; title: string }[] = [];
  let cur: Section = { start: 0, end: 0, headings: [], hasBody: false };
  let inFence = false;
  let pos = 0;
  for (const line of text.split("\n")) {
    const lineStart = pos;
    pos += line.length + 1;
    if (/^\s{0,3}(```|~~~)/.test(line)) inFence = !inFence;
    const h = inFence ? null : /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) {
      if (line.trim()) cur.hasBody = true;
      continue;
    }
    cur.end = lineStart;
    sections.push(cur);
    const level = h[1].length;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, title: h[2] });
    cur = { start: lineStart, end: 0, headings: stack.map((s) => s.title), hasBody: false };
  }
  cur.end = text.length;
  sections.push(cur);
  return sections.filter((s) => s.hasBody);
}

async function byMarkdown(text: string, chunkSize: number, overlap: number, headingContext: boolean, documentName: string): Promise<ChunkDraft[]> {
  const out: ChunkDraft[] = [];
  for (const s of markdownSections(text)) {
    const body = text.slice(s.start, s.end).trim();
    const base = s.start + text.slice(s.start, s.end).indexOf(body);
    const pieces = body.length > chunkSize ? await recursive(body, chunkSize, overlap) : [body];
    const locs = locate(body, pieces, base);
    const prefix = headingContext ? [documentName, ...s.headings].filter(Boolean).join(" › ") : "";
    pieces.forEach((p, i) => {
      out.push({ content: p, embedText: prefix ? `${prefix}\n\n${p}` : p, headings: s.headings, ...locs[i] });
    });
  }
  return out;
}

function cosine(a: number[], b: number[]) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na * nb) || 1);
}

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (idx - lo);
}

/**
 * Embeds each sentence together with `buffer` neighbours on each side, then breaks where the
 * distance between consecutive sentences is above the given percentile, or the chunk gets too long.
 */
async function bySemantics(text: string, p: number, buffer: number, maxChunkSize: number, embeddings: EmbeddingsInterface): Promise<ChunkDraft[]> {
  const spans = sentences(text, maxChunkSize);
  if (spans.length === 0) return [];
  const groups = spans.map((_, i) => spans.slice(Math.max(0, i - buffer), i + buffer + 1).map((s) => s.text).join(" "));
  const vectors = spans.length > 1 ? await embedAll(embeddings, groups) : [];
  const distances = vectors.slice(1).map((v, i) => 1 - cosine(vectors[i], v));
  const threshold = distances.length ? percentile(distances, p) : Infinity;

  const out: ChunkDraft[] = [];
  let first = 0;
  spans.forEach((s, i) => {
    const next = spans[i + 1];
    if (next && distances[i] <= threshold && next.end - spans[first].start <= maxChunkSize) return;
    const content = slice(text, spans.slice(first, i + 1));
    out.push({ content, embedText: content, start: spans[first].start, end: s.end });
    first = i + 1;
  });
  return out;
}

async function parentChild(text: string, parentSize: number, childSize: number, childOverlap: number): Promise<ChunkDraft[]> {
  const parents = await recursive(text, parentSize, 0);
  const parentLocs = locate(text, parents);
  const out: ChunkDraft[] = [];
  for (const [pi, parent] of parents.entries()) {
    const children = parent.length > childSize ? await recursive(parent, childSize, childOverlap) : [parent];
    const locs = parentLocs[pi].start === undefined ? children.map(() => ({})) : locate(parent, children, parentLocs[pi].start);
    children.forEach((child, ci) => out.push({ content: child, embedText: child, context: parent, ...locs[ci], extra: { parentIndex: pi } }));
  }
  return out;
}

function sentenceWindow(text: string, windowSize: number): ChunkDraft[] {
  const spans = sentences(text, 2000);
  return spans.map((s, i) => ({
    content: s.text,
    embedText: s.text,
    context: slice(text, spans.slice(Math.max(0, i - windowSize), i + windowSize + 1)),
    start: s.start,
    end: s.end,
  }));
}
