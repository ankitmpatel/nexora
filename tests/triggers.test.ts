import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { makeAgent, makeWorkflow, node } from "./helpers";

// The feed trigger fetches with httpRequest: serve canned responses instead.
let feedBody: unknown = "";
vi.mock("@/engine/tools/http", async (orig) => ({
  ...(await orig<typeof import("@/engine/tools/http")>()),
  httpRequest: async () => ({ status: 200, ok: true, headers: {}, body: feedBody }),
}));

// A fake mailbox for the email trigger: uid → { raw message, seen }. Logins are recorded.
const mailbox = new Map<number, { source: Buffer; seen: boolean }>();
const logins: string[] = [];
vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { uidValidity: 7 };
    constructor(private opts: { host: string; auth: { user: string; pass: string } }) {}
    async connect() {
      if (this.opts.auth.pass === "wrong") throw Object.assign(new Error("Command failed"), { authenticationFailed: true });
      logins.push(`${this.opts.auth.user}@${this.opts.host}`);
    }
    async status() {
      return { messages: mailbox.size, unseen: [...mailbox.values()].filter((m) => !m.seen).length };
    }
    async getMailboxLock() {
      return { release() {} };
    }
    async search() {
      return [...mailbox].filter(([, m]) => !m.seen).map(([uid]) => uid);
    }
    async fetchOne(uid: string) {
      return { source: mailbox.get(Number(uid))?.source };
    }
    async messageFlagsAdd(uid: string) {
      mailbox.get(Number(uid))!.seen = true;
    }
    async logout() {}
  },
}));

const { htmlToText, htmlTitle, decodeEntities } = await import("@/lib/html");
const { parseFeed, getPath } = await import("@/lib/feed");
const { checkFeed, checkEmail, feedItems } = await import("@/lib/triggers");
const { isPrivateAddress, assertPublicUrl } = await import("@/lib/netguard");
const { webSearch, fetchPage } = await import("@/lib/web");
const { setSettings } = await import("@/lib/settings");
const { createEmailAccount, deleteEmailAccount, testEmailAccount } = await import("@/lib/emailAccounts");
const { buildTools } = await import("@/engine/tools");
const { validateGraph } = await import("@/engine/validate");
const { db, schema } = await import("@/db/client");

let agentId: string;
beforeEach(() => {
  agentId = makeAgent();
  setSettings({ search_provider: "", search_api_key: "", search_base_url: "" });
});
afterEach(() => vi.unstubAllGlobals());

