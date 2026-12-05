import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { ProviderId } from "@/engine/types";
import { NODE_META_MAP } from "@/engine/nodes/meta";
import { getSetting } from "@/lib/settings";
import { HttpError } from "@/lib/api";
import { fetchProviderModels, ollamaBaseUrl, openAiBaseUrl, type DiscoveredModel } from "./discovery";
import { ProviderConfigError } from "./errors";
import { builtinPrice } from "./pricing";
import {
  MODEL_SUGGESTIONS,
  PROVIDER_IDS,
  PROVIDERS,
  providerLabel,
  type CatalogModel,
  type ModelCatalog,
  type ModelUsage,
  type ProviderStatus,
} from "./models";

const key = (provider: string, model: string) => `${provider}\u0000${model}`;
const isProvider = (id: string): id is ProviderId => (PROVIDER_IDS as readonly string[]).includes(id);

/** Which models agents and workflows actually run: node settings, falling back to the agent default. */
export function modelUsage(): Map<string, ModelUsage> {
  const usage = new Map<string, ModelUsage>();
  const at = (provider: string, model: string) => {
    const k = key(provider, model);
    if (!usage.has(k)) usage.set(k, { agents: [], workflows: [] });
    return usage.get(k)!;
  };
  const agents = db.select().from(schema.agents).all();
  const byId = new Map(agents.map((a) => [a.id, a]));
  for (const a of agents) at(a.defaultProvider, a.defaultModel).agents.push({ id: a.id, name: a.name });

  for (const wf of db.select().from(schema.workflows).all()) {
    const agent = byId.get(wf.agentId);
    if (!agent) continue;
    const counts = new Map<string, { provider: string; model: string; nodes: number }>();
    for (const n of wf.graph.nodes) {
      if (!NODE_META_MAP[n.type]?.fields.some((f) => f.kind === "model")) continue;
      const c = n.data.config ?? {};
      // Mirrors modelSpec() in engine/nodes/ai.ts: each half falls back on its own.
      const provider = (c.provider as string) || agent.defaultProvider;
      const model = (c.model as string) || agent.defaultModel;
      const k = key(provider, model);
      const entry = counts.get(k) ?? { provider, model, nodes: 0 };
      entry.nodes++;
      counts.set(k, entry);
    }
    for (const { provider, model, nodes } of counts.values()) at(provider, model).workflows.push({ id: wf.id, name: wf.name, agentId: wf.agentId, nodes });
  }
  return usage;
}

/**
 * First time a provider is seen: create its row and seed the catalog with the built-in
 * suggestions (not for Ollama or an OpenAI-compatible host: what they serve differs) plus every
 * model already in use, so pickers keep showing what agents and workflows run today.
 */
function ensureSeeded() {
  const have = new Set(db.select({ id: schema.llmProviders.id }).from(schema.llmProviders).all().map((r) => r.id));
  const missing = PROVIDER_IDS.filter((p) => !have.has(p));
  if (!missing.length) return;
  const inUse = [...modelUsage().keys()].map((k) => k.split("\u0000") as [string, string]);
  db.transaction((tx) => {
    for (const p of missing) {
      tx.insert(schema.llmProviders).values({ id: p, enabled: true }).onConflictDoNothing().run();
      // Built-in ids only mean something at the provider itself, not at an OpenAI-compatible host.
      if (p === "anthropic" || (p === "openai" && hostOf(openAiBaseUrl()) === "api.openai.com")) {
        for (const model of MODEL_SUGGESTIONS[p]) tx.insert(schema.llmModels).values({ provider: p, model, enabled: true, source: "builtin" }).onConflictDoNothing().run();
      }
      for (const [provider, model] of inUse) {
        if (provider === p) tx.insert(schema.llmModels).values({ provider: p, model, enabled: true, source: "custom" }).onConflictDoNothing().run();
      }
    }
  });
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function isProviderEnabled(provider: string): boolean {
  return db.select({ enabled: schema.llmProviders.enabled }).from(schema.llmProviders).where(eq(schema.llmProviders.id, provider)).get()?.enabled ?? true;
}

export function providerStatuses(): ProviderStatus[] {
  ensureSeeded();
  const rows = new Map(db.select().from(schema.llmProviders).all().map((r) => [r.id, r]));
  return PROVIDERS.map(({ id, label }) => {
    const row = rows.get(id);
    const configured = id === "anthropic" ? Boolean(getSetting("anthropic_api_key")) : id === "openai" ? Boolean(getSetting("openai_api_key") || getSetting("openai_base_url")) : true;
    const host = id === "anthropic" ? "api.anthropic.com" : id === "openai" ? hostOf(openAiBaseUrl()) : hostOf(ollamaBaseUrl());
    return { id, label, enabled: row?.enabled ?? true, configured, host, lastError: row?.lastError ?? null, checkedAt: row?.checkedAt ?? null };
  });
}

export function getCatalog(): ModelCatalog {
  const providers = providerStatuses();
  const usage = modelUsage();
  const empty = (): ModelUsage => ({ agents: [], workflows: [] });
  const models: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const r of db.select().from(schema.llmModels).all()) {
    if (!isProvider(r.provider)) continue;
    const k = key(r.provider, r.model);
    seen.add(k);
    models.push({ provider: r.provider, model: r.model, label: r.label, enabled: r.enabled, source: r.source, available: r.available, inCatalog: true, usage: usage.get(k) ?? empty(), ...catalogPrice(r) });
  }
  // Referenced somewhere but not in the catalog (typed in a node, or set by the assistant).
  for (const [k, u] of usage) {
    if (seen.has(k)) continue;
    const [provider, model] = k.split("\u0000");
    if (isProvider(provider)) models.push({ provider, model, label: "", enabled: false, source: "custom", available: null, inCatalog: false, usage: u, ...catalogPrice({ provider, model }) });
  }
  models.sort((a, b) => a.provider.localeCompare(b.provider) || Number(b.enabled) - Number(a.enabled) || a.model.localeCompare(b.model));
  const provider = getSetting("default_provider")!;
  return { providers, models, defaults: { provider: isProvider(provider) ? provider : "anthropic", model: getSetting("default_model")! } };
}

