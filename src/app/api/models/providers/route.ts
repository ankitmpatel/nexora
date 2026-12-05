import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { getCatalog, setProviderEnabled } from "@/lib/llm/catalog";

/** Turn a provider on or off for every agent and workflow. */
export const PATCH = route(async (req: Request) => {
  const body = z.object({ provider: z.string().min(1), enabled: z.boolean() }).parse(await readJson(req));
  setProviderEnabled(body.provider, body.enabled);
  return getCatalog();
});
