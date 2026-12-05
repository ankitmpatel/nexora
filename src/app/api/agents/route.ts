import { z } from "zod";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { readJson, route } from "@/lib/api";
import { createWorkflow, getAgent, listAgents } from "@/lib/repo";
import { PROVIDER_IDS } from "@/lib/llm/models";
import { getSetting } from "@/lib/settings";

export const GET = route(async () => listAgents());

const CreateAgent = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(1000).default(""),
  defaultProvider: z.enum(PROVIDER_IDS).optional(),
  defaultModel: z.string().min(1).optional(),
  systemPrompt: z.string().default(""),
});

export const POST = route(async (req: Request) => {
  const body = CreateAgent.parse(await readJson(req));
  const id = nanoid();
  // Without a model, use the default from Settings → Models & providers.
  const model = body.defaultProvider
    ? { defaultProvider: body.defaultProvider, defaultModel: body.defaultModel ?? getSetting("default_model")! }
    : { defaultProvider: getSetting("default_provider")!, defaultModel: body.defaultModel ?? getSetting("default_model")! };
  db.insert(schema.agents).values({ id, ...body, ...model }).run();
  createWorkflow(id, "Main workflow");
  return getAgent(id);
});
