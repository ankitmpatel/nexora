import { Embeddings } from "@langchain/core/embeddings";

/**
 * Built-in embeddings that need no API key, network, or model download.
 *
 * Feature hashing over words, word stems, bigrams, and character trigrams gives a fixed-size
 * vector whose cosine similarity tracks lexical overlap (with tolerance for plurals, tense, and
 * typos). It is keyword-style retrieval, not semantic: "refund" matches "refunds" but not
 * "money back". Use an embedding model (OpenAI-compatible or Ollama) for semantic search.
 */
export const LOCAL_EMBEDDING_MODEL = "lexical-v1";
const DIM = 1024;

const STOP = new Set(
  "a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my no not of on or our so than that the their them then there these they this to too us was we were what when where which who why will with would you your".split(" "),
);

function stem(w: string): string {
  if (w.length <= 3 || /^\d+$/.test(w)) return w;
  if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);
  if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);
  if (w.endsWith("ly") && w.length > 4) return w.slice(0, -2);
  if (w.endsWith("es") && w.length > 4 && /(sh|ch|x|z|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) return w.slice(0, -1);
  return w;
}

/** FNV-1a 32-bit. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function embedText(text: string): number[] {
  const words =
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = words.filter((w) => !STOP.has(w)).map(stem);

  const counts = new Map<string, number>();
  const add = (feature: string, weight: number) => counts.set(feature, (counts.get(feature) ?? 0) + weight);
  terms.forEach((t, i) => {
    add(`w:${t}`, 1);
    if (i > 0) add(`b:${terms[i - 1]}_${t}`, 0.5);
    const padded = `#${t}#`;
    if (padded.length > 4) {
      const n = padded.length - 2;
      for (let j = 0; j < n; j++) add(`c:${padded.slice(j, j + 3)}`, 0.6 / Math.sqrt(n));
    }
  });

  const v = new Float64Array(DIM);
  for (const [feature, tf] of counts) {
    const h = hash(feature);
    // Signed hashing: collisions cancel out on average instead of piling up.
    v[h % DIM] += (h & 0x80000000 ? -1 : 1) * (1 + Math.log(tf));
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return Array.from(v, (x) => x / norm);
}

export class LocalEmbeddings extends Embeddings {
  constructor() {
    super({});
  }
  async embedDocuments(texts: string[]) {
    return texts.map(embedText);
  }
  async embedQuery(text: string) {
    return embedText(text);
  }
}