const rss = (ids: string[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>${ids
    .map((id) => `<item><title>Post ${id} &amp; more</title><link>https://blog.example/${id}</link><guid>${id}</guid><description><![CDATA[<p>Body <b>${id}</b></p>]]></description><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate></item>`)
    .join("")}</channel></rss>`;

describe("html to text", () => {
  it("keeps the content, drops the chrome, and keeps links", () => {
    const html = `<html><head><title>Hi &amp; bye</title><style>.x{}</style></head><body><nav>Menu</nav><h1>Title</h1><p>One&nbsp;two <a href="/docs">docs</a></p><ul><li>a</li><li>b</li></ul><script>evil()</script><footer>©</footer></body></html>`;
    expect(htmlTitle(html)).toBe("Hi & bye");
    const text = htmlToText(html, "https://site.example/page");
    expect(text).toContain("# Title");
    expect(text).toContain("One two docs (https://site.example/docs)");
    expect(text).toContain("- a\n- b");
    expect(text).not.toMatch(/Menu|evil|\.x\{\}/);
    expect(decodeEntities("&#x41;&#66;&lt;&unknown;")).toBe("AB<&unknown;");
  });
});

describe("feeds", () => {
  it("parses RSS and Atom", () => {
    const items = parseFeed(rss(["1", "2"]));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: "1", title: "Post 1 & more", link: "https://blog.example/1", summary: "Body 1" });
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>urn:a</id><title>A</title><link rel="alternate" href="https://x.example/a"/><updated>2026-12-01T00:00:00Z</updated><summary>S</summary></entry></feed>`;
    expect(parseFeed(atom)).toEqual([{ id: "urn:a", title: "A", link: "https://x.example/a", summary: "S", published: "2026-12-01T00:00:00Z" }]);
  });

  it("reads JSON feeds by path", () => {
    expect(getPath({ a: { b: [{ c: 1 }] } }, "a.b[0].c")).toBe(1);
    expect(feedItems({ data: { rows: [{ key: 7 }, { key: 8 }] } }, "data.rows", "key").map((i) => i.id)).toEqual(["7", "8"]);
    expect(feedItems([{ url: "u1" }]).map((i) => i.id)).toEqual(["u1"]);
    expect(() => feedItems({ nope: 1 })).toThrow(/isn't a list/);
    expect(() => feedItems("<html>not a feed</html>")).toThrow(/RSS, Atom or JSON/);
  });

  it("records the first check, then starts one run per new item, oldest first", async () => {
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger", { mode: "poll", pollUrl: "https://blog.example/feed" })], edges: [] });
    feedBody = rss(["2", "1"]);
    expect(await checkFeed(wf)).toMatchObject({ started: [], initialized: true, skipped: 2 });

    feedBody = rss(["4", "3", "2", "1"]);
    const second = await checkFeed(wf);
    expect(second.started).toHaveLength(2);
    expect(second.skipped).toBe(2);
    const inputs = second.started.map((id) => (db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()!.input as { item: { id: string } }).item.id);
    expect(inputs).toEqual(["3", "4"]);
    expect(db.select().from(schema.runs).where(eq(schema.runs.id, second.started[0])).get()!.trigger).toBe("poll");

    expect((await checkFeed(wf)).started).toEqual([]);

    // A new URL starts over: record, don't run.
    db.update(schema.workflows).set({ graph: { nodes: [node("t", "trigger", { mode: "poll", pollUrl: "https://other.example/feed" })], edges: [] } }).where(eq(schema.workflows.id, wf)).run();
    expect(await checkFeed(wf)).toMatchObject({ started: [], initialized: true });
  });

  it("validates feed triggers", () => {
    const issues = validateGraph({ nodes: [node("t", "trigger", { mode: "poll", pollUrl: "", pollEvery: "* *" })], edges: [] });
    expect(issues.map((i) => i.message)).toEqual(expect.arrayContaining(["Trigger: add the feed URL.", "Trigger: cron expression needs 5 (or 6) fields."]));
  });
});

describe("network guard", () => {
  it("knows private addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("refuses private URLs unless allowlisted", async () => {
    await expect(assertPublicUrl("http://127.0.0.1:3000/x")).rejects.toThrow(/private network/);
    await expect(assertPublicUrl("http://localhost/")).rejects.toThrow(/local address/);
    await expect(assertPublicUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow(/private/);
    await expect(assertPublicUrl("file:///etc/passwd")).rejects.toThrow(/http and https/);
    await expect(assertPublicUrl("http://localhost/", ["localhost"])).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl("http://93.184.216.34/")).resolves.toBeInstanceOf(URL);
  });

  it("checks redirects too", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } }));
    await expect(fetchPage("http://93.184.216.34/")).rejects.toThrow(/private network/);
  });

  it("fetch_url tool reads pages and refuses private hosts", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html><title>T</title><body><p>Hello page</p></body></html>", { headers: { "content-type": "text/html" } }));
    const [tool] = buildTools({ tools: ["fetch_url"], run: {} as never });
    expect(await tool.invoke({ url: "http://93.184.216.34/" })).toMatch(/# T[\s\S]*Hello page/);
    expect(await tool.invoke({ url: "http://10.0.0.5/" })).toMatch(/Error: .*private/);
  });
});

describe("web search", () => {
  it("explains when no provider is set up", async () => {
    await expect(webSearch("x")).rejects.toThrow(/Settings → Integrations/);
    const [tool] = buildTools({ tools: ["web_search"], run: {} as never });
    expect(await tool.invoke({ query: "x" })).toMatch(/Error: Web search is not set up/);
  });

  it("calls Tavily, Brave and SearXNG", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("tavily")) return Response.json({ results: [{ title: "T", url: "https://t", content: "tc" }] });
      if (String(url).includes("brave")) return Response.json({ web: { results: [{ title: "B", url: "https://b", description: "<strong>bd</strong>" }] } });
      return Response.json({ results: [{ title: "S", url: "https://s", content: "sc" }] });
    });
    setSettings({ search_provider: "tavily", search_api_key: "tvly-key" });
    expect(await webSearch("cats", 3)).toEqual([{ title: "T", url: "https://t", snippet: "tc" }]);
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe("Bearer tvly-key");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ query: "cats", max_results: 3 });

    setSettings({ search_provider: "brave", search_api_key: "brave-key" });
    expect(await webSearch("dogs")).toEqual([{ title: "B", url: "https://b", snippet: "bd" }]);
    expect(calls[1].url).toContain("q=dogs");

    setSettings({ search_provider: "searxng", search_base_url: "http://searx.local/" });
    expect(await webSearch("fish")).toEqual([{ title: "S", url: "https://s", snippet: "sc" }]);
    expect(calls[2].url).toBe("http://searx.local/search?q=fish&format=json");

    // Testing unsaved values: they win over Settings, and an empty key falls back to the saved one.
    await webSearch("owls", 2, undefined, { provider: "tavily", apiKey: "" });
    expect((calls[3].init?.headers as Record<string, string>).authorization).toBe("Bearer brave-key");
    await webSearch("owls", 2, undefined, { provider: "brave", apiKey: "new-key" });
    expect((calls[4].init?.headers as Record<string, string>)["x-subscription-token"]).toBe("new-key");
  });
});

