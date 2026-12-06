import { z } from "zod";
import type { NextRequest } from "next/server";
import { db, schema } from "@/db/client";
import { readJson, route } from "@/lib/api";
import { getAgent, getWorkflow } from "@/lib/repo";
import { listKnowledgeBases } from "@/lib/rag/kb";
import { listMcpServers } from "@/lib/mcp";
import { listEmailAccounts } from "@/lib/emailAccounts";
import { runAssistant, type AssistantEvent } from "@/lib/assistant";
import type { ProviderId } from "@/engine/types";
import { getSetting } from "@/lib/settings";

type Ctx = RouteContext<"/api/workflows/[id]/assistant">;

/** What the dock's model menu needs: the agent's default and which providers are set up. */
export const GET = route(async (_req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const agent = getAgent(getWorkflow(id).agentId);
  const openaiBase = getSetting("openai_base_url");
  return {
    agentDefault: { provider: agent.defaultProvider, model: agent.defaultModel },
    providers: {
      anthropic: { configured: Boolean(getSetting("anthropic_api_key")) },
      openai: { configured: Boolean(getSetting("openai_api_key") || openaiBase), host: openaiBase ? new URL(openaiBase).host : "api.openai.com" },
      ollama: { configured: true, host: new URL(getSetting("ollama_base_url") ?? "http://localhost:11434").host },
    },
  };
});

const Body = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20_000) })).min(1).max(40),
  graph: z.object({
    nodes: z.array(
      z.object({
        id: z.string().min(1),
        type: z.string().min(1),
        position: z.object({ x: z.number(), y: z.number() }),
        data: z.object({ label: z.string().optional(), config: z.record(z.string(), z.unknown()) }),
      }),
    ),
    edges: z.array(z.object({ id: z.string(), source: z.string(), target: z.string(), sourceHandle: z.string().nullish(), targetHandle: z.string().nullish() })),
  }),
  name: z.string().max(100),
  description: z.string().max(1000).default(""),
  /** Optional model override; empty = the agent's default model. */
  provider: z.enum(["anthropic", "openai", "ollama"]).optional(),
  model: z.string().max(200).optional(),
});

/** Provider errors that the model menu can fix get a hint pointing there. */
function explain(e: unknown): string {
  const msg = (e instanceof Error ? e.message : String(e)).replace(/\s*Troubleshooting URL:[\s\S]*$/, "").trim();
  if (/\b413\b|request too large|context length|maximum context|too many tokens/i.test(msg)) {
    return `${msg}\n\nThis model's limits are too small for the assistant. Pick a larger model with the model menu (gear icon) above.`;
  }
  if (/per day|\bTPD\b|quota/i.test(msg)) return `${msg}\n\nPick another model or provider with the model menu (gear icon) above.`;
  return msg;
}

/**
 * Workflow-building assistant. Streams newline-delimited JSON events: `step` per tool call,
 * `graph` after every change (the editor applies it live), then `done` or `error`.
 * Nothing is saved here; the editor's autosave persists what the user keeps.
 */
export const POST = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const wf = getWorkflow(id);
  const agent = getAgent(wf.agentId);
  const body = Body.parse(await readJson(req));

  const lookups = {
    knowledgeBases: listKnowledgeBases().map((k) => ({ id: k.id, name: k.name })),
    workflows: db
      .select({ id: schema.workflows.id, name: schema.workflows.name })
      .from(schema.workflows)
      .all()
      .filter((w) => w.id !== id),
    mcpServers: listMcpServers()
      .filter((s) => s.enabled)
      .map((s) => ({ id: s.id, name: s.name, tools: (s.tools ?? []).map((t) => t.name) })),
    emailAccounts: listEmailAccounts().map((a) => ({ id: a.id, name: a.name })),
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: AssistantEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          // client went away
        }
      };
      try {
        const { reply, draft } = await runAssistant({
          messages: body.messages,
          name: body.name,
          description: body.description,
          graph: { nodes: body.graph.nodes, edges: body.graph.edges },
          model:
            body.provider && body.model?.trim()
              ? { provider: body.provider, model: body.model.trim() }
              : { provider: agent.defaultProvider as ProviderId, model: agent.defaultModel },
          lookups,
          emit,
          signal: req.signal,
        });
        emit({ type: "done", reply: reply || (draft.changed ? "Done." : "I didn't change anything."), changed: draft.changed });
      } catch (e) {
        if (!req.signal.aborted) emit({ type: "error", message: explain(e) });
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
});
