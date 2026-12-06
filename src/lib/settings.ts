import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "@/lib/llm/models";

export const SETTING_KEYS = [
  "anthropic_api_key",
  "openai_api_key",
  "openai_base_url",
  "ollama_base_url",
  "embedding_provider",
  "embedding_model",
  "embedding_api_key",
  "embedding_base_url",
  "default_provider",
  "default_model",
  // Integrations: web search for the web_search tool/node, IMAP for the "email received" trigger.
  "search_provider",
  "search_api_key",
  "search_base_url",
  "imap_host",
  "imap_port",
  "imap_secure",
  "imap_user",
  "imap_password",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export const SECRET_KEYS: SettingKey[] = ["anthropic_api_key", "openai_api_key", "embedding_api_key", "search_api_key", "imap_password"];

const ENV_FALLBACK: Partial<Record<SettingKey, string>> = {
  anthropic_api_key: "ANTHROPIC_API_KEY",
  openai_api_key: "OPENAI_API_KEY",
  openai_base_url: "OPENAI_BASE_URL",
  ollama_base_url: "OLLAMA_BASE_URL",
  search_api_key: "SEARCH_API_KEY",
};

const DEFAULTS: Partial<Record<SettingKey, string>> = {
  ollama_base_url: "http://127.0.0.1:11434",
  embedding_provider: "local",
  embedding_model: "lexical-v1",
  default_provider: DEFAULT_PROVIDER,
  default_model: DEFAULT_MODEL,
  imap_port: "993",
  imap_secure: "true",
};

export function getSetting(key: SettingKey): string | undefined {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  if (row?.value) return row.value;
  const env = ENV_FALLBACK[key];
  if (env && process.env[env]) return process.env[env];
  return DEFAULTS[key];
}

export function setSettings(values: Partial<Record<SettingKey, string>>) {
  for (const [key, value] of Object.entries(values)) {
    if (!SETTING_KEYS.includes(key as SettingKey)) continue;
    if (value === undefined) continue;
    if (value === "") {
      db.delete(schema.settings).where(eq(schema.settings.key, key)).run();
    } else {
      db.insert(schema.settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
        .run();
    }
  }
}

/** Settings safe to send to the browser: secrets are masked. */
export function getPublicSettings() {
  const out: Record<string, { value: string; isSet: boolean; fromEnv: boolean }> = {};
  for (const key of SETTING_KEYS) {
    const stored = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get()?.value;
    const env = ENV_FALLBACK[key] ? process.env[ENV_FALLBACK[key]!] : undefined;
    const value = stored ?? env ?? DEFAULTS[key] ?? "";
    const secret = SECRET_KEYS.includes(key);
    out[key] = {
      value: secret ? (value ? `${value.slice(0, 7)}…${value.slice(-4)}` : "") : value,
      isSet: Boolean(value),
      fromEnv: !stored && Boolean(env),
    };
  }
  return out;
}
