import { z } from "zod";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { readJson, route } from "@/lib/api";
import { createWorkflow, getAgent, listAgents } from "@/lib/repo";
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "@/lib/llm/models";

export const GET = route(async () => listAgents());

const CreateAgent = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(1000).default(""),
  defaultProvider: z.enum(["anthropic", "openai", "ollama"]).default(DEFAULT_PROVIDER),
  defaultModel: z.string().min(1).default(DEFAULT_MODEL),
  systemPrompt: z.string().default(""),
});

export const POST = route(async (req: Request) => {
  const body = CreateAgent.parse(await readJson(req));
  const id = nanoid();
  db.insert(schema.agents).values({ id, ...body }).run();
  createWorkflow(id, "Main workflow");
  return getAgent(id);
});
