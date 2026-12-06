"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import { NODE_METAS, type NodeCategory } from "@/engine/nodes/meta";
import { NodeIcon } from "@/components/NodeIcon";
import { Input } from "@/components/ui";

const ORDER: NodeCategory[] = ["AI", "Core", "Logic", "Flow", "Integrations", "Memory & RAG"];
export const DRAG_MIME = "application/x-nexora-node";

export function Palette({ onAdd, hasTrigger }: { onAdd: (type: string) => void; hasTrigger: boolean }) {
  const [q, setQ] = useState("");
  const items = NODE_METAS.filter((m) => !(m.type === "trigger" && hasTrigger)).filter(
    (m) => !q || `${m.label} ${m.description}`.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-surface">
      <div className="border-b border-border p-2">
        <div className="relative">
          <Search size={13} className="pointer-events-none absolute top-2.5 left-2 text-muted" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search nodes" className="pl-7" />
        </div>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-2">
        {ORDER.map((cat) => {
          const list = items.filter((m) => m.category === cat);
          if (!list.length) return null;
          return (
            <div key={cat}>
              <div className="mb-1 px-1 text-[10px] font-semibold tracking-wider text-muted uppercase">{cat}</div>
              {list.map((m) => (
                <button
                  key={m.type}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_MIME, m.type);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onClick={() => onAdd(m.type)}
                  className="flex w-full cursor-grab items-start gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-surface-2 active:cursor-grabbing"
                  title="Click or drag onto the canvas"
                >
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded" style={{ background: `${m.color}22`, color: m.color }}>
                    <NodeIcon name={m.icon} size={13} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium">{m.label}</span>
                    <span className="line-clamp-2 block text-[11px] leading-snug text-muted">{m.description}</span>
                  </span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
