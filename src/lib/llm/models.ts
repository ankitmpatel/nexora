import type { ProviderId } from "@/engine/types";

/** Suggested models per provider (users can type any model id). Client-safe. */
export const MODEL_SUGGESTIONS: Record<ProviderId, string[]> = {
  anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"],
  openai: ["gpt-5", "gpt-5-mini", "gpt-4.1", "gpt-4o-mini"],
  ollama: ["llama3.2", "qwen2.5", "mistral"],
};

export const EMBEDDING_SUGGESTIONS: Record<"openai" | "ollama", string[]> = {
  openai: ["text-embedding-3-small", "text-embedding-3-large"],
  ollama: ["nomic-embed-text", "mxbai-embed-large"],
};

export const PROVIDERS: { id: ProviderId; label: string }[] = [
  { id: "anthropic", label: "Anthropic" },
  { id: "openai", label: "OpenAI / compatible" },
  { id: "ollama", label: "Ollama (local)" },
];

export const DEFAULT_PROVIDER: ProviderId = "anthropic";
export const DEFAULT_MODEL = "claude-opus-5-5";
