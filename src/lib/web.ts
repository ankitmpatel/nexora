import { getSetting } from "@/lib/settings";
import { htmlTitle, htmlToText } from "@/lib/html";
import { assertPublicUrl } from "@/lib/netguard";

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const UA = "Mozilla/5.0 (compatible; NexoraBot/1.0)";

export interface FetchedPage {
  url: string;
  status: number;
  title: string;
  text: string;
  truncated: boolean;
}

/** Read a response body, stopping at MAX_BYTES. */
async function readCapped(res: Response): Promise<{ body: string; capped: boolean }> {
  if (!res.body) return { body: "", capped: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let capped = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      capped = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return { body: Buffer.concat(chunks).toString("utf8"), capped };
}

/**
 * GET a page as readable text. Refuses private-network addresses (each redirect is checked too)
 * unless the host is in `allowlist`.
 */
export async function fetchPage(rawUrl: string, opts: { allowlist?: string[]; maxChars?: number; signal?: AbortSignal } = {}): Promise<FetchedPage> {
  const maxChars = opts.maxChars ?? 20_000;
  const timeout = AbortSignal.timeout(20_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let url = await assertPublicUrl(rawUrl, opts.allowlist);
  let res: Response | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await fetch(url, { redirect: "manual", signal, headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5" } });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) break;
    if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects from ${rawUrl}.`);
    url = await assertPublicUrl(new URL(location, url).toString(), opts.allowlist);
  }
  const { body, capped } = await readCapped(res!);
  const type = res!.headers.get("content-type") ?? "";
  const isHtml = type.includes("html") || /^\s*<(!doctype|html)/i.test(body);
  let text = isHtml ? htmlToText(body, url.toString()) : body;
  let truncated = capped;
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars)}…`;
    truncated = true;
  }
  return { url: url.toString(), status: res!.status, title: isHtml ? htmlTitle(body) : "", text, truncated };
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export type SearchProvider = "tavily" | "brave" | "searxng";

export function searchProvider(): SearchProvider | undefined {
  const p = getSetting("search_provider");
  return p === "tavily" || p === "brave" || p === "searxng" ? p : undefined;
}

/** Search setup that overrides Settings, to test values before they're saved. Unset fields fall back to Settings. */
export interface SearchConfig {
  provider?: string;
  apiKey?: string;
  baseUrl?: string;
}

/** Search the web with the provider set in Settings → Integrations. */
export async function webSearch(query: string, count = 5, signal?: AbortSignal, config: SearchConfig = {}): Promise<SearchResult[]> {
  const p = config.provider ?? searchProvider();
  const provider = p === "tavily" || p === "brave" || p === "searxng" ? p : undefined;
  if (!provider) throw new Error("Web search is not set up. Choose a provider in Settings → Integrations.");
  const q = query.trim();
  if (!q) throw new Error("The search query is empty.");
  const n = Math.min(10, Math.max(1, Math.floor(count) || 5));
  const key = config.apiKey || getSetting("search_api_key") || "";
  const s = AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]);
  const fail = async (res: Response) => {
    throw new Error(`${provider} search failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  };

  if (provider === "tavily") {
    if (!key) throw new Error("Add a Tavily API key in Settings → Integrations.");
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      signal: s,
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ query: q, max_results: n }),
    });
    if (!res.ok) await fail(res);
    const data = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
    return (data.results ?? []).map((r) => ({ title: r.title ?? "", url: r.url ?? "", snippet: r.content ?? "" }));
  }
  if (provider === "brave") {
    if (!key) throw new Error("Add a Brave Search API key in Settings → Integrations.");
    const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${n}`, {
      signal: s,
      headers: { accept: "application/json", "x-subscription-token": key },
    });
    if (!res.ok) await fail(res);
    const data = (await res.json()) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
    return (data.web?.results ?? []).slice(0, n).map((r) => ({ title: r.title ?? "", url: r.url ?? "", snippet: htmlToText(r.description ?? "") }));
  }
  // SearXNG: a self-hosted metasearch instance with the JSON format enabled.
  const base = (config.baseUrl || getSetting("search_base_url") || "").replace(/\/+$/, "");
  if (!base) throw new Error("Add your SearXNG URL in Settings → Integrations.");
  const res = await fetch(`${base}/search?q=${encodeURIComponent(q)}&format=json`, { signal: s, headers: { accept: "application/json" } });
  if (!res.ok) await fail(res);
  const data = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
  return (data.results ?? []).slice(0, n).map((r) => ({ title: r.title ?? "", url: r.url ?? "", snippet: r.content ?? "" }));
}
