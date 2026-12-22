"use client";

import { useEffect, useId, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button, Input, api, cn } from "@/components/ui";

type Insertable = HTMLInputElement | HTMLTextAreaElement;
type Row = { key: string; value: string };
type Facet = { key: string; values: (string | number | boolean)[]; more: boolean };
type FilterValue = string | number | boolean | (string | number | boolean)[];

/** Stored value → text: lists as [a, b], everything else as typed. */
const show = (v: unknown) => (Array.isArray(v) ? `[${v.join(", ")}]` : String(v ?? ""));

/** Text → stored value. Numbers and booleans are typed, [a, b] is a list; {{templates}} stay strings and resolve at run time. */
function parse(text: string): FilterValue {
  const t = text.trim();
  if (t.startsWith("[") && t.endsWith("]"))
    return t
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => parse(s) as string | number | boolean);
  if (t === "true" || t === "false") return t === "true";
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

function toRows(value: unknown): Row[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value).map(([key, v]) => ({ key, value: show(v) }));
}

/** Rows → filter object. A key given twice matches any of its values. */
function fromRows(rows: Row[]): Record<string, FilterValue> {
  const out: Record<string, FilterValue> = {};
  for (const r of rows) {
    const key = r.key.trim();
    if (!key) continue;
    const v = parse(r.value);
    if (!(key in out)) out[key] = v;
    else out[key] = [...(Array.isArray(out[key]) ? out[key] : [out[key]]), ...(Array.isArray(v) ? v : [v])] as FilterValue;
  }
  return out;
}

/**
 * Metadata filter for the Retrieve node: key/value rows with the selected knowledge base's keys and
 * values as suggestions, or a single expression that yields the whole filter object.
 */
export function MetadataFilterField({
  kbId,
  value,
  onChange,
  onFocus,
  label,
  help,
}: {
  kbId: string;
  value: unknown;
  onChange: (v: unknown) => void;
  onFocus: (el: Insertable, apply: (next: string) => void) => void;
  label: React.ReactNode;
  help: React.ReactNode;
}) {
  const [mode, setMode] = useState<"fields" | "expression">(typeof value === "string" && value.trim() ? "expression" : "fields");
  const [rows, setRows] = useState<Row[]>(() => toRows(value));
  const [facets, setFacets] = useState<Facet[]>([]);
  const listId = useId();

  useEffect(() => {
    let live = true;
    if (kbId) api<Facet[]>(`/api/knowledge/${kbId}/facets`).then((f) => live && setFacets(f), () => live && setFacets([]));
    return () => {
      live = false;
    };
  }, [kbId]);
  const shownFacets = kbId ? facets : [];

  const update = (next: Row[]) => {
    setRows(next);
    onChange(fromRows(next));
  };
  const setRow = (i: number, patch: Partial<Row>) => update(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        {label}
        <div className="flex gap-1 text-[11px]">
          {(["fields", "expression"] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={cn("rounded px-1.5 py-0.5", mode === m ? "bg-accent-soft text-accent-ink" : "text-muted hover:bg-surface-2")}
              onClick={() => {
                if (m === mode) return;
                setMode(m);
                if (m === "expression") onChange("");
                else update(rows);
              }}
            >
              {m === "fields" ? "Fields" : "Expression"}
            </button>
          ))}
        </div>
      </div>

      {mode === "expression" ? (
        <Input
          className="font-mono text-xs"
          placeholder="{{nodes.agent.output.filter}}"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          onFocus={(e) => onFocus(e.currentTarget, (next) => onChange(next))}
        />
      ) : (
        <div className="space-y-1.5">
          <datalist id={`${listId}-keys`}>
            {shownFacets.map((f) => (
              <option key={f.key} value={f.key} />
            ))}
          </datalist>
          {rows.map((r, i) => {
            const facet = shownFacets.find((f) => f.key === r.key.trim());
            return (
              <div key={i} className="flex gap-1">
                <Input
                  className="w-[38%] font-mono text-xs"
                  placeholder="key"
                  list={`${listId}-keys`}
                  value={r.key}
                  onChange={(e) => setRow(i, { key: e.target.value })}
                />
                <Input
                  className="min-w-0 flex-1 text-xs"
                  placeholder="value, [a, b] or {{input.plan}}"
                  list={facet ? `${listId}-v${i}` : undefined}
                  value={r.value}
                  onChange={(e) => setRow(i, { value: e.target.value })}
                  onFocus={(e) => onFocus(e.currentTarget, (next) => setRow(i, { value: next }))}
                />
                {facet && (
                  <datalist id={`${listId}-v${i}`}>
                    {facet.values.map((v) => (
                      <option key={String(v)} value={String(v)} />
                    ))}
                  </datalist>
                )}
                <button type="button" className="rounded p-1 text-muted hover:bg-surface-2 hover:text-danger" aria-label="Remove condition" onClick={() => update(rows.filter((_, j) => j !== i))}>
                  <X size={12} />
                </button>
              </div>
            );
          })}
          <Button size="sm" variant="ghost" onClick={() => update([...rows, { key: "", value: "" }])}>
            <Plus size={12} /> Add condition
          </Button>
          {kbId && rows.length === 0 && shownFacets.length > 0 && (
            <p className="text-[11px] text-muted">Keys in this knowledge base: {shownFacets.map((f) => f.key).join(", ")}</p>
          )}
        </div>
      )}
      {help}
    </div>
  );
}
