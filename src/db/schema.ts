import { sqliteTable, text, integer, blob, index } from "drizzle-orm/sqlite-core";
import type { WorkflowGraph } from "@/engine/types";

const now = () => Date.now();

export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  defaultProvider: text("default_provider").notNull().default("anthropic"),
  defaultModel: text("default_model").notNull().default("claude-opus-5-5"),
  systemPrompt: text("system_prompt").notNull().default(""),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

export const workflows = sqliteTable(
  "workflows",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    graph: text("graph_json", { mode: "json" }).$type<WorkflowGraph>().notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    recursionLimit: integer("recursion_limit").notNull().default(50),
    version: integer("version").notNull().default(1),
    createdAt: integer("created_at").notNull().$defaultFn(now),
    updatedAt: integer("updated_at").notNull().$defaultFn(now),
  },
  (t) => [index("workflows_agent_idx").on(t.agentId)],
);

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["queued", "running", "succeeded", "failed", "cancelled"] })
      .notNull()
      .default("queued"),
    trigger: text("trigger", { enum: ["manual", "webhook", "cron", "workflow"] })
      .notNull()
      .default("manual"),
    sessionId: text("session_id"),
    input: text("input_json", { mode: "json" }).$type<unknown>(),
    output: text("output_json", { mode: "json" }).$type<unknown>(),
    error: text("error"),
    startedAt: integer("started_at").notNull().$defaultFn(now),
    finishedAt: integer("finished_at"),
  },
  (t) => [index("runs_workflow_idx").on(t.workflowId, t.startedAt)],
);

export const runSteps = sqliteTable(
  "run_steps",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    nodeType: text("node_type").notNull(),
    status: text("status", { enum: ["running", "succeeded", "failed"] }).notNull(),
    input: text("input_json", { mode: "json" }).$type<unknown>(),
    output: text("output_json", { mode: "json" }).$type<unknown>(),
    error: text("error"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    startedAt: integer("started_at").notNull().$defaultFn(now),
    finishedAt: integer("finished_at"),
  },
  (t) => [index("run_steps_run_idx").on(t.runId, t.startedAt)],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    // Also used as the LangGraph thread_id prefix; messages live in the checkpointer.
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    createdAt: integer("created_at").notNull().$defaultFn(now),
    lastUsedAt: integer("last_used_at").notNull().$defaultFn(now),
  },
  (t) => [index("sessions_agent_idx").on(t.agentId)],
);

export const knowledgeBases = sqliteTable("knowledge_bases", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  embeddingProvider: text("embedding_provider").notNull(),
  embeddingModel: text("embedding_model").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
});

export const kbDocuments = sqliteTable(
  "kb_documents",
  {
    id: text("id").primaryKey(),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    content: text("content").notNull(),
    chunkCount: integer("chunk_count").notNull().default(0),
    createdAt: integer("created_at").notNull().$defaultFn(now),
  },
  (t) => [index("kb_documents_kb_idx").on(t.kbId)],
);

export const kbChunks = sqliteTable(
  "kb_chunks",
  {
    id: text("id").primaryKey(),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => kbDocuments.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    metadata: text("metadata_json", { mode: "json" }).$type<Record<string, unknown>>(),
    embedding: blob("embedding", { mode: "buffer" }).notNull(),
  },
  (t) => [index("kb_chunks_kb_idx").on(t.kbId)],
);

export type Agent = typeof agents.$inferSelect;
export type Workflow = typeof workflows.$inferSelect;
export type Run = typeof runs.$inferSelect;
export type RunStep = typeof runSteps.$inferSelect;
export type KnowledgeBase = typeof knowledgeBases.$inferSelect;
export type KbDocument = typeof kbDocuments.$inferSelect;
export type Session = typeof sessions.$inferSelect;