/** Mirrors priceFor() in pricing.ts, from a row already loaded. */
function catalogPrice(r: { provider: string; model: string; inputPrice?: number | null; outputPrice?: number | null; cacheReadPrice?: number | null; cacheWritePrice?: number | null }): Pick<CatalogModel, "price" | "priceSource"> {
  if (r.inputPrice != null && r.outputPrice != null) {
    return { price: { input: r.inputPrice, output: r.outputPrice, cacheRead: r.cacheReadPrice ?? undefined, cacheWrite: r.cacheWritePrice ?? undefined }, priceSource: "custom" };
  }
  const builtin = builtinPrice(r.provider, r.model);
  return { price: builtin, priceSource: builtin ? (r.provider === "ollama" ? "free" : "builtin") : null };
}

function assertProvider(provider: string): asserts provider is ProviderId {
  if (!isProvider(provider)) throw new HttpError(400, `Unknown provider: ${provider}`);
}

export function setProviderEnabled(provider: string, enabled: boolean) {
  assertProvider(provider);
  ensureSeeded();
  db.update(schema.llmProviders).set({ enabled }).where(eq(schema.llmProviders.id, provider)).run();
}

/** Enable or disable a model; a model not yet in the catalog is added as custom. */
export function setModelEnabled(provider: string, model: string, enabled: boolean) {
  assertProvider(provider);
  ensureSeeded();
  db.insert(schema.llmModels)
    .values({ provider, model, enabled, source: "custom" })
    .onConflictDoUpdate({ target: [schema.llmModels.provider, schema.llmModels.model], set: { enabled } })
    .run();
}

export function addModel(provider: string, model: string, label = "") {
  assertProvider(provider);
  const id = model.trim();
  if (!id) throw new HttpError(400, "Model id is required");
  ensureSeeded();
  db.insert(schema.llmModels)
    .values({ provider, model: id, label, enabled: true, source: "custom" })
    .onConflictDoUpdate({ target: [schema.llmModels.provider, schema.llmModels.model], set: { enabled: true, ...(label ? { label } : {}) } })
    .run();
}

/** Only typed-in models can be removed; built-in and discovered ones are switched off instead. */
export function removeModel(provider: string, model: string) {
  const where = and(eq(schema.llmModels.provider, provider), eq(schema.llmModels.model, model));
  const row = db.select().from(schema.llmModels).where(where).get();
  if (!row) return;
  if (row.source !== "custom") throw new HttpError(400, "Only custom models can be removed. Turn this one off instead.");
  db.delete(schema.llmModels).where(where).run();
}

export interface RefreshResult {
  ok: boolean;
  found: number;
  added: number;
  error?: string;
}

/**
 * Fetch the provider's model list: new models are added switched off (for Ollama, which only lists
 * what's installed locally, they're switched on when nothing else is), and every catalog entry is
 * marked as listed or not.
 */
export async function refreshProviderModels(provider: string): Promise<RefreshResult> {
  assertProvider(provider);
  ensureSeeded();
  const setStatus = (lastError: string | null) => db.update(schema.llmProviders).set({ lastError, checkedAt: Date.now() }).where(eq(schema.llmProviders.id, provider)).run();
  let found: DiscoveredModel[];
  try {
    found = await fetchProviderModels(provider);
  } catch (e) {
    const msg = e instanceof ProviderConfigError ? e.message : `${providerLabel(provider)}: ${e instanceof Error ? e.message : String(e)}`;
    setStatus(msg);
    return { ok: false, found: 0, added: 0, error: msg };
  }
  const existing = db.select().from(schema.llmModels).where(eq(schema.llmModels.provider, provider)).all();
  const known = new Set(existing.map((r) => r.model));
  const autoEnable = provider === "ollama" && !existing.some((r) => r.enabled);
  const listed = new Set(found.map((m) => m.id));
  let added = 0;
  db.transaction((tx) => {
    for (const r of existing) {
      tx.update(schema.llmModels)
        .set({ available: listed.has(r.model) })
        .where(and(eq(schema.llmModels.provider, provider), eq(schema.llmModels.model, r.model)))
        .run();
    }
    for (const m of found) {
      if (known.has(m.id)) {
        if (m.label) {
          tx.update(schema.llmModels)
            .set({ label: m.label })
            .where(and(eq(schema.llmModels.provider, provider), eq(schema.llmModels.model, m.id), eq(schema.llmModels.label, "")))
            .run();
        }
        continue;
      }
      known.add(m.id);
      tx.insert(schema.llmModels).values({ provider, model: m.id, label: m.label, enabled: autoEnable, source: "discovered", available: true }).run();
      added++;
    }
  });
  setStatus(null);
  return { ok: true, found: found.length, added };
}
