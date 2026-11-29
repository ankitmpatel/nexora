import { MCPAdapter, type Connection } from "@langchain/mcp-adapters";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { McpOAuth, McpServer } from "@/db/schema";
import { getAccessToken, McpAuthRequiredError, publicOAuth } from "./mcpOAuth";

/** Server names become tool-name prefixes, and providers only accept [A-Za-z0-9_-] in tool names. */
export const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const CONNECT_TIMEOUT_MS = 30_000;
const TOOL_TIMEOUT_MS = 120_000;

// One adapter per server, reused across runs so stdio servers aren't respawned for every call.
// Kept on globalThis so dev-server reloads don't orphan child processes.
type Entry = { sig: string; adapter: MCPAdapter };
const g = globalThis as unknown as { __mcpAdapters?: Map<string, Entry> };
const adapters = (g.__mcpAdapters ??= new Map());

/** stdio servers need PATH/HOME to find npx, uvx, docker…; the SDK drops them when env is given. */
const BASE_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TERM"];

function connectionFor(s: McpServer, accessToken?: string): Connection {
  if (s.transport === "http") {
    const headers = { ...s.headers, ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) };
    return {
      transport: "http",
      url: s.url,
      ...(Object.keys(headers).length ? { headers } : {}),
      // Runs are unattended, so don't advertise form elicitation: servers then avoid tools that need a human to approve.
      elicitation: false,
    } as Connection;
  }
  const env: Record<string, string> = {};
  for (const k of BASE_ENV_KEYS) if (process.env[k]) env[k] = process.env[k]!;
  return {
    transport: "stdio",
    command: s.command,
    args: s.args,
    env: { ...env, ...s.env },
    ...(s.cwd ? { cwd: s.cwd } : {}),
  } as Connection;
}

const signature = (s: McpServer, token?: string) => JSON.stringify([s.name, s.transport, s.command, s.args, s.env, s.cwd, s.url, s.headers, token]);

async function adapterFor(s: McpServer): Promise<MCPAdapter> {
  const token = s.transport === "http" && s.auth === "oauth" ? await getAccessToken(s) : undefined;
  const sig = signature(s, token);
  const cached = adapters.get(s.id);
  if (cached?.sig === sig) return cached.adapter;
  // A run may still be using tools from the old connection (e.g. after a token refresh), so close it later.
  if (cached) setTimeout(() => void cached.adapter.close().catch(() => {}), 120_000).unref?.();
  const adapter = new MCPAdapter({
    servers: { [s.name]: connectionFor(s, token) },
    prefixToolNameWithServerName: true,
    onConnectionError: "throw",
    defaultToolTimeout: TOOL_TIMEOUT_MS,
  });
  adapters.set(s.id, { sig, adapter });
  return adapter;
}

export async function closeMcpServer(id: string) {
  const cached = adapters.get(id);
  adapters.delete(id);
  await cached?.adapter.close().catch(() => {});
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms))),
  ]);
}

function describeError(s: McpServer, err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
  if (cause && !msg.includes(cause)) msg += `: ${cause}`;
  if (s.transport === "stdio" && /ENOENT/.test(msg)) msg += ` (is "${s.command}" installed and on PATH?)`;
  if (s.transport === "http" && /\b401\b|unauthorized|invalid_token/i.test(msg)) {
    msg += s.auth === "oauth" ? ". The sign-in may have expired or been revoked: click Connect on the MCP page." : ". The server needs authentication: enable OAuth or add an Authorization header.";
  }
  if (s.transport === "http" && /\b403\b|insufficient|PERMISSION_DENIED/i.test(msg)) msg += ". Check the granted scopes and that the API is enabled for your OAuth client's project.";
  return msg;
}

/**
 * Connect (or reuse the connection) and list a server's tools as LangChain tools.
 * Records the tool list or error on the server row for the UI.
 */
export async function loadServerTools(server: McpServer): Promise<StructuredToolInterface[]> {
  // Re-read: tokens may have been refreshed or replaced since the caller loaded the row.
  const s = getMcpServer(server.id) ?? server;
  try {
    const adapter = await adapterFor(s);
    const tools = await withTimeout(adapter.listTools(), CONNECT_TIMEOUT_MS, `Connecting to MCP server "${s.name}"`);
    db.update(schema.mcpServers)
      .set({ tools: tools.map((t) => ({ name: t.name, description: (t.description ?? "").slice(0, 500) })), lastError: null, checkedAt: Date.now() })
      .where(eq(schema.mcpServers.id, s.id))
      .run();
    return tools;
  } catch (err) {
    await closeMcpServer(s.id); // next attempt starts a fresh connection
    const message = err instanceof McpAuthRequiredError ? err.message : describeError(s, err);
    db.update(schema.mcpServers).set({ lastError: message, checkedAt: Date.now() }).where(eq(schema.mcpServers.id, s.id)).run();
    throw new Error(`MCP server "${s.name}": ${message}`);
  }
}

