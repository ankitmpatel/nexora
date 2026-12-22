"use client";

import { Plus, X } from "lucide-react";
import { Badge, Button, Input } from "@/components/ui";
import type { DocumentMetadata, MetadataValue } from "@/lib/rag/chunkingConfig";

export type MetaRow = { key: string; value: string };

/** Text as typed → stored value: true/false and numbers are typed, [a, b] is a list, anything else a string. */
function parseValue(v: string): MetadataValue {
  const t = v.trim();
  if (t === "true" || t === "false") return t === "true";
  if (t !== "" && /^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t.startsWith("[") && t.endsWith("]"))
    return t
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return v;
}

const formatValue = (v: unknown) => (Array.isArray(v) ? `[${v.join(", ")}]` : String(v));

export const toRows = (m: Record<string, unknown> | null | undefined): MetaRow[] => Object.entries(m ?? {}).map(([key, v]) => ({ key, value: formatValue(v) }));

export const fromRows = (rows: MetaRow[]): DocumentMetadata => Object.fromEntries(rows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), parseValue(r.value)]));

export function MetadataEditor({ rows, onChange }: { rows: MetaRow[]; onChange: (rows: MetaRow[]) => void }) {
  const update = (i: number, patch: Partial<MetaRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-1.5">
      {rows.map((r, i) => (
        <div key={i} className="flex gap-1.5">
          <Input className="w-40 font-mono text-xs" placeholder="key" value={r.key} onChange={(e) => update(i, { key: e.target.value })} />
          <Input className="flex-1 text-xs" placeholder="value, 42, true, or [a, b]" value={r.value} onChange={(e) => update(i, { value: e.target.value })} />
          <button className="rounded p-1 text-muted hover:bg-surface-2 hover:text-danger" aria-label="Remove field" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            <X size={13} />
          </button>
        </div>
      ))}
      <Button size="sm" variant="ghost" onClick={() => onChange([...rows, { key: "", value: "" }])}>
        <Plus size={13} /> Add field
      </Button>
    </div>
  );
}

/** Read-only key/value chips. */
export function MetadataChips({ metadata, skip = [] }: { metadata: Record<string, unknown>; skip?: string[] }) {
  const entries = Object.entries(metadata).filter(([k]) => !skip.includes(k));
  if (!entries.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {entries.map(([k, v]) => (
        <Badge key={k}>
          <span className="font-mono">{k}</span>: {formatValue(v)}
        </Badge>
      ))}
    </div>
  );
}

/** "plan=pro, lang=en" → filter. Repeating a key matches any of its values. */
export function parseFilter(text: string): Record<string, MetadataValue> | undefined {
  const out: Record<string, (string | number | boolean)[]> = {};
  for (const part of text.split(",")) {
    const [k, ...rest] = part.split("=");
    if (!k?.trim() || !rest.length) continue;
    const v = parseValue(rest.join("="));
    (out[k.trim()] ??= []).push(...(Array.isArray(v) ? v : [v]));
  }
  const entries = Object.entries(out);
  return entries.length ? (Object.fromEntries(entries.map(([k, v]) => [k, v.length === 1 ? v[0] : v])) as Record<string, MetadataValue>) : undefined;
}
