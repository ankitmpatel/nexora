import { db, schema } from "@/db/client";
import { route } from "@/lib/api";
import { listKnowledgeBases } from "@/lib/rag/kb";
import { listMcpServers } from "@/lib/mcp";

/** Lookup data for editor dropdowns. */
export const GET = route(async () => ({
  knowledgeBases: listKnowledgeBases().map((k) => ({ id: k.id, name: k.name })),
  workflows: db.select({ id: schema.workflows.id, name: schema.workflows.name, agentId: schema.workflows.agentId }).from(schema.workflows).all(),
  mcpServers: listMcpServers().map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, tools: (s.tools ?? []).map((t) => t.name), lastError: s.lastError })),
}));
