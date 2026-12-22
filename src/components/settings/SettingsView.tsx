"use client";

import { useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { Boxes, Cpu, KeyRound, Plug, UserRound, Users, type LucideIcon } from "lucide-react";
import { cn } from "@/components/ui";
import { SettingsForm } from "@/components/SettingsForm";
import { SecuritySettings } from "./SecuritySettings";
import type { PublicSettings } from "./ProviderCard";
import type { ModelCatalog } from "@/lib/llm/models";
import type { PublicEmailAccount } from "@/lib/emailAccounts";
import type { PublicUser } from "@/lib/auth/users";
import type { PublicApiKey } from "@/lib/auth/apiKeys";
import type { KeyWorkflow } from "./ApiKeysCard";

export type SettingsTab = "models" | "embeddings" | "integrations" | "account" | "api-keys" | "team";

const TABS: { id: SettingsTab; label: string; hint: string; icon: LucideIcon; adminOnly?: boolean }[] = [
  { id: "models", label: "Models", hint: "Providers, default model", icon: Cpu },
  { id: "embeddings", label: "Embeddings", hint: "For new knowledge bases", icon: Boxes },
  { id: "integrations", label: "Integrations", hint: "Web search and email", icon: Plug },
  { id: "account", label: "Account", hint: "Profile, password, sessions", icon: UserRound },
  { id: "api-keys", label: "API keys", hint: "For scripts and other apps", icon: KeyRound },
  { id: "team", label: "Users & sign-in", hint: "Who can sign in, and how", icon: Users, adminOnly: true },
];

/** Older links point at sections by anchor; send them to the tab that now holds the section. */
function tabFromHash(hash: string): SettingsTab | null {
  if (hash.startsWith("#provider-") || hash === "#models") return "models";
  if (hash === "#security" || hash === "#account") return "account";
  if (hash === "#integrations") return "integrations";
  if (hash === "#embeddings") return "embeddings";
  return null;
}

const subscribeHash = (cb: () => void) => (window.addEventListener("hashchange", cb), () => window.removeEventListener("hashchange", cb));

export interface SettingsViewProps {
  settings: PublicSettings;
  catalog: ModelCatalog;
  me: PublicUser;
  minLength: number;
  apiKeys: PublicApiKey[];
  workflows: KeyWorkflow[];
  /** Admins only. */
  emailAccounts?: PublicEmailAccount[];
  users?: PublicUser[];
  config?: Parameters<typeof SecuritySettings>[0]["config"];
}

export function SettingsView(p: SettingsViewProps) {
  const params = useSearchParams();
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash, () => "");
  const tabs = TABS.filter((t) => !t.adminOnly || p.me.role === "admin");
  const asked = (params.get("tab") as SettingsTab | null) ?? tabFromHash(hash);
  const tab: SettingsTab = tabs.some((t) => t.id === asked) ? asked! : "models";

  // Replace rather than push, so tabs don't fill the back button's history. Next.js picks the change
  // up in useSearchParams without asking the server for the page again.
  const select = (id: SettingsTab) => window.history.replaceState(null, "", `?tab=${id}`);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-6 py-6 md:grid-cols-[220px_minmax(0,1fr)]">
      <nav aria-label="Settings sections" className="md:sticky md:top-6 md:self-start">
        <div role="tablist" aria-orientation="vertical" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 md:mx-0 md:flex-col md:overflow-visible md:px-0 md:pb-0">
          {tabs.map((t) => {
            const active = t.id === tab;
            return (
              <button
                key={t.id}
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={active}
                aria-controls={`panel-${t.id}`}
                onClick={() => select(t.id)}
                className={cn(
                  "flex shrink-0 items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-colors",
                  active ? "bg-accent-soft text-accent-ink" : "text-muted hover:bg-surface-2 hover:text-fg",
                )}
              >
                <t.icon size={16} className="mt-0.5 shrink-0" />
                <span className="min-w-0">
                  <span className={cn("block text-sm font-medium whitespace-nowrap", active ? "text-accent-ink" : "text-fg")}>{t.label}</span>
                  <span className="hidden text-xs text-muted md:block">{t.hint}</span>
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Every panel stays mounted, so switching tabs never throws away unsaved input. */}
      <div className="min-w-0 max-w-3xl">
        <SettingsForm tab={tab} initial={p.settings} initialCatalog={p.catalog} emailAccounts={p.emailAccounts} />
        <SecuritySettings tab={tab} me={p.me} minLength={p.minLength} apiKeys={p.apiKeys} workflows={p.workflows} users={p.users} config={p.config} />
      </div>
    </div>
  );
}
