import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";

const { db, schema } = await import("@/db/client");
const { closeMcpServer, getMcpServer, loadServerTools, mergeOAuth, publicServer, SECRET_MASK } = await import("@/lib/mcp");
const { startAuthorization, completeAuthorization, getAccessToken, McpAuthRequiredError } = await import("@/lib/mcpOAuth");

// ---- Fake OAuth authorization server + MCP resource server requiring a bearer token ----
const fake = { challenge: "", validTokens: new Set<string>(), tokenCalls: [] as Record<string, string>[], registered: 0 };
let base = "";
const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, base);
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [`${base}/as`] });
  if (url.pathname === "/.well-known/oauth-authorization-server/as")
    return json(res, 200, { issuer: `${base}/as`, authorization_endpoint: `${base}/as/authorize`, token_endpoint: `${base}/as/token`, registration_endpoint: `${base}/as/register` });
  if (url.pathname === "/as/register") {
    fake.registered++;
    return json(res, 201, { client_id: "dyn-client", ...JSON.parse(raw) });
  }
  if (url.pathname === "/as/token") {
    const form = Object.fromEntries(new URLSearchParams(raw));
    fake.tokenCalls.push(form);
    if (form.resource !== `${base}/mcp`) return json(res, 400, { error: "invalid_target" });
    if (form.grant_type === "authorization_code") {
      const s256 = crypto.createHash("sha256").update(form.code_verifier ?? "").digest("base64url");
      if (form.code !== "good-code" || s256 !== fake.challenge) return json(res, 400, { error: "invalid_grant", error_description: "bad code or PKCE verifier" });
      fake.validTokens.add("at-1");
      return json(res, 200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "read", token_type: "Bearer" });
    }
    if (form.grant_type === "refresh_token") {
      if (form.refresh_token !== "rt-1") return json(res, 400, { error: "invalid_grant", error_description: "Token has been revoked" });
      fake.validTokens.add("at-2");
      return json(res, 200, { access_token: "at-2", expires_in: 3600, token_type: "Bearer" });
    }
    return json(res, 400, { error: "unsupported_grant_type" });
  }
  if (url.pathname === "/mcp") {
    if (req.method !== "POST") return void res.writeHead(req.method === "DELETE" ? 200 : 405).end();
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!fake.validTokens.has(token)) return json(res, 401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    const msg = JSON.parse(raw);
    if (msg.id === undefined) return void res.writeHead(202).end();
    if (msg.method === "initialize")
      return json(res, 200, { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } }, { "mcp-session-id": "s1" });
    if (msg.method === "tools/list") return json(res, 200, { jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "whoami", description: "Which token was used", inputSchema: { type: "object", properties: {} } }] } });
    if (msg.method === "tools/call") return json(res, 200, { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: token }] } });
    return json(res, 200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } });
  }
  res.writeHead(404).end();
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
const ids: string[] = [];
afterAll(async () => {
  for (const id of ids) await closeMcpServer(id);
  server.close();
});

function addOAuthServer(name: string, oauth: Record<string, unknown> = { clientId: "", scopes: "read" }) {
  const id = nanoid();
  db.insert(schema.mcpServers).values({ id, name, transport: "http", url: `${base}/mcp`, auth: "oauth", oauth: oauth as never }).run();
  ids.push(id);
  return id;
}
const REDIRECT = "http://localhost:3000/api/mcp/oauth/callback";

