import { z } from "zod";
import { currentSession, readJson, route } from "@/lib/api";
import { createApiKey, listApiKeys } from "@/lib/auth/apiKeys";

/** Your API keys. Session only: a key can't be used to list or create keys. */
export const GET = route(async (req: Request) => ({ apiKeys: listApiKeys(currentSession(req).user.id) }));

const Body = z.object({
  name: z.string().trim().min(1, "Give the key a name").max(100),
  /** Null or omitted = every workflow. */
  workflowIds: z.array(z.string().max(100)).max(500).nullable().optional(),
  /** Null or omitted = never expires. */
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});

/** Creates a key. The response holds the full key; it can't be shown again. */
export const POST = route(async (req: Request) => {
  const { user } = currentSession(req);
  return createApiKey(user.id, Body.parse(await readJson(req)));
});
