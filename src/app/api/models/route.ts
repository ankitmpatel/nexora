import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { addModel, getCatalog, removeModel, setModelEnabled } from "@/lib/llm/catalog";
import { setModelPrice } from "@/lib/llm/pricing";

/** Model catalog: providers with their status, every known model, and where each one is used. */
export const GET = route(async () => getCatalog());

// Model ids can contain "/" and ":" (OpenRouter, Ollama tags), so they travel in the body, not the path.
const Ref = z.object({ provider: z.string().min(1), model: z.string().min(1).max(300) });

/** Add a model by id (a fine-tune, a new release, anything the provider list doesn't show). */
export const POST = route(async (req: Request) => {
  const body = Ref.extend({ label: z.string().max(200).default("") }).parse(await readJson(req));
  addModel(body.provider, body.model, body.label);
  return getCatalog();
});

const Usd = z.number().min(0).max(10_000).nullable().optional();

/** Turn a model on or off, and/or set its price (USD per million tokens; null = back to the built-in price). */
export const PATCH = route(async (req: Request) => {
  const body = Ref.extend({ enabled: z.boolean().optional(), price: z.object({ input: Usd, output: Usd, cacheRead: Usd, cacheWrite: Usd }).optional() }).parse(await readJson(req));
  if (body.enabled !== undefined) setModelEnabled(body.provider, body.model, body.enabled);
  if (body.price) setModelPrice(body.provider, body.model, body.price);
  return getCatalog();
});

export const DELETE = route(async (req: Request) => {
  const body = Ref.parse(await readJson(req));
  removeModel(body.provider, body.model);
  return getCatalog();
});