describe("email trigger", () => {
  const raw = (from: string, subject: string) => Buffer.from(`From: ${from}\r\nTo: inbox@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject.replace(/\W/g, "")}@x>\r\nDate: Mon, 01 Dec 2026 10:00:00 +0000\r\n\r\nHello from ${from}\r\n`);

  beforeEach(() => {
    db.delete(schema.emailAccounts).run();
    logins.length = 0;
  });

  it("starts a run per new message that passes the filters, and marks it read", async () => {
    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger", { mode: "email", fromFilter: "boss@" })], edges: [] });
    await expect(checkEmail(wf)).rejects.toThrow(/Add an email account/);
    // With a single account, a trigger that names none reads that one.
    createEmailAccount({ name: "Inbox", host: "imap.example.com", port: 993, secure: true, user: "inbox@example.com", password: "pw" });
    mailbox.clear();
    mailbox.set(1, { source: raw("Boss <boss@example.com>", "Quarterly numbers"), seen: false });
    mailbox.set(2, { source: raw("spam@junk.example", "You won"), seen: false });

    const r = await checkEmail(wf);
    expect(r.started).toHaveLength(1);
    expect(r.skipped).toBe(1);
    const run = db.select().from(schema.runs).where(eq(schema.runs.id, r.started[0])).get()!;
    expect(run.trigger).toBe("email");
    expect(run.input).toMatchObject({ from: expect.stringContaining("<boss@example.com>"), subject: "Quarterly numbers", text: expect.stringContaining("Hello from Boss") });
    expect(mailbox.get(1)!.seen).toBe(true);
    expect(mailbox.get(2)!.seen).toBe(false); // filtered out: left unread…

    expect(await checkEmail(wf)).toEqual({ started: [], skipped: 1 }); // …and not looked at again
    expect(logins[0]).toBe("inbox@example.com@imap.example.com");
  });

  it("reads the account the trigger names, and keeps used accounts from being deleted", async () => {
    createEmailAccount({ name: "One", host: "imap.one.example", port: 993, secure: true, user: "one@example.com", password: "pw" });
    const two = createEmailAccount({ name: "Two", host: "imap.two.example", port: 993, secure: true, user: "two@example.com", password: "pw" });
    mailbox.clear();
    const unnamed = makeWorkflow(agentId, { nodes: [node("t", "trigger", { mode: "email" })], edges: [] });
    await expect(checkEmail(unnamed)).rejects.toThrow(/Pick which email account/);

    const wf = makeWorkflow(agentId, { nodes: [node("t", "trigger", { mode: "email", emailAccountId: two.id })], edges: [] });
    await checkEmail(wf);
    expect(logins).toEqual(["two@example.com@imap.two.example"]);
    expect(() => deleteEmailAccount(two.id)).toThrow(/Used by/);
    expect(() => createEmailAccount({ name: "Two", host: "x.example", port: 993, secure: true, user: "u", password: "p" })).toThrow(/already an account named/);
  });

  it("tests a connection", async () => {
    mailbox.clear();
    mailbox.set(1, { source: Buffer.from(""), seen: false });
    const a = { host: "imap.example.com", port: 993, secure: true, user: "u@example.com" };
    expect(await testEmailAccount({ ...a, password: "pw" })).toEqual({ messages: 1, unseen: 1 });
    await expect(testEmailAccount({ ...a, password: "wrong" })).rejects.toThrow(/refused the user name or password/);
  });
});
