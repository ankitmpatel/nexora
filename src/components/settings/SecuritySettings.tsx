"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Link2, Mail, Monitor, Plus, Trash2 } from "lucide-react";
import type { PublicUser } from "@/lib/auth/users";
import type { AuthConfigKey } from "@/lib/auth/config";
import { PasswordInput } from "@/components/auth/forms";
import { ApiKeysCard, type KeyWorkflow } from "./ApiKeysCard";
import { CopyField } from "./CopyField";
import type { PublicApiKey } from "@/lib/auth/apiKeys";
import { Badge, Button, Card, Input, Label, Modal, Select, Toggle, api } from "@/components/ui";
import { TimeAgo } from "@/components/Time";

type AuthConfig = Record<AuthConfigKey, { value: string; isSet: boolean; fromEnv: boolean }>;

/** Inline "Saved" / error line under a form. */
function useStatus() {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<string | void>) => {
    setStatus(null);
    try {
      const text = await fn();
      setStatus({ ok: true, text: text || "Saved" });
      setTimeout(() => setStatus((s) => (s?.ok ? null : s)), 2500);
      return true;
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
      return false;
    }
  };
  const view = status && <span className={status.ok ? "text-xs text-success" : "text-xs text-danger"}>{status.text}</span>;
  return { run, view, clear: () => setStatus(null) };
}

const Sub = ({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) => (
  <div className="mb-3 flex items-start justify-between gap-3">
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children && <p className="text-xs text-muted">{children}</p>}
    </div>
    {actions && <div className="shrink-0 whitespace-nowrap">{actions}</div>}
  </div>
);

