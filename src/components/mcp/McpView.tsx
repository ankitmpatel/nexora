"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Copy, HardDrive, KeyRound, Loader2, LogIn, LogOut, Mail, Pencil, Plug, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { Badge, Button, Card, EmptyState, Input, Label, Modal, Select, Textarea, api, cn } from "@/components/ui";
import type { PublicMcpServer } from "@/lib/mcp";
import { TimeAgo } from "@/components/Time";

const MASK = "••••••";
const CALLBACK_PATH = "/api/mcp/oauth/callback";

/**
 * Google's official Workspace MCP servers. Each offers /mcp/v1 (needs a client that shows approval
 * prompts) and /mcp/v1self (for clients without them); agents here run unattended, so presets use v1self.
 */
const GOOGLE_PRESETS = {
  gmail: {
    label: "Gmail",
    name: "gmail",
    host: "https://gmailmcp.googleapis.com/",
    url: "https://gmailmcp.googleapis.com/mcp/v1self",
    apis: "Gmail API",
    mcpApi: "Gmail MCP API",
    scopes: [
      { scope: "https://www.googleapis.com/auth/gmail.readonly", label: "Read mail and labels", default: true },
      { scope: "https://www.googleapis.com/auth/gmail.compose", label: "Create and edit drafts", default: true },
      { scope: "https://www.googleapis.com/auth/gmail.modify", label: "Label, archive, trash, mark spam" },
      { scope: "https://www.googleapis.com/auth/gmail.settings.basic", label: "Create filters" },
    ],
    v1Warning: "/mcp/v1 adds send, reply and forward, which ask a person to approve each action.",
  },
  drive: {
    label: "Google Drive",
    name: "gdrive",
    host: "https://drivemcp.googleapis.com/",
    url: "https://drivemcp.googleapis.com/mcp/v1self",
    apis: "Google Drive API",
    mcpApi: "Drive MCP API",
    scopes: [
      { scope: "https://www.googleapis.com/auth/drive.readonly", label: "Search and read all files", default: true },
      { scope: "https://www.googleapis.com/auth/drive.file", label: "Create and edit files the agent creates or opens" },
    ],
    v1Warning: "/mcp/v1 adds sharing, comments and access requests, which ask a person to approve each action.",
  },
} as const;
type GooglePreset = keyof typeof GOOGLE_PRESETS;
const presetForUrl = (url: string) => Object.values(GOOGLE_PRESETS).find((p) => url.startsWith(p.host));

/** Split a command line into argv, honoring "double" and 'single' quotes. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started || cur) out.push(cur);
      cur = "";
      started = false;
    } else cur += ch;
  }
  if (started || cur) out.push(cur);
  return out;
}

const quoteArg = (a: string) => (a === "" || /[\s"']/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

const parseLines = (text: string, sep: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf(sep);
        return i < 0 ? [l, ""] : [l.slice(0, i).trim(), l.slice(i + sep.length).trim()];
      })
      .filter(([k]) => k),
  );
const toLines = (m: Record<string, string>, sep: string) =>
  Object.entries(m)
    .map(([k, v]) => `${k}${sep}${v}`)
    .join("\n");

interface FormState {
  name: string;
  transport: "stdio" | "http";
  commandLine: string;
  env: string;
  cwd: string;
  url: string;
  headers: string;
  auth: "none" | "oauth";
  clientId: string;
  clientSecret: string;
  scopes: string;
  authorizationUrl: string;
  tokenUrl: string;
}

const emptyForm: FormState = { name: "", transport: "stdio", commandLine: "", env: "", cwd: "", url: "", headers: "", auth: "none", clientId: "", clientSecret: "", scopes: "", authorizationUrl: "", tokenUrl: "" };

function toForm(s: PublicMcpServer): FormState {
  return {
    name: s.name,
    transport: s.transport,
    commandLine: [s.command, ...s.args].filter((x, i) => i > 0 || x).map(quoteArg).join(" "),
    env: toLines(s.env, "="),
    cwd: s.cwd,
    url: s.url,
    headers: toLines(s.headers, ": "),
    auth: s.auth,
    clientId: s.oauth?.clientId ?? "",
    clientSecret: s.oauth?.hasClientSecret ? MASK : "",
    scopes: s.oauth?.scopes ?? "",
    authorizationUrl: s.oauth?.authorizationUrl ?? "",
    tokenUrl: s.oauth?.tokenUrl ?? "",
  };
}

/** The saved server, minus read-only fields, for PUT. OAuth secrets stay on the server. */
function toInput(s: PublicMcpServer) {
  return {
    name: s.name,
    transport: s.transport,
    command: s.command,
    args: s.args,
    env: s.env,
    cwd: s.cwd,
    url: s.url,
    headers: s.headers,
    auth: s.auth,
    oauth: s.oauth ? { clientId: s.oauth.clientId, scopes: s.oauth.scopes, authorizationUrl: s.oauth.authorizationUrl, tokenUrl: s.oauth.tokenUrl } : undefined,
    enabled: s.enabled,
  };
}