describe("MCP OAuth", () => {
  it("discovers endpoints, registers a client, signs in with PKCE, and calls tools with the token", async () => {
    const id = addOAuthServer("o");
    await expect(loadServerTools(getMcpServer(id)!)).rejects.toThrow(/Not signed in/);

    const authUrl = new URL(await startAuthorization(getMcpServer(id)!, REDIRECT));
    expect(authUrl.origin + authUrl.pathname).toBe(`${base}/as/authorize`);
    const p = authUrl.searchParams;
    expect(Object.fromEntries(["response_type", "client_id", "redirect_uri", "code_challenge_method", "resource", "scope"].map((k) => [k, p.get(k)]))).toEqual({
      response_type: "code",
      client_id: "dyn-client",
      redirect_uri: REDIRECT,
      code_challenge_method: "S256",
      resource: `${base}/mcp`,
      scope: "read",
    });
    expect(fake.registered).toBe(1);
    expect(p.get("access_type")).toBeNull(); // Google-only parameter
    fake.challenge = p.get("code_challenge")!;

    await completeAuthorization(new URLSearchParams({ state: p.get("state")!, code: "good-code" }));
    expect(publicServer(getMcpServer(id)!).oauth).toMatchObject({ connected: true, canRefresh: true, registered: true, grantedScopes: "read" });
    expect(JSON.stringify(publicServer(getMcpServer(id)!))).not.toMatch(/at-1|rt-1/);

    const tools = await loadServerTools(getMcpServer(id)!);
    expect(tools.map((t) => t.name)).toEqual(["o_whoami"]);
    expect(await tools[0].invoke({})).toBe("at-1");

    // The same callback can't be replayed.
    await expect(completeAuthorization(new URLSearchParams({ state: p.get("state")!, code: "good-code" }))).rejects.toThrow(/unknown or was already used/);
  });

  it("refreshes an expiring token and reconnects with it", async () => {
    const id = ids[0];
    const s = getMcpServer(id)!;
    db.update(schema.mcpServers).set({ oauth: { ...s.oauth!, tokens: { ...s.oauth!.tokens!, expiresAt: Date.now() - 1 } } }).where(eq(schema.mcpServers.id, id)).run();
    const [a, b] = await Promise.all([getAccessToken(getMcpServer(id)!), getAccessToken(getMcpServer(id)!)]);
    expect([a, b]).toEqual(["at-2", "at-2"]);
    expect(fake.tokenCalls.filter((c) => c.grant_type === "refresh_token")).toHaveLength(1); // deduplicated
    const tools = await loadServerTools(getMcpServer(id)!);
    expect(await tools[0].invoke({})).toBe("at-2");
    expect(getMcpServer(id)!.oauth!.tokens!.refreshToken).toBe("rt-1"); // kept when not rotated
  });

  it("asks to reconnect when the refresh token is revoked", async () => {
    const id = ids[0];
    const s = getMcpServer(id)!;
    db.update(schema.mcpServers).set({ oauth: { ...s.oauth!, tokens: { accessToken: "old", refreshToken: "revoked", expiresAt: Date.now() - 1 } } }).where(eq(schema.mcpServers.id, id)).run();
    await expect(getAccessToken(getMcpServer(id)!)).rejects.toBeInstanceOf(McpAuthRequiredError);
    expect(getMcpServer(id)!.oauth!.tokens).toBeUndefined();
  });

  it("rejects a wrong PKCE verifier and records provider errors", async () => {
    const id = addOAuthServer("o2", { clientId: "my-client", clientSecret: "shh", scopes: "read" });
    const p = new URL(await startAuthorization(getMcpServer(id)!, REDIRECT)).searchParams;
    fake.challenge = "something-else";
    await expect(completeAuthorization(new URLSearchParams({ state: p.get("state")!, code: "good-code" }))).rejects.toThrow(/PKCE/);
    expect(fake.tokenCalls.at(-1)).toMatchObject({ client_id: "my-client", client_secret: "shh" });

    const p2 = new URL(await startAuthorization(getMcpServer(id)!, REDIRECT)).searchParams;
    await expect(completeAuthorization(new URLSearchParams({ state: p2.get("state")!, error: "access_denied" }))).rejects.toThrow(/access_denied/);
    expect(getMcpServer(id)!.lastError).toMatch(/access_denied/);
  });

  it("adds Google's offline-access parameters for accounts.google.com", async () => {
    const id = addOAuthServer("g", { clientId: "x.apps.googleusercontent.com", scopes: "https://www.googleapis.com/auth/gmail.readonly", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token" });
    const u = new URL(await startAuthorization(getMcpServer(id)!, REDIRECT));
    expect(u.host).toBe("accounts.google.com");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
  });

  it("keeps secrets on save and signs out when the client or scopes change", () => {
    const prev = { clientId: "c", clientSecret: "s", scopes: "a", tokens: { accessToken: "t" } };
    expect(mergeOAuth({ clientId: "c", clientSecret: SECRET_MASK, scopes: "a", authorizationUrl: "", tokenUrl: "" }, prev, false)).toEqual(prev);
    expect(mergeOAuth({ clientId: "c", scopes: "a", authorizationUrl: "", tokenUrl: "" }, prev, false).clientSecret).toBe("s");
    expect(mergeOAuth({ clientId: "c", clientSecret: SECRET_MASK, scopes: "a b", authorizationUrl: "", tokenUrl: "" }, prev, false).tokens).toBeUndefined();
    expect(mergeOAuth({ clientId: "c", clientSecret: "", scopes: "a", authorizationUrl: "", tokenUrl: "" }, prev, false).clientSecret).toBeUndefined();
    expect(mergeOAuth({ clientId: "c", clientSecret: SECRET_MASK, scopes: "a", authorizationUrl: "", tokenUrl: "" }, prev, true).tokens).toBeUndefined();
  });
});
