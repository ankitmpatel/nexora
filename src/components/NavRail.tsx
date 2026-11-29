"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bot, BookOpen, Plug, Settings, Workflow } from "lucide-react";
import { cn } from "./ui";

const ITEMS = [
  { href: "/", label: "Agents", icon: Bot, match: (p: string) => p === "/" || p.startsWith("/agents") || p.startsWith("/workflows") || p.startsWith("/runs") },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen, match: (p: string) => p.startsWith("/knowledge") },
  { href: "/mcp", label: "MCP", icon: Plug, match: (p: string) => p.startsWith("/mcp") },
  { href: "/settings", label: "Settings", icon: Settings, match: (p: string) => p.startsWith("/settings") },
];

export function NavRail() {
  const pathname = usePathname();
  return (
    <nav className="flex w-16 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-3">
      <Link href="/" className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-accent-fg" aria-label="AgentFlow home">
        <Workflow size={18} />
      </Link>
      {ITEMS.map(({ href, label, icon: Icon, match }) => {
        const active = match(pathname);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex w-14 flex-col items-center gap-0.5 rounded-lg py-2 text-[10px] font-medium transition-colors",
              active ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            <Icon size={18} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
