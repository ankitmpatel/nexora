import type { ProviderId } from "@/engine/types";

/** Suggested models per provider (users can type any model id). Client-safe. */
export const MODEL_SUGGESTIONS: Record<ProviderId, string[]> = {
  anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"],
  openai: ["gpt-5", "gpt-5-mini", "gpt-4.1", "gpt-4o-mini"],
  ollama: ["llama3.2", "qwen2.5", "mistral"],
};

export const EMBEDDING_PROVIDER_IDS = ["local", "openai", "ollama"] as const;
export type EmbeddingProviderId = (typeof EMBEDDING_PROVIDER_IDS)[number];

export const EMBEDDING_PROVIDERS: { id: EmbeddingProviderId; label: string }[] = [
  { id: "local", label: "Built-in (no API key)" },
  { id: "openai", label: "OpenAI / compatible" },
  { id: "ollama", label: "Ollama (local)" },
];

export const EMBEDDING_SUGGESTIONS: Record<EmbeddingProviderId, string[]> = {
  local: ["lexical-v1"],
  openai: ["text-embedding-3-small", "text-embedding-3-large"],
  ollama: ["nomic-embed-text", "mxbai-embed-large"],
};

export const PROVIDERS: { id: ProviderId; label: string }[] = [
  { id: "anthropic", label: "Anthropic" },
  { id: "openai", label: "OpenAI / compatible" },
  { id: "ollama", label: "Ollama (local)" },
];

export const PROVIDER_IDS = ["anthropic", "openai", "ollama"] as const satisfies readonly ProviderId[];
export const providerLabel = (id: string) => PROVIDERS.find((p) => p.id === id)?.label ?? id;

/**
 * Why a credential can't work, or undefined when it looks usable. Client-safe, so the settings
 * form can warn while typing. Catches Claude subscription OAuth tokens (`sk-ant-oat…`, e.g. from
 * `claude setup-token`): the API refuses them as `x-api-key`, and they're only for Claude Code and claude.ai.
 */
export function credentialProblem(key: string, value: string | undefined): string | undefined {
  if (key === "anthropic_api_key" && value?.trim().startsWith("sk-ant-oat")) {
    return "This is a Claude subscription token (sk-ant-oat…, e.g. from `claude setup-token`), not an API key. It only works with Claude Code and claude.ai. Create an API key (sk-ant-api03-…) at console.anthropic.com → Settings → API Keys.";
  }
  return undefined;
}

/** Fallbacks when no default is chosen in Settings → Models. */
export const DEFAULT_PROVIDER: ProviderId = "anthropic";
export const DEFAULT_MODEL = "claude-opus-5-5";

// ---- Model catalog, as served by /api/models (client-safe types) ----

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  /** Off = runs that use this provider fail fast, and pickers mark it as off. */
  enabled: boolean;
  /** Has the credentials it needs (Ollama needs none). */
  configured: boolean;
  host: string;
  lastError: string | null;
  checkedAt: number | null;
}

export interface ModelUsage {
  /** Agents whose default model this is. */
  agents: { id: string; name: string }[];
  /** Workflows with nodes that run this model (set on the node, or inherited from the agent default). */
  workflows: { id: string; name: string; agentId: string; nodes: number }[];
}

export interface CatalogModel {
  provider: ProviderId;
  model: string;
  label: string;
  /** Offered in model pickers. */
  enabled: boolean;
  source: "builtin" | "discovered" | "custom";
  /** Listed by the provider on the last refresh; null = never checked. */
  available: boolean | null;
  /** False for a model that agents or workflows reference but the catalog doesn't hold. */
  inCatalog: boolean;
  usage: ModelUsage;
}

export interface ModelCatalog {
  providers: ProviderStatus[];
  models: CatalogModel[];
  /** Default for new agents. */
  defaults: { provider: ProviderId; model: string };
}