/** `canManage` (admins): add, edit, import, sign in. Members can see servers and test them. */
export function McpView({ initial, canManage }: { initial: PublicMcpServer[]; canManage: boolean }) {
  const [servers, setServers] = useState(initial);
  const [editing, setEditing] = useState<PublicMcpServer | "new" | GooglePreset | null>(null);
  const [importing, setImporting] = useState(false);
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    const all = await api<PublicMcpServer[]>("/api/mcp");
    setServers(all);
    return all;
  };
  const replace = (s: PublicMcpServer) => setServers((all) => (all.some((x) => x.id === s.id) ? all.map((x) => (x.id === s.id ? s : x)) : [...all, s].sort((a, b) => a.name.localeCompare(b.name))));

  const test = async (id: string) => {
    setTesting((t) => ({ ...t, [id]: true }));
    try {
      replace((await api<{ server: PublicMcpServer }>(`/api/mcp/${id}/test`, { method: "POST" })).server);
    } finally {
      setTesting((t) => ({ ...t, [id]: false }));
    }
  };

  // The OAuth callback page reports back from its popup window.
  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.data?.type !== "mcp-oauth") return;
      const all = await refresh();
      const s = all.find((x) => x.id === e.data.serverId);
      setNotice(e.data.ok ? { ok: true, text: `Connected ${s?.name ?? "server"}${s?.tools ? ` · ${s.tools.length} tools` : ""}.` } : { ok: false, text: s?.lastError ?? "Sign-in failed." });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const connect = async (s: PublicMcpServer) => {
    setNotice(null);
    // Open the window synchronously (inside the click) so popup blockers allow it, then point it at the provider.
    const popup = window.open("about:blank", `mcp-oauth-${s.id}`, "popup,width=520,height=720");
    try {
      const { url } = await api<{ url: string }>(`/api/mcp/${s.id}/oauth`, { method: "POST" });
      if (popup) popup.location.href = url;
      else window.location.assign(url);
    } catch (e) {
      popup?.close();
      setNotice({ ok: false, text: (e as Error).message });
    }
  };

  const disconnect = async (s: PublicMcpServer) => {
    replace(await api<PublicMcpServer>(`/api/mcp/${s.id}/oauth`, { method: "DELETE" }));
  };

  const toggle = async (s: PublicMcpServer) => {
    replace(await api<PublicMcpServer>(`/api/mcp/${s.id}`, { method: "PUT", json: { ...toInput(s), enabled: !s.enabled } }));
  };

  const remove = async (s: PublicMcpServer) => {
    if (!confirm(`Delete MCP server "${s.name}"? Agent nodes using it will fail until you update them.`)) return;
    await api(`/api/mcp/${s.id}`, { method: "DELETE" });
    setServers((all) => all.filter((x) => x.id !== s.id));
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 px-6 py-6">
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => setEditing("new")}>
            <Plus size={14} /> Add MCP server
          </Button>
          <Button onClick={() => setEditing("gmail")}>
            <Mail size={14} /> Add Gmail (Google)
          </Button>
          <Button onClick={() => setEditing("drive")}>
            <HardDrive size={14} /> Add Google Drive
          </Button>
          <Button onClick={() => setImporting(true)}>
            <Upload size={14} /> Import JSON
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted">Only admins can add, change or sign in to MCP servers, because stdio servers run commands on this machine. You can use these servers in Agent nodes and test them.</p>
      )}

      {notice && <div className={cn("rounded-md px-3 py-2 text-sm", notice.ok ? "bg-success/10 text-success" : "bg-danger/10 text-danger")}>{notice.text}</div>}

      {servers.length === 0 && (
        <EmptyState icon={<Plug size={22} />} title="No MCP servers yet">
          {canManage ? (
            <>
              Add a server by command (stdio) or URL (HTTP), or paste the <code className="font-mono">mcpServers</code> JSON from Claude Desktop, Claude Code, or Cursor. Then pick it in an Agent node.
            </>
          ) : (
            "Ask an admin to add one."
          )}
        </EmptyState>
      )}

      {servers.map((s) => (
        <ServerCard
          key={s.id}
          server={s}
          testing={!!testing[s.id]}
          canManage={canManage}
          onTest={() => test(s.id)}
          onEdit={() => setEditing(s)}
          onToggle={() => toggle(s)}
          onDelete={() => remove(s)}
          onConnect={() => connect(s)}
          onDisconnect={() => disconnect(s)}
        />
      ))}

      {editing && (
        <ServerModal
          server={typeof editing === "string" ? null : editing}
          preset={editing === "gmail" || editing === "drive" ? editing : undefined}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            setEditing(null);
            replace(s);
            if (s.auth === "oauth" && !s.oauth?.connected) setNotice({ ok: true, text: `Saved ${s.name}. Click Connect to sign in.` });
            else void test(s.id);
          }}
        />
      )}
      {importing && (
        <ImportModal
          onClose={() => setImporting(false)}
          onImported={async (names) => {
            setImporting(false);
            const all = await refresh();
            for (const s of all) if (names.includes(s.name) && s.auth !== "oauth") void test(s.id);
          }}
        />
      )}
    </div>
  );
}

