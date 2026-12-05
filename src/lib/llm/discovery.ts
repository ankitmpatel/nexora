import type { ProviderId } from "@/engine/types";
import { getSetting } from "@/lib/settings";
import { ProviderConfigError } from "./errors";
import { credentialProblem } from "./models";

export interface DiscoveredModel {
  id: string;
  label: string;
}

const TIMEOUT_MS = 15_000;

export const openAiBaseUrl = () => (getSetting("openai_base_url") ?? "https://api.openai.com/v1").replace(/\/+$/, "");
export const ollamaBaseUrl = () => (getSetting("ollama_base_url") ?? "http://127.0.0.1:11434").replace(/\/+$/, "");

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const host = new URL(url).host;
    if (e instanceof Error && e.name === "TimeoutError") throw new ProviderConfigError(`${host} did not answer within ${TIMEOUT_MS / 1000}s.`);
    throw new ProviderConfigError(`Can't reach ${host}.`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } | string; message?: string } | null;
    const detail = typeof body?.error === "string" ? body.error : (body?.error?.message ?? body?.message);
    throw new ProviderConfigError(`${res.status} ${res.statusText}${detail ? `: ${detail}` : ""}`);
  }
  return res.json();
}

async function anthropicModels(): Promise<DiscoveredModel[]> {
  const apiKey = getSetting("anthropic_api_key");
  if (!apiKey) throw new ProviderConfigError("Add an Anthropic API key first.");
  const problem = credentialProblem("anthropic_api_key", apiKey);
  if (problem) throw new ProviderConfigError(problem);
  const out: DiscoveredModel[] = [];
  let after: string | undefined;
  // Paginated; a handful of pages at most.
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ limit: "1000", ...(after ? { after_id: after } : {}) });
    const body = (await getJson(`https://api.anthropic.com/v1/models?${qs}`, { "x-api-key": apiKey, "anthropic-version": "2023-06-01" })) as {
      data: { id: string; display_name?: string }[];
      has_more?: boolean;
      last_id?: string;
    };
    out.push(...body.data.map((m) => ({ id: m.id, label: m.display_name ?? "" })));
    if (!body.has_more || !body.last_id) break;
    after = body.last_id;
  }
  return out;
}

/** api.openai.com lists audio, image, and moderation models too; those can't chat. */
const OPENAI_NON_CHAT = /embed|whisper|tts|dall-e|davinci|babbage|moderation|transcribe|realtime|audio|image|search|sora/i;

async function openAiModels(): Promise<DiscoveredModel[]> {
  const apiKey = getSetting("openai_api_key");
  const base = openAiBaseUrl();
  if (!apiKey && !getSetting("openai_base_url")) throw new ProviderConfigError("Add an OpenAI API key or a base URL first.");
  const body = (await getJson(`${base}/models`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {})) as { data?: { id: string; name?: string }[] };
  const isOpenAI = new URL(base).host === "api.openai.com";
  return (body.data ?? [])
    .filter((m) => (isOpenAI ? !OPENAI_NON_CHAT.test(m.id) : !/embed/i.test(m.id)))
    .map((m) => ({ id: m.id, label: m.name && m.name !== m.id ? m.name : "" }));
}

async function ollamaModels(): Promise<DiscoveredModel[]> {
  const base = ollamaBaseUrl();
  let body: { models?: { name: string; details?: { family?: string; families?: string[]; parameter_size?: string } }[] };
  try {
    body = (await getJson(`${base}/api/tags`)) as typeof body;
  } catch (e) {
    if (e instanceof ProviderConfigError && e.message.startsWith("Can't reach")) throw new ProviderConfigError(`Can't reach Ollama at ${new URL(base).host}. Is it running?`);
    throw e;
  }
  return (body.models ?? [])
    .filter((m) => !/embed/i.test(m.name) && !(m.details?.families ?? [m.details?.family]).some((f) => f && /bert/i.test(f)))
    .map((m) => ({
      // "llama3.2:latest" and "llama3.2" are the same model; keep the short form nodes already use.
      id: m.name.replace(/:latest$/, ""),
      label: [m.details?.parameter_size, m.details?.family].filter(Boolean).join(" · "),
    }));
}

/** Chat models the provider offers right now. Throws ProviderConfigError with a readable message. */
export function fetchProviderModels(provider: ProviderId): Promise<DiscoveredModel[]> {
  switch (provider) {
    case "anthropic":
      return anthropicModels();
    case "openai":
      return openAiModels();
    case "ollama":
      return ollamaModels();
    default:
      throw new ProviderConfigError(`Unknown provider: ${String(provider)}`);
  }
}