function describeAgent(ua: string) {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : ua.split(" ")[0];
  const os = /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

// ---------------------------------------------------------------------------------------------

function ProfileCard({ me, onChange }: { me: PublicUser; onChange: (u: PublicUser) => void }) {
  const [name, setName] = useState(me.name);
  const [email, setEmail] = useState(me.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const s = useStatus();
  const emailChanged = email.trim().toLowerCase() !== me.email;
  const dirty = name.trim() !== me.name || emailChanged;

  const save = () =>
    s.run(async () => {
      const { user } = await api<{ user: PublicUser }>("/api/auth/me", { method: "PATCH", json: { name, email, currentPassword: emailChanged ? currentPassword : undefined } });
      onChange(user);
      setCurrentPassword("");
    });

  return (
    <Card className="p-4">
      <Sub title="Profile" actions={<Badge tone={me.role === "admin" ? "accent" : "neutral"}>{me.role}</Badge>} />
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Name</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </div>
        <div>
          <Label>Email</Label>
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </div>
        {emailChanged && (
          <div className="col-span-2">
            <Label hint="Required to change your email">Current password</Label>
            <PasswordInput value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
          </div>
        )}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button size="sm" variant="primary" disabled={!dirty || !name.trim()} onClick={save}>
          Save profile
        </Button>
        {s.view}
      </div>
    </Card>
  );
}

function PasswordCard({ minLength, onChanged }: { minLength: number; onChanged: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const s = useStatus();
  const save = () =>
    s.run(async () => {
      if (next !== confirm) throw new Error("The new passwords don't match.");
      await api("/api/auth/password", { method: "POST", json: { currentPassword: current, newPassword: next } });
      setCurrent("");
      setNext("");
      setConfirm("");
      onChanged();
      return "Password changed. Your other sessions were signed out.";
    });
  return (
    <Card className="p-4">
      <Sub title="Password">Changing it signs you out on every other device.</Sub>
      <form
        className="grid grid-cols-3 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div>
          <Label>Current password</Label>
          <PasswordInput value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </div>
        <div>
          <Label hint={`${minLength}+ chars`}>New password</Label>
          <PasswordInput value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </div>
        <div>
          <Label>Confirm new password</Label>
          <PasswordInput value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        </div>
        <div className="col-span-3 flex items-center gap-3">
          <Button size="sm" variant="primary" type="submit" disabled={!current || !next || !confirm}>
            Change password
          </Button>
          {s.view}
        </div>
      </form>
    </Card>
  );
}

interface SessionInfo {
  current: boolean;
  userAgent: string;
  createdAt: number;
  lastSeenAt: number;
}

function SessionsCard({ reloadKey }: { reloadKey: number }) {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const s = useStatus();
  const load = () => api<{ sessions: SessionInfo[] }>("/api/auth/sessions").then((r) => setSessions(r.sessions), () => setSessions([]));
  useEffect(() => {
    load();
  }, [reloadKey]);
  const others = sessions?.filter((x) => !x.current).length ?? 0;
  return (
    <Card className="p-4">
      <Sub
        title="Sessions"
        actions={
          <Button
            size="sm"
            disabled={!others}
            onClick={() =>
              s.run(async () => {
                const { revoked } = await api<{ revoked: number }>("/api/auth/sessions", { method: "DELETE" });
                await load();
                return `Signed out ${revoked} other session${revoked === 1 ? "" : "s"}`;
              })
            }
          >
            Sign out other sessions
          </Button>
        }
      >
        Browsers where you&apos;re signed in.
      </Sub>
      <ul className="divide-y divide-border text-sm">
        {sessions?.map((x, i) => (
          <li key={i} className="flex items-center gap-2 py-2">
            <Monitor size={14} className="text-muted" />
            <span>{describeAgent(x.userAgent)}</span>
            {x.current && <Badge tone="success">this browser</Badge>}
            <span className="ml-auto text-xs text-muted">
              active <TimeAgo ts={x.lastSeenAt} /> · signed in <TimeAgo ts={x.createdAt} />
            </span>
          </li>
        ))}
      </ul>
      {s.view && <div className="mt-2">{s.view}</div>}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------


function AddUserModal({ open, onClose, onAdded, minLength }: { open: boolean; onClose: () => void; onAdded: (u: PublicUser) => void; minLength: number }) {
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "member" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const generate = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    setForm((f) => ({ ...f, password: btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, "").slice(0, 16) }));
  };
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const { user } = await api<{ user: PublicUser }>("/api/auth/users", { method: "POST", json: form });
      onAdded(user);
      setForm({ name: "", email: "", password: "", role: "member" });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add user"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !form.name.trim() || !form.email.trim() || !form.password} onClick={submit}>
            Add user
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Name</Label>
            <Input autoFocus value={form.name} onChange={set("name")} />
          </div>
          <div>
            <Label>Role</Label>
            <Select value={form.role} onChange={set("role")}>
              <option value="member">Member: uses the app</option>
              <option value="admin">Admin: also manages users and security</option>
            </Select>
          </div>
        </div>
        <div>
          <Label>Email</Label>
          <Input type="email" autoComplete="off" value={form.email} onChange={set("email")} />
        </div>
        <div>
          <Label
            hint={
              <button type="button" className="text-accent-ink hover:underline" onClick={generate}>
                Generate
              </button>
            }
          >
            Initial password ({minLength}+ characters)
          </Label>
          <PasswordInput autoComplete="new-password" value={form.password} onChange={set("password")} />
          <p className="mt-1 text-xs text-muted">Share it with them; they can change it in Settings → Account.</p>
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

function UsersCard({ me, initial, minLength, emailConfigured }: { me: PublicUser; initial: PublicUser[]; minLength: number; emailConfigured: boolean }) {
  const [users, setUsers] = useState(initial);
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [resetLink, setResetLink] = useState<{ email: string; link: string } | null>(null);
  const s = useStatus();

  const patch = (id: string, body: Partial<PublicUser>) =>
    s.run(async () => {
      const { user } = await api<{ user: PublicUser }>(`/api/auth/users/${id}`, { method: "PATCH", json: body });
      setUsers((us) => us.map((u) => (u.id === id ? user : u)));
    });

  return (
    <Card className="p-4">
      <Sub
        title="Users"
        actions={
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus size={14} /> Add user
          </Button>
        }
      >
        Everyone shares the same agents, workflows and settings. Only admins can manage users and this page&apos;s sign-in settings.
      </Sub>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr className="border-b border-border">
            <th className="py-1.5 font-medium">User</th>
            <th className="py-1.5 font-medium">Role</th>
            <th className="py-1.5 font-medium">Last sign-in</th>
            <th />
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {users.map((u) => (
            <tr key={u.id}>
              <td className="py-2">
                <div className="font-medium">
                  {u.name || "—"} {u.id === me.id && <span className="text-xs font-normal text-muted">(you)</span>}
                </div>
                <div className="text-xs text-muted">{u.email}</div>
              </td>
              <td className="py-2">
                <Select className="h-7 w-28 text-xs" value={u.role} disabled={u.id === me.id} onChange={(e) => patch(u.id, { role: e.target.value as PublicUser["role"] })}>
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </Select>
              </td>
              <td className="py-2 text-xs text-muted">
                <TimeAgo ts={u.lastLoginAt} />
              </td>
              <td className="py-2">
                <div className="flex justify-end gap-1">
                  {u.id !== me.id && (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Create a one-time password reset link"
                      onClick={() =>
                        s.run(async () => {
                          const { link } = await api<{ link: string }>(`/api/auth/users/${u.id}/reset-link`, { method: "POST" });
                          setResetLink({ email: u.email, link });
                          return "Reset link created";
                        })
                      }
                    >
                      <Link2 size={13} /> Reset link
                    </Button>
                  )}
                  {u.id !== me.id &&
                    (confirmDelete === u.id ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onBlur={() => setConfirmDelete(null)}
                        onClick={() =>
                          s.run(async () => {
                            await api(`/api/auth/users/${u.id}`, { method: "DELETE" });
                            setUsers((us) => us.filter((x) => x.id !== u.id));
                            setConfirmDelete(null);
                            return `Deleted ${u.email}`;
                          })
                        }
                      >
                        Confirm delete
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" aria-label={`Delete ${u.email}`} onClick={() => setConfirmDelete(u.id)}>
                        <Trash2 size={13} />
                      </Button>
                    ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.view && <div className="mt-2">{s.view}</div>}
      <AddUserModal open={adding} onClose={() => setAdding(false)} onAdded={(u) => setUsers((us) => [...us, u])} minLength={minLength} />
      <Modal open={Boolean(resetLink)} onClose={() => setResetLink(null)} title="Password reset link">
        <div className="space-y-3 text-sm">
          <p>
            Send this link to <span className="font-medium">{resetLink?.email}</span>. It works once and expires in 60 minutes.
            {!emailConfigured && " (Email isn't set up, so nothing was sent automatically.)"}
          </p>
          {resetLink && <CopyField value={resetLink.link} />}
        </div>
      </Modal>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------

function ConfigCard({ initial, onSaved }: { initial: AuthConfig; onSaved: (c: AuthConfig) => void }) {
  const [config, setConfig] = useState(initial);
  const [edits, setEdits] = useState<Partial<Record<AuthConfigKey, string>>>({});
  const save = useStatus();
  const test = useStatus();
  const val = (k: AuthConfigKey) => edits[k] ?? (k === "smtp_password" ? "" : config[k].value);
  const set = (k: AuthConfigKey) => (e: { target: { value: string } }) => setEdits((x) => ({ ...x, [k]: e.target.value }));
  const envHint = (k: AuthConfigKey) => (config[k].fromEnv ? <Badge>from env</Badge> : undefined);
  const dirty = Object.keys(edits).length > 0;

  const doSave = (patch = edits) =>
    save.run(async () => {
      const next = await api<AuthConfig>("/api/auth/config", { method: "PUT", json: patch });
      setConfig(next);
      onSaved(next);
      setEdits({});
    });

  return (
    <Card className="p-4">
      <Sub title="Sign-in settings" />
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-3">
          <Label hint={envHint("app_url")}>App URL</Label>
          <Input placeholder="https://nexora.example.com" value={val("app_url")} onChange={set("app_url")} />
          <p className="mt-1 text-xs text-muted">The address people open Nexora at. Used for links in password reset emails. Leave empty for http://localhost:3000.</p>
        </div>
        <div>
          <Label hint={envHint("session_days")}>Stay signed in for (days)</Label>
          <Input type="number" min={1} max={365} value={val("session_days")} onChange={set("session_days")} />
        </div>
        <div>
          <Label hint={envHint("password_min_length")}>Minimum password length</Label>
          <Input type="number" min={8} max={128} value={val("password_min_length")} onChange={set("password_min_length")} />
        </div>
      </div>
      <p className="mt-1 text-xs text-muted">Counted from the last time the browser was used, so active people stay signed in.</p>

      <div className="mt-5 border-t border-border pt-4">
        <Sub
          title="Email (SMTP)"
          actions={config.smtp_host.isSet ? <Badge tone="success">configured</Badge> : <Badge tone="warning">not configured</Badge>}
        >
          Used to send password reset links. Without it, links are written to the server log and admins can create them above.
        </Sub>
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <Label hint={envHint("smtp_host")}>Host</Label>
            <Input placeholder="smtp.example.com" value={val("smtp_host")} onChange={set("smtp_host")} />
          </div>
          <div>
            <Label hint={envHint("smtp_port")}>Port</Label>
            <Input type="number" placeholder="587" value={val("smtp_port")} onChange={set("smtp_port")} />
          </div>
          <div>
            <Label hint={envHint("smtp_user")}>Username</Label>
            <Input autoComplete="off" value={val("smtp_user")} onChange={set("smtp_user")} />
          </div>
          <div>
            <Label hint={config.smtp_password.isSet ? <Badge tone="success">{config.smtp_password.fromEnv ? "from env" : "set"}</Badge> : undefined}>Password</Label>
            <div className="flex gap-1">
              <Input
                type="password"
                autoComplete="new-password"
                placeholder={config.smtp_password.isSet ? "•••••• (leave empty to keep)" : ""}
                value={val("smtp_password")}
                onChange={set("smtp_password")}
              />
              {config.smtp_password.isSet && !config.smtp_password.fromEnv && (
                <Button variant="ghost" onClick={() => doSave({ smtp_password: "" })}>
                  Remove
                </Button>
              )}
            </div>
          </div>
          <div>
            <Label hint={envHint("smtp_from")}>From address</Label>
            <Input placeholder="Nexora <noreply@example.com>" value={val("smtp_from")} onChange={set("smtp_from")} />
          </div>
          <div className="col-span-3">
            <Toggle
              checked={val("smtp_secure") === "true"}
              onChange={(v) => setEdits((x) => ({ ...x, smtp_secure: v ? "true" : "false" }))}
              label={<span className="text-sm">Use TLS from the start (port 465). Leave off for STARTTLS on 587 or 25.</span>}
            />
          </div>
        </div>
      </div>

      <div className="mt-4 flex items-center gap-3">
        <Button size="sm" variant="primary" disabled={!dirty} onClick={() => doSave()}>
          Save sign-in settings
        </Button>
        <Button
          size="sm"
          disabled={!config.smtp_host.isSet || dirty}
          title={dirty ? "Save first" : undefined}
          onClick={() =>
            test.run(async () => {
              const { to } = await api<{ to: string }>("/api/auth/config/test-email", { method: "POST" });
              return `Test email sent to ${to}`;
            })
          }
        >
          <Mail size={13} /> Send test email
        </Button>
        {save.view}
        {test.view}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------

type SecurityTab = "account" | "api-keys" | "team";

/** One settings tab's panel; inactive ones stay mounted but hidden so their edits survive. */
function Panel({ id, tab, title, description, children }: { id: SecurityTab; tab: string; title: string; description: string; children: ReactNode }) {
  return (
    <section id={`panel-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} hidden={tab !== id} className="space-y-4">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-sm text-muted">{description}</p>
      </div>
      {children}
    </section>
  );
}

export function SecuritySettings({
  tab,
  me: initialMe,
  users,
  config: initialConfig,
  minLength,
  apiKeys,
  workflows,
}: {
  /** The settings tab being shown; this holds the account, API keys and (for admins) users tabs. */
  tab: string;
  me: PublicUser;
  users?: PublicUser[];
  config?: AuthConfig;
  minLength: number;
  apiKeys: PublicApiKey[];
  workflows: KeyWorkflow[];
}) {
  const [me, setMe] = useState(initialMe);
  const [config, setConfig] = useState(initialConfig);
  const [sessionsKey, setSessionsKey] = useState(0);
  const min = config ? Math.max(8, Number.parseInt(config.password_min_length.value, 10) || 8) : minLength;
  return (
    <>
      <Panel id="account" tab={tab} title="Account" description="Your profile and password, and the devices where you're signed in.">
        <ProfileCard me={me} onChange={setMe} />
        <PasswordCard minLength={min} onChanged={() => setSessionsKey((k) => k + 1)} />
        <SessionsCard reloadKey={sessionsKey} />
      </Panel>
      <Panel id="api-keys" tab={tab} title="API keys" description="Keys let scripts and other apps run workflows through the API, without signing in.">
        <ApiKeysCard initial={apiKeys} workflows={workflows} />
      </Panel>
      {me.role === "admin" && users && config && (
        <Panel id="team" tab={tab} title="Users & sign-in" description="The people who can sign in, and how sign-in and password resets work.">
          <UsersCard me={me} initial={users} minLength={min} emailConfigured={config.smtp_host.isSet} />
          <ConfigCard initial={config} onSaved={setConfig} />
        </Panel>
      )}
    </>
  );
}
