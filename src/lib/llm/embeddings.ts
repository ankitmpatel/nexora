import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import { OpenAIEmbeddings } from "@langchain/openai";
import { OllamaEmbeddings } from "@langchain/ollama";
import { getSetting } from "@/lib/settings";
import { ProviderConfigError } from "./providers";

/** Anthropic has no embeddings API, so embeddings come from OpenAI(-compatible) or Ollama. */
export function getEmbeddings(provider: string, model: string): EmbeddingsInterface {
  if (provider === "openai") {
    const apiKey = getSetting("openai_api_key");
    const baseURL = getSetting("openai_base_url");
    if (!apiKey && !baseURL) throw new ProviderConfigError("OpenAI API key is required for OpenAI embeddings.");
    return new OpenAIEmbeddings({ model, apiKey: apiKey ?? "not-needed", configuration: baseURL ? { baseURL } : undefined });
  }
  if (provider === "ollama") {
    return new OllamaEmbeddings({ model, baseUrl: getSetting("ollama_base_url") });
  }
  throw new ProviderConfigError(`Unsupported embedding provider: ${provider}`);
}
