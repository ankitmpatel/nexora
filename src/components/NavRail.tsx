"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bot, BookOpen, LogOut, Plug, Settings, Workflow } from "lucide-react";
import { api, cn } from "./ui";

const ITEMS = [
  { href: "/", label: "Agents", icon: Bot, match: (p: string) => p === "/" || p.startsWith("/agents") || p.startsWith("/workflows") || p.startsWith("/runs") },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen, match: (p: string) => p.startsWith("/knowledge") },
  { href: "/mcp", label: "MCP", icon: Plug, match: (p: string) => p.startsWith("/mcp") },
  { href: "/settings", label: "Settings", icon: Settings, match: (p: string) => p.startsWith("/settings") },
];

const initials = (name: string, email: string) =>
  (name.trim() ? name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]) : [email[0]]).join("").toUpperCase();

export function NavRail({ user }: { user: { name: string; email: string } }) {
  const pathname = usePathname();
  const signOut = async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    // Full page load on purpose: drops the client router cache of signed-in pages and re-renders the layout.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/login";
  };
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
      <div className="mt-auto flex flex-col items-center gap-1">
        <Link
          href="/settings#security"
          title={`${user.name || user.email}\n${user.email}`}
          aria-label="Your account"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-fg hover:ring-2 hover:ring-accent/40"
        >
          {initials(user.name, user.email)}
        </Link>
        <button onClick={signOut} title="Sign out" aria-label="Sign out" className="flex w-14 flex-col items-center gap-0.5 rounded-lg py-2 text-[10px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg">
          <LogOut size={16} />
          Sign out
        </button>
      </div>
    </nav>
  );
}
