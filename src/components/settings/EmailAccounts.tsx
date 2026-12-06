"use client";

import { useState } from "react";
import { Mail, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge, Button, Input, Label, Select, api, cn } from "@/components/ui";
import type { PublicEmailAccount } from "@/lib/emailAccounts";

interface Form {
  id?: string;
  name: string;
  host: string;
  port: string;
  secure: boolean;
  user: string;
  password: string;
}

const blank = (): Form => ({ name: "", host: "", port: "993", secure: true, user: "", password: "" });
const toBody = (f: Form) => ({ name: f.name, host: f.host, port: Number(f.port) || 993, secure: f.secure, user: f.user, ...(f.password ? { password: f.password } : {}) });

type TestResult = { ok: true; messages: number; unseen: number } | { ok: false; error: string };

/** The IMAP mailboxes Email received triggers can read. Admins only. */
export function EmailAccounts({ initial }: { initial: PublicEmailAccount[] }) {
  const [accounts, setAccounts] = useState(initial);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState("");

  const reload = () => api<{ accounts: PublicEmailAccount[] }>("/api/email-accounts").then((r) => setAccounts(r.accounts));
  const edit = (f: Form | null) => {
    setForm(f);
    setResult(null);
    setError("");
  };
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const test = async () => {
    if (!form) return;
    setBusy("test");
    setResult(null);
    try {
      setResult(await api<TestResult>("/api/email-accounts/test", { method: "POST", json: { ...toBody(form), id: form.id } }));
    } catch (e) {
      setResult({ ok: false, error: (e as Error).message });
    }
    setBusy(null);
  };

  const save = async () => {
    if (!form) return;
    setBusy("save");
    setError("");
    try {
      await api(form.id ? `/api/email-accounts/${form.id}` : "/api/email-accounts", { method: form.id ? "PUT" : "POST", json: toBody(form) });
      await reload();
      edit(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  };

  const remove = async (a: PublicEmailAccount) => {
    if (!confirm(`Delete the email account "${a.name}"?`)) return;
    try {
      await api(`/api/email-accounts/${a.id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      {accounts.length === 0 && !form && <p className="text-xs text-muted">No accounts yet. Add the mailbox an Email received trigger should read.</p>}
      {accounts.map((a) =>
        form?.id === a.id ? null : (
          <div key={a.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2 text-sm">
            <Mail size={14} className="shrink-0 text-muted" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{a.name}</div>
              <div className="truncate text-xs text-muted">
                {a.user} · {a.host}:{a.port}
                {a.secure ? "" : " (no TLS)"}
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => edit({ id: a.id, name: a.name, host: a.host, port: String(a.port), secure: a.secure, user: a.user, password: "" })} aria-label={`Edit ${a.name}`}>
              <Pencil size={13} />
            </Button>
            <Button size="sm" variant="ghost" onClick={() => remove(a)} aria-label={`Delete ${a.name}`}>
              <Trash2 size={13} />
            </Button>
          </div>
        ),
      )}

      {form ? (
        <div className="space-y-3 rounded-md border border-border p-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Name</Label>
              <Input placeholder="Support inbox" value={form.name} onChange={(e) => set("name", e.target.value)} />
            </div>
            <div>
              <Label>Server</Label>
              <Input placeholder="imap.example.com" value={form.host} onChange={(e) => set("host", e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Port</Label>
                <Input value={form.port} onChange={(e) => set("port", e.target.value)} />
              </div>
              <div>
                <Label>TLS</Label>
                <Select value={form.secure ? "true" : "false"} onChange={(e) => set("secure", e.target.value === "true")}>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </Select>
              </div>
            </div>
            <div>
              <Label>Username</Label>
              <Input autoComplete="off" value={form.user} onChange={(e) => set("user", e.target.value)} />
            </div>
            <div className="col-span-2">
              <Label hint={form.id ? <Badge tone="success">set</Badge> : undefined}>Password</Label>
              <Input type="password" autoComplete="new-password" placeholder={form.id ? "•••••• (leave empty to keep)" : "App password"} value={form.password} onChange={(e) => set("password", e.target.value)} />
            </div>
          </div>
          <p className="text-[11px] text-muted">Use an app password where the provider offers one. Messages a trigger starts a run for are marked read.</p>
          {result && (
            <p className={cn("text-xs", result.ok ? "text-success" : "text-danger")}>
              {result.ok ? `Connected. INBOX has ${result.messages} message${result.messages === 1 ? "" : "s"} (${result.unseen} unread).` : result.error}
            </p>
          )}
          {error && <p className="text-xs text-danger">{error}</p>}
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" onClick={save} disabled={!!busy || !form.name.trim() || !form.host.trim() || !form.user.trim() || (!form.id && !form.password)}>
              {busy === "save" ? "Saving…" : form.id ? "Save account" : "Add account"}
            </Button>
            <Button size="sm" onClick={test} disabled={!!busy || !form.host.trim() || !form.user.trim() || (!form.id && !form.password)}>
              {busy === "test" ? "Connecting…" : "Test connection"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => edit(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" onClick={() => edit(blank())}>
          <Plus size={13} /> Add email account
        </Button>
      )}
    </div>
  );
}