function ServerCard({
  server: s,
  testing,
  canManage,
  onTest,
  onEdit,
  onToggle,
  onDelete,
  onConnect,
  onDisconnect,
}: {
  server: PublicMcpServer;
  testing: boolean;
  canManage: boolean;
  onTest: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  const tools = s.tools ?? [];
  const target = s.transport === "http" ? s.url : [s.command, ...s.args].map(quoteArg).join(" ");
  const oauth = s.auth === "oauth" ? s.oauth : null;
  const needsSignIn = Boolean(oauth && !oauth.connected);
  return (
    <Card className={cn("p-4", !s.enabled && "opacity-60")}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{s.name}</span>
            <Badge>{s.transport}</Badge>
            {oauth && (
              <Badge tone={oauth.connected ? "success" : "warning"}>
                <KeyRound size={11} /> {oauth.connected ? "signed in" : "not signed in"}
              </Badge>
            )}
            {!s.enabled && <Badge>disabled</Badge>}
            {testing ? (
              <Badge tone="accent">
                <Loader2 size={11} className="animate-spin" /> connecting
              </Badge>
            ) : s.lastError ? (
              <Badge tone="danger">
                <AlertTriangle size={11} /> error
              </Badge>
            ) : s.checkedAt && !needsSignIn ? (
              <Badge tone="success">
                <CheckCircle2 size={11} /> {tools.length} tools
              </Badge>
            ) : needsSignIn ? null : (
              <Badge>not checked</Badge>
            )}
          </div>
          <div className="mt-1 truncate font-mono text-xs text-muted" title={target}>
            {target}
          </div>
          {oauth?.connected && oauth.grantedScopes && (
            <div className="mt-1 truncate text-[11px] text-muted" title={oauth.grantedScopes}>
              Granted: {oauth.grantedScopes.split(" ").map((x) => x.replace("https://www.googleapis.com/auth/", "")).join(", ")}
              {!oauth.canRefresh && " · no refresh token, so you'll need to reconnect when it expires"}
            </div>
          )}
          {s.lastError && !testing && <div className="mt-2 rounded-md bg-danger/10 px-2.5 py-1.5 text-xs text-danger">{s.lastError}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canManage &&
            oauth &&
            (oauth.connected ? (
              <Button size="sm" variant="ghost" onClick={onDisconnect} title="Forget the stored tokens">
                <LogOut size={13} /> Sign out
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={onConnect} disabled={!s.enabled}>
                <LogIn size={13} /> Connect
              </Button>
            ))}
          <Button size="sm" onClick={onTest} disabled={testing || !s.enabled || needsSignIn}>
            <RefreshCw size={13} /> Test
          </Button>
          {canManage && (
            <>
              <Button size="sm" variant="ghost" onClick={onToggle}>
                {s.enabled ? "Disable" : "Enable"}
              </Button>
              <button onClick={onEdit} className="rounded p-1.5 text-muted hover:bg-surface-2 hover:text-fg" aria-label={`Edit ${s.name}`}>
                <Pencil size={14} />
              </button>
              <button onClick={onDelete} className="rounded p-1.5 text-muted hover:bg-surface-2 hover:text-danger" aria-label={`Delete ${s.name}`}>
                <Trash2 size={14} />
              </button>
            </>
          )}
        </div>
      </div>
      {tools.length > 0 && (
        <div className="mt-3 border-t border-border pt-2">
          <button className="flex items-center gap-1 text-xs font-medium text-muted hover:text-fg" onClick={() => setOpen((o) => !o)}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Tools
            {s.checkedAt && (
              <span>
                {" · checked "}
                <TimeAgo ts={s.checkedAt} />
              </span>
            )}
          </button>
          {open && (
            <ul className="mt-2 space-y-1.5">
              {tools.map((t) => (
                <li key={t.name} className="text-xs">
                  <span className="font-mono font-medium">{t.name}</span>
                  {t.description && <span className="text-muted"> · {t.description}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-1.5">
      <Input readOnly className="font-mono text-xs" value={value} onFocus={(e) => e.target.select()} />
      <Button
        size="sm"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        <Copy size={13} /> {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

function ServerModal({ server, preset, onClose, onSaved }: { server: PublicMcpServer | null; preset?: GooglePreset; onClose: () => void; onSaved: (s: PublicMcpServer) => void }) {
  const [f, setF] = useState<FormState>(() => {
    if (server) return toForm(server);
    if (preset) {
      const p = GOOGLE_PRESETS[preset];
      const scopes = p.scopes.filter((s) => "default" in s && s.default).map((s) => s.scope).join(" ");
      return { ...emptyForm, name: p.name, transport: "http", url: p.url, auth: "oauth", scopes };
    }
    return emptyForm;
  });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(Boolean(f.authorizationUrl || f.tokenUrl));
  const set = (patch: Partial<FormState>) => setF((x) => ({ ...x, ...patch }));
  const google = f.transport === "http" ? presetForUrl(f.url) : undefined;
  const intro = preset && !server ? GOOGLE_PRESETS[preset] : undefined;
  const redirectUri = typeof window === "undefined" ? CALLBACK_PATH : `${window.location.origin}${CALLBACK_PATH}`;
  const scopeSet = new Set(f.scopes.split(/\s+/).filter(Boolean));
  const toggleScope = (scope: string, on: boolean) => {
    const next = new Set(scopeSet);
    if (on) next.add(scope);
    else next.delete(scope);
    set({ scopes: [...next].join(" ") });
  };

  const save = async () => {
    setBusy(true);
    setErr("");
    const [command = "", ...args] = splitCommand(f.commandLine);
    const http = f.transport === "http";
    const body = {
      name: f.name.trim(),
      transport: f.transport,
      command: http ? "" : command,
      args: http ? [] : args,
      env: http ? {} : parseLines(f.env, "="),
      cwd: http ? "" : f.cwd.trim(),
      url: http ? f.url.trim() : "",
      headers: http ? parseLines(f.headers, ":") : {},
      auth: http ? f.auth : "none",
      oauth:
        http && f.auth === "oauth"
          ? { clientId: f.clientId.trim(), clientSecret: f.clientSecret, scopes: f.scopes, authorizationUrl: f.authorizationUrl.trim(), tokenUrl: f.tokenUrl.trim() }
          : undefined,
      enabled: server?.enabled ?? true,
    };
    try {
      onSaved(await api<PublicMcpServer>(server ? `/api/mcp/${server.id}` : "/api/mcp", { method: server ? "PUT" : "POST", json: body }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={server ? `Edit ${server.name}` : intro ? `Add ${intro.label} (Google's official MCP server)` : "Add MCP server"}
      footer={
        <Button variant="primary" onClick={save} disabled={busy || !f.name.trim()}>
          {busy ? "Saving…" : f.auth === "oauth" && f.transport === "http" ? "Save" : "Save & connect"}
        </Button>
      }
    >
      <div className="space-y-3">
        {intro && (
          <div className="space-y-1.5 rounded-md border border-border bg-surface-2 p-3 text-xs leading-relaxed">
            <div className="font-semibold">One-time setup in Google Cloud Console</div>
            <ol className="list-decimal space-y-1 pl-4">
              <li>
                Enable the <b>{intro.apis}</b> and the <b>{intro.mcpApi}</b> in a project.
              </li>
              <li>
                In <b>Google Auth Platform → Clients</b>, create a <b>Web application</b> client, tick <b>&quot;Use this client for an AI-powered agent&quot;</b>, and add the redirect URI below.
              </li>
              <li>If the app is in Testing, add your Google account as a test user under Audience.</li>
              <li>Paste the client ID and secret here, save, then click Connect on the card.</li>
            </ol>
          </div>
        )}
        <div className="grid grid-cols-[1fr_160px] gap-2">
          <div>
            <Label hint="Prefixes its tool names">Name</Label>
            <Input autoFocus className="font-mono" placeholder="github" value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div>
            <Label>Transport</Label>
            <Select value={f.transport} onChange={(e) => set({ transport: e.target.value as FormState["transport"] })}>
              <option value="stdio">stdio (command)</option>
              <option value="http">HTTP (URL)</option>
            </Select>
          </div>
        </div>
        {f.transport === "stdio" ? (
          <>
            <div>
              <Label hint="Runs on this machine">Command</Label>
              <Input className="font-mono text-xs" placeholder="npx -y @modelcontextprotocol/server-filesystem /Users/me/notes" value={f.commandLine} onChange={(e) => set({ commandLine: e.target.value })} />
            </div>
            <div>
              <Label hint="One KEY=value per line">Environment variables</Label>
              <Textarea rows={3} className="font-mono text-xs" placeholder="GITHUB_TOKEN=ghp_…" value={f.env} onChange={(e) => set({ env: e.target.value })} />
            </div>
            <div>
              <Label hint="Optional">Working directory</Label>
              <Input className="font-mono text-xs" value={f.cwd} onChange={(e) => set({ cwd: e.target.value })} />
            </div>
          </>
        ) : (
          <>
            <div>
              <Label hint="Streamable HTTP, falls back to SSE">URL</Label>
              <Input className="font-mono text-xs" placeholder="https://example.com/mcp" value={f.url} onChange={(e) => set({ url: e.target.value })} />
              {google && f.url.endsWith("/mcp/v1") && (
                <p className="mt-1 text-[11px] text-warning">
                  {google.v1Warning} Agents here run unattended, so those calls will be refused. /mcp/v1self is the recommended endpoint.
                </p>
              )}
            </div>
            <div>
              <Label>Authentication</Label>
              <Select value={f.auth} onChange={(e) => set({ auth: e.target.value as FormState["auth"] })}>
                <option value="none">None / static headers</option>
                <option value="oauth">OAuth (sign in with the provider)</option>
              </Select>
            </div>
            {f.auth === "oauth" && (
              <div className="space-y-3 rounded-md border border-border p-3">
                <div>
                  <Label hint="Register this with your OAuth client">Redirect URI</Label>
                  <CopyField value={redirectUri} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label hint={google ? "Required" : "Empty = register automatically, if supported"}>Client ID</Label>
                    <Input className="font-mono text-xs" placeholder={server?.oauth?.registered ? "(registered automatically)" : "1234….apps.googleusercontent.com"} value={f.clientId} onChange={(e) => set({ clientId: e.target.value })} />
                  </div>
                  <div>
                    <Label hint="If your client has one">Client secret</Label>
                    <Input type="password" autoComplete="off" className="font-mono text-xs" value={f.clientSecret} onChange={(e) => set({ clientSecret: e.target.value })} />
                  </div>
                </div>
                {google ? (
                  <div>
                    <Label hint="Ask only for what the agent needs">{google.label} access</Label>
                    <div className="space-y-1">
                      {google.scopes.map((g) => (
                        <label key={g.scope} className="flex cursor-pointer items-center gap-2 text-sm">
                          <input type="checkbox" className="accent-[var(--accent)]" checked={scopeSet.has(g.scope)} onChange={(e) => toggleScope(g.scope, e.target.checked)} />
                          {g.label}
                          <span className="font-mono text-[11px] text-muted">{g.scope.replace("https://www.googleapis.com/auth/", "")}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div>
                    <Label hint="Space-separated; empty = server default">Scopes</Label>
                    <Input className="font-mono text-xs" value={f.scopes} onChange={(e) => set({ scopes: e.target.value })} />
                  </div>
                )}
                <button type="button" className="flex items-center gap-1 text-xs text-muted hover:text-fg" onClick={() => setAdvanced((a) => !a)}>
                  {advanced ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Advanced: endpoints (found automatically when left empty)
                </button>
                {advanced && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label>Authorization URL</Label>
                      <Input className="font-mono text-xs" value={f.authorizationUrl} onChange={(e) => set({ authorizationUrl: e.target.value })} />
                    </div>
                    <div>
                      <Label>Token URL</Label>
                      <Input className="font-mono text-xs" value={f.tokenUrl} onChange={(e) => set({ tokenUrl: e.target.value })} />
                    </div>
                  </div>
                )}
                {server?.oauth?.connected && <p className="text-[11px] text-muted">Changing the client, scopes, or endpoints signs you out; you&apos;ll need to Connect again.</p>}
              </div>
            )}
            <div>
              <Label hint="One Name: value per line">Headers</Label>
              <Textarea rows={2} className="font-mono text-xs" placeholder={f.auth === "oauth" ? "Optional extra headers" : "Authorization: Bearer …"} value={f.headers} onChange={(e) => set({ headers: e.target.value })} />
            </div>
          </>
        )}
        {server && (f.env.includes(MASK) || f.headers.includes(MASK) || f.clientSecret === MASK) && <p className="text-xs text-muted">Values shown as {MASK} are stored and kept unless you replace them.</p>}
        {err && <p className="text-sm text-danger">{err}</p>}
      </div>
    </Modal>
  );
}

function ImportModal({ onClose, onImported }: { onClose: () => void; onImported: (created: string[]) => void }) {
  const [json, setJson] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ created: string[]; skipped: string[] }>("/api/mcp/import", { method: "POST", json: { json } });
      if (r.skipped.length) alert(`Imported: ${r.created.join(", ") || "none"}\nSkipped (name exists): ${r.skipped.join(", ")}`);
      onImported(r.created);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="Import MCP servers"
      footer={
        <Button variant="primary" onClick={submit} disabled={busy || !json.trim()}>
          Import
        </Button>
      }
    >
      <div className="space-y-2">
        <p className="text-xs text-muted">
          Paste the <code className="font-mono">mcpServers</code> block from Claude Desktop (<code className="font-mono">claude_desktop_config.json</code>), Claude Code (<code className="font-mono">.mcp.json</code>), Cursor, or Antigravity. Servers whose name already exists are skipped.
        </p>
        <Textarea
          rows={12}
          className="font-mono text-xs"
          placeholder={'{\n  "mcpServers": {\n    "filesystem": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/notes"]\n    }\n  }\n}'}
          value={json}
          onChange={(e) => setJson(e.target.value)}
        />
        {err && <p className="text-sm text-danger">{err}</p>}
      </div>
    </Modal>
  );
}
