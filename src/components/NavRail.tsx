"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Activity, Bot, BookOpen, LogOut, Plug, Settings, ShieldCheck } from "lucide-react";
import type { Theme } from "@/lib/theme";
import { LogoMark } from "./Logo";
import { ThemeToggle } from "./ThemeToggle";
import { api, cn } from "./ui";

const ITEMS = [
  { href: "/", label: "Agents", icon: Bot, match: (p: string) => p === "/" || p.startsWith("/agents") || p.startsWith("/workflows") },
  { href: "/runs", label: "Runs", icon: Activity, match: (p: string) => p.startsWith("/runs") },
  { href: "/approvals", label: "Approvals", icon: ShieldCheck, match: (p: string) => p.startsWith("/approvals") },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen, match: (p: string) => p.startsWith("/knowledge") },
  { href: "/mcp", label: "MCP", icon: Plug, match: (p: string) => p.startsWith("/mcp") },
  { href: "/settings", label: "Settings", icon: Settings, match: (p: string) => p.startsWith("/settings") },
];

const initials = (name: string, email: string) =>
  (name.trim() ? name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]) : [email[0]]).join("").toUpperCase();

export function NavRail({ user, theme }: { user: { name: string; email: string }; theme: Theme }) {
  const pathname = usePathname();
  // Pending approvals, refreshed on navigation and every 30 s.
  const [pending, setPending] = useState(0);
  useEffect(() => {
    const load = () => api<{ pending: number }>("/api/approvals?count=1").then((r) => setPending(r.pending), () => {});
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [pathname]);
  const signOut = async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    // Full page load on purpose: drops the client router cache of signed-in pages and re-renders the layout.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/login";
  };
  return (
    <nav className="flex w-16 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-3">
      <Link href="/" className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl transition-colors hover:bg-surface-2" aria-label="Nexora home" title="Nexora">
        <LogoMark size={30} />
      </Link>
      {ITEMS.map(({ href, label, icon: Icon, match }) => {
        const active = match(pathname);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "relative flex w-14 flex-col items-center gap-0.5 rounded-lg py-2 text-[10px] font-medium transition-colors",
              active
                ? "bg-accent-soft text-accent-ink before:absolute before:top-2 before:bottom-2 before:-left-1 before:w-0.5 before:rounded-full before:bg-brand-gradient"
                : "text-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            <Icon size={18} />
            {label}
            {href === "/approvals" && pending > 0 && (
              <span className="absolute top-1 right-2 min-w-4 rounded-full bg-warning px-1 text-center text-[9px] leading-4 font-semibold text-white" aria-label={`${pending} pending`}>
                {pending > 99 ? "99+" : pending}
              </span>
            )}
          </Link>
        );
      })}
      <div className="mt-auto flex flex-col items-center gap-1">
        <ThemeToggle initial={theme} />
        <Link
          href="/settings?tab=account"
          title={`${user.name || user.email}\n${user.email}`}
          aria-label="Your account"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-fg ring-1 ring-border-strong hover:ring-2 hover:ring-accent"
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
