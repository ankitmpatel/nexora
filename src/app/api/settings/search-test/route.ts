import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { webSearch } from "@/lib/web";

/** Body: the form's search settings. Empty key/URL = the saved one. Runs one small search. */
const Body = z.object({
  search_provider: z.string().max(40).optional(),
  search_api_key: z.string().max(4000).optional(),
  search_base_url: z.string().max(4000).optional(),
});

export const POST = route(async (req: Request) => {
  const b = Body.parse(await readJson(req));
  try {
    const results = await webSearch("open source workflow automation", 3, undefined, { provider: b.search_provider, apiKey: b.search_api_key, baseUrl: b.search_base_url });
    return { ok: true, count: results.length, first: results[0]?.title ?? null };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
});
