import { decodeEntities, htmlToText } from "@/lib/html";

/** One entry of an RSS 2.0 or Atom feed. */
export interface FeedItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  published: string | null;
}

const tag = (xml: string, name: string): string | undefined => {
  const m = xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  if (!m) return undefined;
  const inner = m[1].trim();
  const cdata = inner.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return cdata ? cdata[1] : decodeEntities(inner);
};

const atomLink = (xml: string): string => {
  const links = [...xml.matchAll(/<link\b([^>]*)\/?>/gi)].map((m) => m[1]);
  const pick = links.find((a) => /rel=["']alternate["']/i.test(a)) ?? links.find((a) => !/rel=/i.test(a)) ?? links[0];
  return pick?.match(/href=["']([^"']+)["']/i)?.[1] ?? "";
};

/** Parse RSS (<item>) or Atom (<entry>). Light and forgiving; not a full XML parser. */
export function parseFeed(xml: string): FeedItem[] {
  const isAtom = /<feed\b/i.test(xml) && !/<rss\b/i.test(xml);
  const blocks = [...xml.matchAll(isAtom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi)].map((m) => m[0]);
  return blocks.map((b) => {
    const link = isAtom ? atomLink(b) : (tag(b, "link") ?? "").trim();
    const title = htmlToText(tag(b, "title") ?? "");
    const summaryRaw = isAtom ? (tag(b, "summary") ?? tag(b, "content") ?? "") : (tag(b, "description") ?? tag(b, "content:encoded") ?? "");
    const id = (isAtom ? tag(b, "id") : tag(b, "guid"))?.trim() || link || title;
    const published = (isAtom ? (tag(b, "published") ?? tag(b, "updated")) : (tag(b, "pubDate") ?? tag(b, "dc:date")))?.trim() ?? null;
    return { id, title, link, summary: htmlToText(summaryRaw).slice(0, 4000), published };
  });
}

/** Read a dotted path such as "data.items" or "items[0].id" from a JSON value. */
export function getPath(v: unknown, path: string): unknown {
  if (!path.trim()) return v;
  let cur: unknown = v;
  for (const part of path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}
