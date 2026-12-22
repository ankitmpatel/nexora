"use client";

import { Input, Label, Select, Toggle } from "@/components/ui";
import { CHUNKING_STRATEGIES, defaultChunking, type ChunkingConfig, type ChunkingStrategy } from "@/lib/rag/chunkingConfig";

/** Strategy picker with the chosen strategy's settings. */
export function ChunkingFields({ value, onChange }: { value: ChunkingConfig; onChange: (c: ChunkingConfig) => void }) {
  const info = CHUNKING_STRATEGIES.find((s) => s.id === value.strategy)!;
  const values = value as unknown as Record<string, number | boolean>;
  const set = (key: string, v: number | boolean) => onChange({ ...value, [key]: v } as ChunkingConfig);
  return (
    <div className="space-y-2">
      <div>
        <Label>Chunking strategy</Label>
        <Select value={value.strategy} onChange={(e) => onChange(defaultChunking(e.target.value as ChunkingStrategy))}>
          {CHUNKING_STRATEGIES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Select>
        <p className="mt-1 text-xs text-muted">{info.description}</p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {info.fields.map((f) =>
          f.kind === "boolean" ? (
            <div key={f.key} className="col-span-2 flex items-end pb-1 sm:col-span-1" title={f.help}>
              <Toggle checked={Boolean(values[f.key])} onChange={(v) => set(f.key, v)} label={<span className="text-xs">{f.label}</span>} />
            </div>
          ) : (
            <div key={f.key} title={f.help}>
              <Label>{f.label}</Label>
              <Input type="number" value={String(values[f.key] ?? "")} onChange={(e) => set(f.key, Number(e.target.value))} />
            </div>
          ),
        )}
      </div>
    </div>
  );
}
