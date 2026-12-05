"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/components/ui";

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Append a key to a template path: a.b, a[0], a["odd key"]. */
export function joinPath(base: string, key: string | number) {
  if (typeof key === "number") return `${base}[${key}]`;
  return IDENT.test(key) ? `${base}.${key}` : `${base}["${key.replace(/"/g, '\\"')}"]`;
}

function preview(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "string") return JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}…` : v);
  if (Array.isArray(v)) return `Array(${v.length})`;
  if (typeof v === "object") return `{${Object.keys(v as object).slice(0, 3).join(", ")}${Object.keys(v as object).length > 3 ? ", …" : ""}}`;
  return String(v);
}

const valueColor = (v: unknown) =>
  typeof v === "string" ? "text-success" : typeof v === "number" ? "text-accent-ink" : typeof v === "boolean" ? "text-warning" : "text-muted";

/**
 * Expandable JSON viewer. Clicking a key (or a whole node) calls onPick with its template path,
 * e.g. `nodes.http_1.body.customer_exists`.
 */
export function JsonTree({ value, path, onPick, defaultDepth = 2 }: { value: unknown; path: string; onPick: (path: string) => void; defaultDepth?: number }) {
  return <TreeNode label={null} value={value} path={path} onPick={onPick} depth={0} defaultDepth={defaultDepth} />;
}

function TreeNode({
  label,
  value,
  path,
  onPick,
  depth,
  defaultDepth,
}: {
  label: string | null;
  value: unknown;
  path: string;
  onPick: (path: string) => void;
  depth: number;
  defaultDepth: number;
}) {
  const isObj = value !== null && typeof value === "object";
  // Collapse noisy branches (HTTP headers, big objects) so the useful data (e.g. body) stays visible.
  const size = isObj ? Object.keys(value as object).length : 0;
  const [open, setOpen] = useState(depth < defaultDepth && label !== "headers" && !(depth > 0 && size > 12));
  const entries: [string | number, unknown][] = isObj ? (Array.isArray(value) ? value.slice(0, 50).map((v, i) => [i, v]) : Object.entries(value as object)) : [];

  const keyButton = label !== null && (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()} // keep the cursor in the field being edited
      onClick={() => onPick(path)}
      className="rounded px-0.5 text-fg hover:bg-accent-soft hover:text-accent-ink"
      title={`Insert {{${path}}}`}
    >
      {label}
    </button>
  );

  if (!isObj) {
    return (
      <div className="flex gap-1.5 py-px pl-4 leading-snug">
        {keyButton}
        {label !== null && <span className="text-muted">:</span>}
        <span className={cn("min-w-0 break-all", valueColor(value))}>{preview(value)}</span>
      </div>
    );
  }

  if (label === null) {
    // Root object: list its fields directly, no expander row.
    return (
      <div>
        {entries.length === 0 && <div className="text-muted">{Array.isArray(value) ? "[]" : "{}"}</div>}
        {entries.map(([k, v]) => (
          <TreeNode key={String(k)} label={String(k)} value={v} path={joinPath(path, k)} onPick={onPick} depth={depth + 1} defaultDepth={defaultDepth} />
        ))}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-1 py-px leading-snug">
        <button type="button" onClick={() => setOpen((o) => !o)} className="text-muted hover:text-fg" aria-label={open ? "Collapse" : "Expand"}>
          <ChevronRight size={12} className={cn("transition-transform", open && "rotate-90")} />
        </button>
        {keyButton}
        {label !== null && <span className="text-muted">:</span>}
        {!open && <span className="text-muted">{preview(value)}</span>}
      </div>
      {open && (
        <div className="ml-1.5 border-l border-border pl-1.5">
          {entries.length === 0 && <div className="pl-4 text-muted">{Array.isArray(value) ? "[]" : "{}"}</div>}
          {entries.map(([k, v]) => (
            <TreeNode key={String(k)} label={String(k)} value={v} path={joinPath(path, k)} onPick={onPick} depth={depth + 1} defaultDepth={defaultDepth} />
          ))}
          {Array.isArray(value) && value.length > 50 && <div className="pl-4 text-muted">… {value.length - 50} more</div>}
        </div>
      )}
    </div>
  );
}
