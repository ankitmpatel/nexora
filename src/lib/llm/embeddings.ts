import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import { OpenAIEmbeddings } from "@langchain/openai";
import { OllamaEmbeddings } from "@langchain/ollama";
import { getSetting } from "@/lib/settings";
import type { EmbeddingProviderId } from "./models";
import { ProviderConfigError } from "./providers";
import { LocalEmbeddings } from "./localEmbeddings";

/**
 * OpenAI-compatible embeddings use their own key/base URL when one is set, so chat can point at a
 * provider without embeddings (e.g. Groq) while embeddings go to OpenAI, Jina, Mistral, etc.
 */
function openAiEmbeddingTarget() {
  const ownKey = getSetting("embedding_api_key");
  if (ownKey) return { apiKey: ownKey, baseURL: getSetting("embedding_base_url") };
  return { apiKey: getSetting("openai_api_key"), baseURL: getSetting("embedding_base_url") ?? getSetting("openai_base_url") };
}

function create(provider: string, model: string): EmbeddingsInterface {
  if (provider === "local") return new LocalEmbeddings();
  if (provider === "openai") {
    const { apiKey, baseURL } = openAiEmbeddingTarget();
    if (!apiKey && !baseURL) throw new ProviderConfigError("No API key for OpenAI-compatible embeddings. Add one under Settings → Embeddings, or switch this knowledge base to Built-in.");
    return new OpenAIEmbeddings({ model, apiKey: apiKey ?? "not-needed", configuration: baseURL ? { baseURL } : undefined });
  }
  // Local server: a refused connection won't fix itself, so don't sit through 6 backoff retries.
  if (provider === "ollama") return new OllamaEmbeddings({ model, baseUrl: getSetting("ollama_base_url"), maxRetries: 1 });
  throw new ProviderConfigError(`Unsupported embedding provider: ${provider}`);
}

function explain(provider: string, model: string, err: unknown): Error {
  const msg = (err instanceof Error ? err.message : String(err)).replace(/\s*Troubleshooting URL:[\s\S]*$/, "").replace(/\.$/, "");
  if (provider === "openai") {
    const { baseURL } = openAiEmbeddingTarget();
    const host = baseURL ? new URL(baseURL).host : "api.openai.com";
    const hint = host.includes("groq.com")
      ? " Groq has no embeddings API. Switch this knowledge base to Built-in, or set a separate embeddings key and base URL under Settings."
      : "";
    return new ProviderConfigError(`Embedding with "${model}" via ${host} failed: ${msg}.${hint}`);
  }
  if (provider === "ollama") {
    const url = getSetting("ollama_base_url");
    if (/fetch failed|ECONNREFUSED/i.test(msg)) {
      return new ProviderConfigError(`Can't reach Ollama at ${url}. Start Ollama and run \`ollama pull ${model}\`, or switch this knowledge base to Built-in.`);
    }
    return new ProviderConfigError(`Ollama embedding with "${model}" failed: ${msg}`);
  }
  return err instanceof Error ? err : new Error(msg);
}

/** Embeddings for a knowledge base. Anthropic has no embeddings API. */
export function getEmbeddings(provider: EmbeddingProviderId | string, model: string): EmbeddingsInterface {
  const inner = create(provider, model);
  if (provider === "local") return inner;
  return {
    embedDocuments: (texts) => inner.embedDocuments(texts).catch((e) => Promise.reject(explain(provider, model, e))),
    embedQuery: (text) => inner.embedQuery(text).catch((e) => Promise.reject(explain(provider, model, e))),
  };
}
