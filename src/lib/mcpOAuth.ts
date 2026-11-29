import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { McpOAuth, McpServer } from "@/db/schema";

/**
 * OAuth 2.1 for HTTP MCP servers, following the MCP authorization spec:
 * protected resource metadata (RFC 9728) → authorization server metadata (RFC 8414 / OIDC),
 * authorization code + PKCE (S256), resource indicator (RFC 8707), refresh tokens, and dynamic
 * client registration (RFC 7591) when the server offers it and no client ID is configured.
 */

export class McpAuthRequiredError extends Error {}

const PENDING_TTL_MS = 15 * 60_000;
const REFRESH_SKEW_MS = 60_000;

interface Endpoints {
  authorizationUrl: string;
  tokenUrl: string;
  registrationUrl?: string;
  resource: string;
}

async function getJson(url: string): Promise<Record<string, unknown> | undefined> {
  try {
    const r = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return undefined;
    return (await r.json()) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

const trimSlash = (p: string) => p.replace(/\/+$/, "");

export async function discoverEndpoints(serverUrl: string, o: Pick<McpOAuth, "authorizationUrl" | "tokenUrl">): Promise<Endpoints> {
  const u = new URL(serverUrl);
  const path = trimSlash(u.pathname);
  const prm =
    (path ? await getJson(`${u.origin}/.well-known/oauth-protected-resource${path}`) : undefined) ?? (await getJson(`${u.origin}/.well-known/oauth-protected-resource`));
  const resource = typeof prm?.resource === "string" ? prm.resource : serverUrl;
  if (o.authorizationUrl && o.tokenUrl) return { authorizationUrl: o.authorizationUrl, tokenUrl: o.tokenUrl, resource };

  const servers = Array.isArray(prm?.authorization_servers) ? (prm.authorization_servers as string[]) : [];
  const issuer = new URL(servers[0] ?? u.origin);
  const ipath = trimSlash(issuer.pathname);
  const candidates = [
    `${issuer.origin}/.well-known/oauth-authorization-server${ipath}`,
    `${issuer.origin}/.well-known/openid-configuration${ipath}`,
    ...(ipath ? [`${issuer.origin}${ipath}/.well-known/openid-configuration`] : []),
  ];
  for (const c of candidates) {
    const meta = await getJson(c);
    if (typeof meta?.authorization_endpoint === "string" && typeof meta.token_endpoint === "string") {
      return {
        authorizationUrl: o.authorizationUrl || meta.authorization_endpoint,
        tokenUrl: o.tokenUrl || meta.token_endpoint,
        registrationUrl: typeof meta.registration_endpoint === "string" ? meta.registration_endpoint : undefined,
        resource,
      };
    }
  }
  throw new Error(`Couldn't discover OAuth endpoints for ${serverUrl}. Enter the authorization and token URLs under Advanced.`);
}

function save(id: string, oauth: McpOAuth, extra: Partial<typeof schema.mcpServers.$inferInsert> = {}) {
  db.update(schema.mcpServers).set({ oauth, ...extra }).where(eq(schema.mcpServers.id, id)).run();
}

const b64url = (buf: Buffer) => buf.toString("base64url");

/** Build the authorization URL the user opens in a browser. Stores state + PKCE verifier. */
export async function startAuthorization(s: McpServer, redirectUri: string): Promise<string> {
  if (s.transport !== "http" || s.auth !== "oauth" || !s.oauth) throw new Error("OAuth is only for HTTP servers with OAuth enabled");
  const o: McpOAuth = { ...s.oauth };
  const ep = await discoverEndpoints(s.url, o);

  if (!o.clientId) {
    if (!ep.registrationUrl) throw new Error("This server doesn't support automatic client registration. Create an OAuth client with its provider and enter the client ID.");
    const r = await fetch(ep.registrationUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        client_name: "AgentFlow",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(o.scopes ? { scope: o.scopes } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await r.json().catch(() => ({}))) as { client_id?: string; client_secret?: string; error_description?: string; error?: string };
    if (!r.ok || !body.client_id) throw new Error(`Client registration failed: ${body.error_description ?? body.error ?? r.status}`);
    o.clientId = body.client_id;
    o.clientSecret = body.client_secret;
    o.registered = true;
  }

  const state = b64url(crypto.randomBytes(24));
  const codeVerifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash("sha256").update(codeVerifier).digest());
  o.pending = { state, codeVerifier, redirectUri, tokenUrl: ep.tokenUrl, resource: ep.resource, createdAt: Date.now() };
  save(s.id, o);

  const url = new URL(ep.authorizationUrl);
  const params: Record<string, string> = {
    response_type: "code",
    client_id: o.clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: ep.resource,
    ...(o.scopes ? { scope: o.scopes } : {}),
  };
  // Google issues refresh tokens only for offline access, and only again after a fresh consent.
  if (new URL(ep.authorizationUrl).hostname === "accounts.google.com") Object.assign(params, { access_type: "offline", prompt: "consent" });
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

async function tokenRequest(tokenUrl: string, form: Record<string, string | undefined>) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) if (v) body.set(k, v);
  const r = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
  if (!r.ok || !json.access_token) {
    const err = new Error(json.error_description ?? json.error ?? `Token endpoint returned ${r.status}`);
    (err as Error & { oauthError?: string }).oauthError = json.error;
    throw err;
  }
  return json;
}

const toTokens = (t: Awaited<ReturnType<typeof tokenRequest>>, prev?: McpOAuth["tokens"]): NonNullable<McpOAuth["tokens"]> => ({
  accessToken: t.access_token!,
  refreshToken: t.refresh_token ?? prev?.refreshToken,
  expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
  scope: t.scope ?? prev?.scope,
});

/** Handle the redirect back from the authorization server. Returns the server that was connected. */
export async function completeAuthorization(params: URLSearchParams): Promise<McpServer> {
  const state = params.get("state");
  const server = state ? db.select().from(schema.mcpServers).where(eq(schema.mcpServers.auth, "oauth")).all().find((s) => s.oauth?.pending?.state === state) : undefined;
  if (!server?.oauth?.pending) throw new Error("This sign-in link is unknown or was already used. Start again with Connect on the MCP page.");
  const o = server.oauth;
  const pending = o.pending!;
  delete o.pending;
  if (Date.now() - pending.createdAt > PENDING_TTL_MS) {
    save(server.id, o);
    throw new Error("The sign-in took too long. Start again with Connect.");
  }
  const error = params.get("error");
  if (error) {
    const message = `Sign-in was not completed: ${params.get("error_description") ?? error}`;
    save(server.id, o, { lastError: message });
    throw new Error(message);
  }
  const code = params.get("code");
  if (!code) throw new Error("The authorization server did not return a code.");

  const t = await tokenRequest(pending.tokenUrl, {
    grant_type: "authorization_code",
    code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.codeVerifier,
    client_id: o.clientId,
    client_secret: o.clientSecret,
    resource: pending.resource,
  });
  o.tokens = toTokens(t);
  save(server.id, o, { lastError: null });
  return db.select().from(schema.mcpServers).where(eq(schema.mcpServers.id, server.id)).get()!;
}

// Concurrent runs share one refresh per server instead of racing (and invalidating each other's tokens).
const g = globalThis as unknown as { __mcpRefresh?: Map<string, Promise<string>> };
const refreshing = (g.__mcpRefresh ??= new Map());

/** A valid access token for the server, refreshing it if it is about to expire. */
export async function getAccessToken(s: McpServer): Promise<string> {
  const t = s.oauth?.tokens;
  if (!t?.accessToken) throw new McpAuthRequiredError("Not signed in. Click Connect on the MCP page.");
  if (!t.expiresAt || t.expiresAt - REFRESH_SKEW_MS > Date.now()) return t.accessToken;
  if (!t.refreshToken) throw new McpAuthRequiredError("The sign-in expired. Click Connect on the MCP page.");

  const running = refreshing.get(s.id);
  if (running) return running;
  const p = (async () => {
    const o = { ...s.oauth! };
    try {
      const ep = await discoverEndpoints(s.url, o);
      const r = await tokenRequest(ep.tokenUrl, { grant_type: "refresh_token", refresh_token: t.refreshToken, client_id: o.clientId, client_secret: o.clientSecret, resource: ep.resource });
      o.tokens = toTokens(r, t);
      save(s.id, o);
      return o.tokens.accessToken;
    } catch (e) {
      if ((e as { oauthError?: string }).oauthError === "invalid_grant") {
        delete o.tokens;
        save(s.id, o);
        throw new McpAuthRequiredError("Access was revoked or expired. Click Connect on the MCP page.");
      }
      throw e;
    } finally {
      refreshing.delete(s.id);
    }
  })();
  refreshing.set(s.id, p);
  return p;
}

export function disconnect(s: McpServer) {
  if (!s.oauth) return;
  const o = { ...s.oauth };
  delete o.tokens;
  delete o.pending;
  save(s.id, o);
}

/** OAuth fields safe for the browser. */
export function publicOAuth(o: McpOAuth | null | undefined) {
  if (!o) return null;
  return {
    clientId: o.registered ? "" : o.clientId,
    registered: Boolean(o.registered),
    hasClientSecret: Boolean(o.clientSecret) && !o.registered,
    scopes: o.scopes,
    authorizationUrl: o.authorizationUrl ?? "",
    tokenUrl: o.tokenUrl ?? "",
    connected: Boolean(o.tokens?.accessToken),
    canRefresh: Boolean(o.tokens?.refreshToken),
    expiresAt: o.tokens?.expiresAt ?? null,
    grantedScopes: o.tokens?.scope ?? null,
  };
}
