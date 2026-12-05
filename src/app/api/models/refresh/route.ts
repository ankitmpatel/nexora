import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { getCatalog, refreshProviderModels } from "@/lib/llm/catalog";

/** Check the provider's connection and pull its current model list. */
export const POST = route(async (req: Request) => {
  const { provider } = z.object({ provider: z.string().min(1) }).parse(await readJson(req));
  const result = await refreshProviderModels(provider);
  return { result, catalog: getCatalog() };
});
