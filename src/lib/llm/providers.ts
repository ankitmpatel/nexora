import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";
import { ChatOllama } from "@langchain/ollama";
import type { ProviderId } from "@/engine/types";
import { getSetting } from "@/lib/settings";
import { ProviderConfigError } from "./errors";
import { isProviderEnabled } from "./catalog";
import { MODEL_METADATA, credentialProblem, providerLabel } from "./models";

export { ProviderConfigError };

export interface ModelSpec {
  provider: ProviderId;
  model: string;
  /** Ignored for Anthropic: current Claude models reject sampling parameters. */
  temperature?: number;
  maxTokens?: number;
}

export function getChatModel(spec: ModelSpec): BaseChatModel {
  const maxTokens = spec.maxTokens ?? 16000;
  const metadata = { [MODEL_METADATA.provider]: spec.provider, [MODEL_METADATA.model]: spec.model };
  if (!isProviderEnabled(spec.provider)) {
    throw new ProviderConfigError(`${providerLabel(spec.provider)} is turned off (Settings → Models & providers). Turn it on, or pick a model from another provider.`);
  }
  switch (spec.provider) {
    case "anthropic": {
      const apiKey = getSetting("anthropic_api_key");
      if (!apiKey) throw new ProviderConfigError("Anthropic API key is not set (Settings → Anthropic API key).");
      const problem = credentialProblem("anthropic_api_key", apiKey);
      if (problem) throw new ProviderConfigError(problem);
      return new ChatAnthropic({ model: spec.model, apiKey, maxTokens, metadata });
    }
    case "openai": {
      const apiKey = getSetting("openai_api_key");
      const baseURL = getSetting("openai_base_url");
      if (!apiKey && !baseURL) throw new ProviderConfigError("OpenAI API key is not set (Settings → OpenAI API key).");
      return new ChatOpenAI({
        model: spec.model,
        metadata,
        apiKey: apiKey ?? "not-needed",
        maxTokens,
        ...(spec.temperature !== undefined ? { temperature: spec.temperature } : {}),
        configuration: baseURL ? { baseURL } : undefined,
      });
    }
    case "ollama":
      return new ChatOllama({
        model: spec.model,
        metadata,
        baseUrl: getSetting("ollama_base_url"),
        ...(spec.temperature !== undefined ? { temperature: spec.temperature } : {}),
      });
    default:
      throw new ProviderConfigError(`Unknown provider: ${String(spec.provider)}`);
  }
}
