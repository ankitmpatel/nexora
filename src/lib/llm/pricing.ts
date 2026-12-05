import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { BUILTIN_PRICES, type ModelPrice } from "./models";

export type { ModelPrice };

/** Token counts for one or more LLM calls. `inputTokens` includes cached tokens, as LangChain reports it. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * The price to charge for a model: one set in Settings → Models wins, then the built-in table, and
 * Ollama models run locally so they're free. Null when nothing is known (the cost is then left out).
 */
export function priceFor(provider: string, model: string): ModelPrice | null {
  const row = db
    .select({ input: schema.llmModels.inputPrice, output: schema.llmModels.outputPrice, cacheRead: schema.llmModels.cacheReadPrice, cacheWrite: schema.llmModels.cacheWritePrice })
    .from(schema.llmModels)
    .where(and(eq(schema.llmModels.provider, provider), eq(schema.llmModels.model, model)))
    .get();
  if (row?.input != null && row.output != null) {
    return { input: row.input, output: row.output, cacheRead: row.cacheRead ?? undefined, cacheWrite: row.cacheWrite ?? undefined };
  }
  return builtinPrice(provider, model);
}

export function builtinPrice(provider: string, model: string): ModelPrice | null {
  if (provider === "ollama") return { input: 0, output: 0 };
  return BUILTIN_PRICES[provider]?.[model] ?? null;
}

/**
 * USD for one call. Cached input is charged at the cache prices when the model has them, otherwise
 * at the input price (so a missing cache price overestimates rather than hides spend).
 */
export function costOf(usage: TokenUsage, price: ModelPrice): number {
  const cacheRead = Math.min(usage.cacheReadTokens, usage.inputTokens);
  const cacheWrite = Math.min(usage.cacheWriteTokens, usage.inputTokens - cacheRead);
  const uncached = usage.inputTokens - cacheRead - cacheWrite;
  const usd =
    uncached * price.input +
    cacheRead * (price.cacheRead ?? price.input) +
    cacheWrite * (price.cacheWrite ?? price.input) +
    usage.outputTokens * price.output;
  return usd / 1_000_000;
}

export function setModelPrice(provider: string, model: string, price: Partial<Record<keyof ModelPrice, number | null>>) {
  const set: Partial<typeof schema.llmModels.$inferInsert> = {};
  if ("input" in price) set.inputPrice = price.input ?? null;
  if ("output" in price) set.outputPrice = price.output ?? null;
  if ("cacheRead" in price) set.cacheReadPrice = price.cacheRead ?? null;
  if ("cacheWrite" in price) set.cacheWritePrice = price.cacheWrite ?? null;
  db.insert(schema.llmModels)
    .values({ provider, model, enabled: false, source: "custom", ...set })
    .onConflictDoUpdate({ target: [schema.llmModels.provider, schema.llmModels.model], set })
    .run();
}