/** Tools for an Agent node: every tool from the chosen servers, optionally narrowed to `allow`. */
export async function mcpToolsFor(serverIds: string[], allow: string[] = []): Promise<StructuredToolInterface[]> {
  if (!serverIds.length) return [];
  const servers = db.select().from(schema.mcpServers).where(inArray(schema.mcpServers.id, serverIds)).all();
  const missing = serverIds.filter((id) => !servers.some((s) => s.id === id));
  if (missing.length) throw new Error(`MCP server not found (deleted?): ${missing.join(", ")}. Update the Agent node's MCP servers.`);
  const disabled = servers.filter((s) => !s.enabled);
  if (disabled.length) throw new Error(`MCP server "${disabled[0].name}" is disabled. Enable it on the MCP page or remove it from this node.`);

  const tools = (await Promise.all(servers.map(loadServerTools))).flat();
  if (!allow.length) return tools;
  const allowed = new Set(allow);
  const picked = tools.filter((t) => allowed.has(t.name));
  const unknown = allow.filter((n) => !tools.some((t) => t.name === n));
  if (unknown.length) throw new Error(`Unknown MCP tool(s): ${unknown.join(", ")}. Available: ${tools.map((t) => t.name).join(", ")}`);
  return picked;
}

// ---- Config CRUD helpers (API routes) ----

/** Env and header values often hold tokens: never send them back to the browser. */
export const SECRET_MASK = "••••••";

const maskValues = (m: Record<string, string>) => Object.fromEntries(Object.keys(m).map((k) => [k, SECRET_MASK]));

export function publicServer(s: McpServer) {
  return { ...s, env: maskValues(s.env), headers: maskValues(s.headers), oauth: publicOAuth(s.oauth) };
}
export type PublicMcpServer = ReturnType<typeof publicServer>;

/** A masked value coming back from the form means "keep what is stored". */
export function mergeSecrets(next: Record<string, string>, prev: Record<string, string>) {
  return Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v === SECRET_MASK ? (prev[k] ?? "") : v]));
}

/**
 * Stored OAuth config from form input. Keeps the stored secret unless replaced, and keeps tokens
 * only while the client, scopes, and endpoints are unchanged (otherwise the user must reconnect).
 */
export function mergeOAuth(
  input: { clientId: string; clientSecret?: string; scopes: string; authorizationUrl: string; tokenUrl: string } | undefined,
  prev: McpOAuth | null | undefined,
  urlChanged: boolean,
): McpOAuth {
  const i = input ?? { clientId: "", scopes: "", authorizationUrl: "", tokenUrl: "" };
  // A dynamically registered client has no user-entered ID; keep it while the form leaves the ID empty.
  const keepRegistered = Boolean(prev?.registered && !i.clientId && !urlChanged);
  const clientId = keepRegistered ? prev!.clientId : i.clientId.trim();
  const clientSecret = keepRegistered ? prev!.clientSecret : i.clientSecret === undefined || i.clientSecret === SECRET_MASK ? prev?.clientSecret : i.clientSecret || undefined;
  const next: McpOAuth = {
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    scopes: i.scopes.trim().replace(/[\s,]+/g, " "),
    ...(i.authorizationUrl ? { authorizationUrl: i.authorizationUrl } : {}),
    ...(i.tokenUrl ? { tokenUrl: i.tokenUrl } : {}),
    ...(keepRegistered ? { registered: true } : {}),
  };
  const same =
    prev && !urlChanged && prev.clientId === next.clientId && prev.clientSecret === next.clientSecret && prev.scopes === next.scopes && (prev.authorizationUrl ?? "") === (next.authorizationUrl ?? "") && (prev.tokenUrl ?? "") === (next.tokenUrl ?? "");
  if (same && prev.tokens) next.tokens = prev.tokens;
  return next;
}

export function listMcpServers() {
  return db.select().from(schema.mcpServers).orderBy(schema.mcpServers.name).all();
}

export function getMcpServer(id: string) {
  return db.select().from(schema.mcpServers).where(eq(schema.mcpServers.id, id)).get();
}

/**
 * Accepts the `mcpServers` JSON used by Claude Desktop / Claude Code / Cursor:
 * `{ "mcpServers": { "name": { "command", "args", "env", "cwd" } | { "url", "headers" } } }` or the bare map.
 */
export function parseMcpJson(json: unknown) {
  const root = (json && typeof json === "object" && "mcpServers" in json ? (json as { mcpServers: unknown }).mcpServers : json) as Record<string, unknown>;
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new Error('Expected {"mcpServers": {"name": {...}}}');
  return Object.entries(root).map(([name, raw]) => {
    const c = (raw ?? {}) as Record<string, unknown>;
    const strMap = (v: unknown) => Object.fromEntries(Object.entries((v as Record<string, unknown>) ?? {}).map(([k, x]) => [k, String(x)]));
    const url = typeof c.url === "string" ? c.url : typeof c.serverUrl === "string" ? c.serverUrl : undefined;
    if (url) {
      const oauth = c.oauth as { clientId?: string; clientSecret?: string; scopes?: string | string[] } | undefined;
      return {
        name,
        transport: "http" as const,
        url,
        headers: strMap(c.headers),
        ...(oauth
          ? { auth: "oauth" as const, oauth: { clientId: oauth.clientId ?? "", clientSecret: oauth.clientSecret ?? "", scopes: Array.isArray(oauth.scopes) ? oauth.scopes.join(" ") : (oauth.scopes ?? "") } }
          : {}),
      };
    }
    if (typeof c.command !== "string") throw new Error(`Server "${name}" needs a "command" or a "url"`);
    return {
      name,
      transport: "stdio" as const,
      command: c.command,
      args: Array.isArray(c.args) ? c.args.map(String) : [],
      env: strMap(c.env),
      cwd: typeof c.cwd === "string" ? c.cwd : "",
    };
  });
}
