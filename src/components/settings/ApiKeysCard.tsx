"use client";

import { useState } from "react";
import { KeySquare, Plus, Trash2, TriangleAlert } from "lucide-react";
import type { PublicApiKey } from "@/lib/auth/apiKeys";
import { Badge, Button, Card, Input, Label, Modal, Select, api } from "@/components/ui";
import { CopyField } from "./CopyField";
import { LocalTime, TimeAgo } from "@/components/Time";

export interface KeyWorkflow {
  id: string;
  name: string;
  agentName: string;
}

const EXPIRY = [
  { value: "", label: "Never" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
];

function curlExample(origin: string, key: string, workflowId: string) {
  return `curl -X POST ${origin}/api/workflows/${workflowId}/run \\
  -H "Authorization: Bearer ${key}" \\
  -H "content-type: application/json" \\
  -d '{"input": {"text": "hello"}, "wait": true}'`;
}

function CreateKeyModal({ open, onClose, onCreated, workflows }: { open: boolean; onClose: () => void; onCreated: (k: PublicApiKey) => void; workflows: KeyWorkflow[] }) {
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("");
  const [scope, setScope] = useState<"all" | "some">("all");
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ key: string; apiKey: PublicApiKey } | null>(null);

  const close = () => {
    onClose();
    // Forget the key once the dialog closes; it can't be shown again.
    setTimeout(() => (setCreated(null), setName(""), setExpiry(""), setScope("all"), setPicked([]), setError("")), 200);
  };

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await api<{ key: string; apiKey: PublicApiKey }>("/api/auth/api-keys", {
        method: "POST",
        json: { name, expiresInDays: expiry ? Number(expiry) : null, workflowIds: scope === "all" ? null : picked },
      });
      setCreated(res);
      onCreated(res.apiKey);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const byAgent = workflows.reduce<Record<string, KeyWorkflow[]>>((acc, w) => ((acc[w.agentName] ??= []).push(w), acc), {});

  if (created) {
    const wf = created.apiKey.workflowIds?.[0] ?? workflows[0]?.id ?? "<workflow-id>";
    return (
      <Modal open={open} onClose={close} title="Copy your API key" wide footer={<Button variant="primary" onClick={close}>Done</Button>}>
        <div className="space-y-4 text-sm">
          <p className="flex items-start gap-2 rounded-md bg-warning/12 px-2.5 py-2">
            <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warning" />
            This is the only time the key is shown. Store it somewhere safe, such as your script&apos;s environment or a secrets manager.
          </p>
          <CopyField value={created.key} />
          <div>
            <Label>Try it</Label>
            <pre className="overflow-x-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-xs leading-relaxed">{curlExample(window.location.origin, created.key, wf)}</pre>
            <p className="mt-1 text-xs text-muted">
              Leave out <code className="font-mono">&quot;wait&quot;: true</code> to get a <code className="font-mono">runId</code> back at once, then poll{" "}
              <code className="font-mono">GET /api/runs/&lt;runId&gt;</code> or stream <code className="font-mono">/api/runs/&lt;runId&gt;/stream</code>.
            </p>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Create API key"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !name.trim() || (scope === "some" && !picked.length)} onClick={create}>
            Create key
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <Label>Name</Label>
            <Input autoFocus placeholder="Nightly report script" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Label>Expires</Label>
            <Select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
              {EXPIRY.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div>
          <Label>Workflows it can run</Label>
          <div className="space-y-1.5 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" checked={scope === "all"} onChange={() => setScope("all")} /> All workflows, including ones added later
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={scope === "some"} onChange={() => setScope("some")} /> Only the ones I pick
            </label>
          </div>
          {scope === "some" && (
            <div className="mt-2 max-h-56 space-y-2 overflow-y-auto rounded-md border border-border p-2">
              {Object.entries(byAgent).map(([agent, wfs]) => (
                <div key={agent}>
                  <div className="text-[11px] font-medium text-muted uppercase">{agent}</div>
                  {wfs.map((w) => (
                    <label key={w.id} className="flex items-center gap-2 py-0.5 text-sm">
                      <input type="checkbox" checked={picked.includes(w.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, w.id] : p.filter((x) => x !== w.id)))} />
                      {w.name}
                    </label>
                  ))}
                </div>
              ))}
              {!workflows.length && <p className="text-xs text-muted">No workflows yet.</p>}
            </div>
          )}
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

export function ApiKeysCard({ initial, workflows }: { initial: PublicApiKey[]; workflows: KeyWorkflow[] }) {
  const [keys, setKeys] = useState(initial);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [now] = useState(() => Date.now());
  const names = new Map(workflows.map((w) => [w.id, w.name]));

  const revoke = async (id: string) => {
    setError("");
    try {
      await api(`/api/auth/api-keys/${id}`, { method: "DELETE" });
      setKeys((ks) => ks.filter((k) => k.id !== id));
    } catch (e) {
      setError((e as Error).message);
    }
    setConfirm(null);
  };

  const access = (k: PublicApiKey) => {
    if (!k.workflowIds) return "All workflows";
    const list = k.workflowIds.map((id) => names.get(id) ?? "deleted workflow");
    return list.length <= 2 ? list.join(", ") : `${list.slice(0, 2).join(", ")} +${list.length - 2}`;
  };

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">API keys</h3>
          <p className="text-xs text-muted">
            Let scripts start workflows and read their runs, with <code className="font-mono">Authorization: Bearer &lt;key&gt;</code>. A key acts as you, but only on the run
            endpoints. Changing your password doesn&apos;t revoke keys; revoke them here.
          </p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus size={14} /> Create key
        </Button>
      </div>
      {keys.length === 0 ? (
        <p className="flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-4 text-sm text-muted">
          <KeySquare size={15} /> No API keys yet.
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr className="border-b border-border">
              <th className="py-1.5 font-medium">Key</th>
              <th className="py-1.5 font-medium">Can run</th>
              <th className="py-1.5 font-medium">Last used</th>
              <th className="py-1.5 font-medium">Expires</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {keys.map((k) => {
              const expired = k.expiresAt !== null && k.expiresAt <= now;
              return (
                <tr key={k.id}>
                  <td className="py-2">
                    <div className="font-medium">{k.name}</div>
                    <div className="font-mono text-xs text-muted">{k.prefix}…</div>
                  </td>
                  <td className="py-2 text-xs">{access(k)}</td>
                  <td className="py-2 text-xs text-muted"><TimeAgo ts={k.lastUsedAt} empty="never" /></td>
                  <td className="py-2 text-xs text-muted">
                    {expired ? <Badge tone="danger">expired</Badge> : k.expiresAt ? <LocalTime ts={k.expiresAt} format="date" /> : "never"}
                  </td>
                  <td className="py-2 text-right">
                    {confirm === k.id ? (
                      <Button size="sm" variant="danger" onBlur={() => setConfirm(null)} onClick={() => revoke(k.id)}>
                        Confirm revoke
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" aria-label={`Revoke ${k.name}`} onClick={() => setConfirm(k.id)}>
                        <Trash2 size={13} />
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      <CreateKeyModal open={creating} onClose={() => setCreating(false)} onCreated={(k) => setKeys((ks) => [...ks, k])} workflows={workflows} />
    </Card>
  );
}
