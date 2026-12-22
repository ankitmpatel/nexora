import { sqliteTable, text, integer, real, blob, index, primaryKey, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { WorkflowGraph } from "@/engine/types";
import type { ChunkingConfig, DocumentMetadata } from "@/lib/rag/chunkingConfig";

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
    /** Record a span for every LLM and tool call (prompts, responses, latency, tokens, cost). */
    traceEnabled: integer("trace_enabled", { mode: "boolean" }).notNull().default(false),
    /** Keep a hash-chained audit log per run, plus who started it and the exact graph that ran. */
    auditEnabled: integer("audit_enabled", { mode: "boolean" }).notNull().default(false),
    /** The published version: `graph` is its graph, and a row in workflow_versions keeps it. */
    version: integer("version").notNull().default(1),
    /** The editor's unpublished changes; null when there are none. Triggers and runs never use it. */
    draftGraph: text("draft_graph_json", { mode: "json" }).$type<WorkflowGraph>(),
    /** Goes up on every draft save, publish, discard and restore: a save names the revision it was based on. */
    draftRevision: integer("draft_revision").notNull().default(0),
    /** Who last changed the draft (email), for the "changed elsewhere" message. */
    draftUpdatedBy: text("draft_updated_by"),
    createdAt: integer("created_at").notNull().$defaultFn(now),
    updatedAt: integer("updated_at").notNull().$defaultFn(now),
  },
  (t) => [index("workflows_agent_idx").on(t.agentId)],
);

/** Every published graph of a workflow, so a version can be compared or restored. */
export const workflowVersions = sqliteTable(
  "workflow_versions",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    graph: text("graph_json", { mode: "json" }).$type<WorkflowGraph>().notNull(),
    note: text("note").notNull().default(""),
    /** Who published it (email); null for versions created by the app (new workflows, examples, the migration). */
    publishedBy: text("published_by"),
    createdAt: integer("created_at").notNull().$defaultFn(now),
  },
  (t) => [uniqueIndex("workflow_versions_wf_version_unique").on(t.workflowId, t.version)],
);

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    /** waiting: paused at an Approval step until someone decides. */
    status: text("status", { enum: ["queued", "running", "waiting", "succeeded", "failed", "cancelled"] })
      .notNull()
      .default("queued"),
    trigger: text("trigger", { enum: ["manual", "webhook", "cron", "workflow", "api", "poll", "email"] })
      .notNull()
      .default("manual"),
    sessionId: text("session_id"),
    input: text("input_json", { mode: "json" }).$type<unknown>(),
    output: text("output_json", { mode: "json" }).$type<unknown>(),
    error: text("error"),
    /** Set on runs started by another run's call_workflow tool. */
    parentRunId: text("parent_run_id"),
    parentStepId: text("parent_step_id"),
    /** Totals over every step, sub-workflow runs included. Cost is in USD, priced when the call finished. */
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    llmCalls: integer("llm_calls").notNull().default(0),
    costUsd: real("cost_usd"),
    /** Some LLM call used a model with no price, so costUsd leaves it out. */
    costIncomplete: integer("cost_incomplete", { mode: "boolean" }).notNull().default(false),
    traced: integer("traced", { mode: "boolean" }).notNull().default(false),
    audited: integer("audited", { mode: "boolean" }).notNull().default(false),
    /** A waiting run with a long Delay: when the scheduler should check whether it can continue. */
    wakeAt: integer("wake_at"),
    /** Hash of the last audit event, written when the run finishes, so a truncated log is detected too. */
    auditHash: text("audit_hash"),
    /** Who started the run. */
    actor: text("actor_json", { mode: "json" }).$type<RunActor>(),
    workflowVersion: integer("workflow_version"),
    /** Started from the editor on the unpublished draft; workflowVersion is then null and graphSnapshot holds the draft. */
    isDraft: integer("is_draft", { mode: "boolean" }).notNull().default(false),
    /** The graph as it ran (audited runs, draft runs, and runs that paused). */
    graphSnapshot: text("graph_snapshot_json", { mode: "json" }).$type<WorkflowGraph>(),
    startedAt: integer("started_at").notNull().$defaultFn(now),
    finishedAt: integer("finished_at"),
  },
  // The runs page lists runs newest first: top-level runs only (parent_run_id is null) by default, or all of them.
  (t) => [
    index("runs_workflow_idx").on(t.workflowId, t.startedAt),
    index("runs_parent_idx").on(t.parentRunId, t.startedAt, t.id),
    index("runs_started_idx").on(t.startedAt, t.id),
  ],
);

/** Who or what started a run. */
export interface RunActor {
  type: "user" | "api_key" | "webhook" | "cron" | "workflow";
  /** User id, API key id, or parent run id. */
  id?: string;
  /** Email, key name, etc. */
  label?: string;
  /** For API keys: the owner. */
  userId?: string;
  ip?: string;
  userAgent?: string;
}

export const runSteps = sqliteTable(
  "run_steps",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    nodeType: text("node_type").notNull(),
    status: text("status", { enum: ["running", "waiting", "succeeded", "failed"] }).notNull(),
    input: text("input_json", { mode: "json" }).$type<unknown>(),
    output: text("output_json", { mode: "json" }).$type<unknown>(),
    error: text("error"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    llmCalls: integer("llm_calls"),
    costUsd: real("cost_usd"),
    costIncomplete: integer("cost_incomplete", { mode: "boolean" }).notNull().default(false),
    /** "provider/model" of every model this step called. */
    models: text("models_json", { mode: "json" }).$type<string[]>(),
    startedAt: integer("started_at").notNull().$defaultFn(now),
    finishedAt: integer("finished_at"),
  },
  (t) => [index("run_steps_run_idx").on(t.runId, t.startedAt)],
);

/**
 * One LLM call, tool call or sub-workflow run inside a step. Only written for traced runs.
 * Token and cost columns are set on LLM spans; sub-workflow spans carry the child run's totals.
 */
export const runSpans = sqliteTable(
  "run_spans",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    stepId: text("step_id").notNull(),
    parentSpanId: text("parent_span_id"),
    kind: text("kind", { enum: ["llm", "tool", "workflow"] }).notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: ["running", "succeeded", "failed"] }).notNull(),
    provider: text("provider"),
    model: text("model"),
    input: text("input_json", { mode: "json" }).$type<unknown>(),
    output: text("output_json", { mode: "json" }).$type<unknown>(),
    error: text("error"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    costUsd: real("cost_usd"),
    childRunId: text("child_run_id"),
    startedAt: integer("started_at").notNull(),
    firstTokenAt: integer("first_token_at"),
    finishedAt: integer("finished_at"),
  },
  (t) => [index("run_spans_run_idx").on(t.runId, t.startedAt)],
);

/**
 * Append-only audit log for audited runs. Each event's `hash` is SHA-256 over the previous hash and the
 * event, so editing or deleting an event breaks the chain from there on (see verifyAudit).
 */
export const runAudit = sqliteTable(
  "run_audit",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    at: integer("at").notNull(),
    type: text("type").notNull(),
    stepId: text("step_id"),
    nodeId: text("node_id"),
    data: text("data_json", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("run_audit_run_idx").on(t.runId, t.seq)],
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
  /** Chunking for new documents that don't name their own. Null: the original recursive 1000/150. */
  chunking: text("chunking_json", { mode: "json" }).$type<ChunkingConfig>(),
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
    /** The current version's content; earlier versions are in kb_document_versions. */
    content: text("content").notNull(),
    chunkCount: integer("chunk_count").notNull().default(0),
    version: integer("version").notNull().default(1),
    metadata: text("metadata_json", { mode: "json" }).$type<DocumentMetadata>(),
    chunking: text("chunking_json", { mode: "json" }).$type<ChunkingConfig>(),
    createdAt: integer("created_at").notNull().$defaultFn(now),
    updatedAt: integer("updated_at").notNull().default(0).$defaultFn(now),
  },
  (t) => [index("kb_documents_kb_idx").on(t.kbId), index("kb_documents_kb_name_idx").on(t.kbId, t.name)],
);

/** Every version of a document: what it said, how it was chunked, and its metadata at the time. */
export const kbDocumentVersions = sqliteTable(
  "kb_document_versions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => kbDocuments.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    content: text("content").notNull(),
    metadata: text("metadata_json", { mode: "json" }).$type<DocumentMetadata>(),
    chunking: text("chunking_json", { mode: "json" }).$type<ChunkingConfig>(),
    chunkCount: integer("chunk_count").notNull().default(0),
    note: text("note").notNull().default(""),
    createdAt: integer("created_at").notNull().$defaultFn(now),
  },
  (t) => [uniqueIndex("kb_document_versions_doc_version_unique").on(t.documentId, t.version)],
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
    /** The document version these chunks were made from. Only the current version's chunks are kept. */
    version: integer("version").notNull().default(1),
    chunkIndex: integer("chunk_index").notNull().default(0),
    /** The matched unit: the chunk as the strategy cut it. */
    content: text("content").notNull(),
    /** What was embedded, when it isn't `content` (e.g. markdown with its heading path). */
    embedText: text("embed_text"),
    /** What retrieval returns instead of `content` (parent chunk, sentence window). */
    context: text("context"),
    metadata: text("metadata_json", { mode: "json" }).$type<Record<string, unknown>>(),
    embedding: blob("embedding", { mode: "buffer" }).notNull(),
  },
  (t) => [index("kb_chunks_kb_idx").on(t.kbId), index("kb_chunks_doc_idx").on(t.documentId)],
);

/** OAuth settings and state for an HTTP MCP server. Secrets and tokens never leave the server. */
export interface McpOAuth {
  clientId: string;
  clientSecret?: string;
  scopes: string;
  /** Optional overrides; otherwise discovered from the server (RFC 9728 → RFC 8414 / OIDC). */
  authorizationUrl?: string;
  tokenUrl?: string;
  /** Client registered dynamically (RFC 7591) rather than entered by the user. */
  registered?: boolean;
  tokens?: { accessToken: string; refreshToken?: string; expiresAt?: number; scope?: string };
  pending?: { state: string; codeVerifier: string; redirectUri: string; tokenUrl: string; resource: string; createdAt: number };
}

/** MCP servers whose tools Agent nodes can use. `name` is the tool-name prefix, so it is unique. */
export const mcpServers = sqliteTable("mcp_servers", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  transport: text("transport", { enum: ["stdio", "http"] }).notNull(),
  command: text("command").notNull().default(""),
  args: text("args_json", { mode: "json" }).$type<string[]>().notNull().default([]),
  env: text("env_json", { mode: "json" }).$type<Record<string, string>>().notNull().default({}),
  cwd: text("cwd").notNull().default(""),
  url: text("url").notNull().default(""),
  headers: text("headers_json", { mode: "json" }).$type<Record<string, string>>().notNull().default({}),
  auth: text("auth", { enum: ["none", "oauth"] }).notNull().default("none"),
  oauth: text("oauth_json", { mode: "json" }).$type<McpOAuth>(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  /** Tools found on the last successful connection; lets the editor list them without connecting. */
  tools: text("tools_json", { mode: "json" }).$type<{ name: string; description: string }[]>(),
  lastError: text("last_error"),
  checkedAt: integer("checked_at"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/** Per-provider switch and the result of the last connection check. Rows are created on first use. */
export const llmProviders = sqliteTable("llm_providers", {
  id: text("id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastError: text("last_error"),
  checkedAt: integer("checked_at"),
});

/**
 * Model catalog. Enabled models are the ones offered in model pickers; "builtin" rows are seeded
 * suggestions, "discovered" rows came from the provider's model list, "custom" rows were typed in.
 */
export const llmModels = sqliteTable(
  "llm_models",
  {
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    label: text("label").notNull().default(""),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    source: text("source", { enum: ["builtin", "discovered", "custom"] }).notNull(),
    /** Still listed by the provider on the last refresh. Null = never checked. */
    available: integer("available", { mode: "boolean" }),
    /** USD per million tokens. Null = use the built-in price, if there is one (see lib/llm/pricing.ts). */
    inputPrice: real("input_price"),
    outputPrice: real("output_price"),
    cacheReadPrice: real("cache_read_price"),
    cacheWritePrice: real("cache_write_price"),
    createdAt: integer("created_at").notNull().$defaultFn(now),
  },
  (t) => [primaryKey({ columns: [t.provider, t.model] })],
);

/** People who can sign in. Emails are stored lowercased. The first account (created on /setup) is an admin. */
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull().default(""),
  /** scrypt hash, see src/lib/auth/password.ts. */
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["admin", "member"] }).notNull().default("member"),
  lastLoginAt: integer("last_login_at"),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

/** Sign-in sessions. `id` is the SHA-256 of the cookie token, so a leaked database cannot be replayed as cookies. */
export const authSessions = sqliteTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userAgent: text("user_agent").notNull().default(""),
    expiresAt: integer("expires_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull().$defaultFn(now),
    createdAt: integer("created_at").notNull().$defaultFn(now),
  },
  (t) => [index("auth_sessions_user_idx").on(t.userId)],
);

/** One-time password reset links. `id` is the SHA-256 of the token in the link. */
export const passwordResets = sqliteTable(
  "password_resets",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
    createdAt: integer("created_at").notNull().$defaultFn(now),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

/**
 * API keys for calling workflows from scripts (`Authorization: Bearer af_…`). A key acts for its owner,
 * only on the run endpoints, and optionally only for some workflows. `hash` is the SHA-256 of the key;
 * the key itself is shown once, when created.
 */
export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The key's first characters, to recognise it in lists. */
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull().unique(),
    /** Null = every workflow. */
    workflowIds: text("workflow_ids_json", { mode: "json" }).$type<string[] | null>(),
    expiresAt: integer("expires_at"),
    lastUsedAt: integer("last_used_at"),
    createdAt: integer("created_at").notNull().$defaultFn(now),
  },
  (t) => [index("api_keys_user_idx").on(t.userId)],
);

export type Agent = typeof agents.$inferSelect;
export type Workflow = typeof workflows.$inferSelect;
export type Run = typeof runs.$inferSelect;
export type RunStep = typeof runSteps.$inferSelect;
export type RunSpan = typeof runSpans.$inferSelect;
export type RunAuditEvent = typeof runAudit.$inferSelect;
export type KnowledgeBase = typeof knowledgeBases.$inferSelect;
export type KbDocument = typeof kbDocuments.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type McpServer = typeof mcpServers.$inferSelect;
export type LlmModel = typeof llmModels.$inferSelect;
export type User = typeof users.$inferSelect;
export type AuthSession = typeof authSessions.$inferSelect;
export type ApiKey = typeof apiKeys.$inferSelect;

/**
 * Key-value data that lasts across runs (Data store node, store_* agent tools, poll trigger de-duplication).
 * scope: "agent:<id>", "workflow:<id>" or "trigger:<workflowId>".
 */
export const kvStore = sqliteTable(
  "kv_store",
  {
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    value: text("value_json", { mode: "json" }).$type<unknown>(),
    updatedAt: integer("updated_at").notNull().$defaultFn(now),
    /** Null = never expires. */
    expiresAt: integer("expires_at"),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] }), index("kv_store_expires_idx").on(t.expiresAt)],
);

/** A run paused at an Approval step. Deciding every pending approval of a run resumes it. */
export const approvals = sqliteTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    workflowId: text("workflow_id").notNull(),
    stepId: text("step_id").notNull(),
    nodeId: text("node_id").notNull(),
    /** LangGraph's interrupt id: the key for this approval's value when the run resumes. */
    interruptId: text("interrupt_id").notNull(),
    /** approval: an Approval step (approve / reject). question: an agent's ask_human tool (free-text answer). */
    kind: text("kind", { enum: ["approval", "question"] })
      .notNull()
      .default("approval"),
    message: text("message").notNull().default(""),
    status: text("status", { enum: ["pending", "approved", "rejected", "answered", "expired", "cancelled"] })
      .notNull()
      .default("pending"),
    /** The reply to a question. */
    answer: text("answer"),
    decidedBy: text("decided_by"),
    comment: text("comment"),
    createdAt: integer("created_at").notNull().$defaultFn(now),
    decidedAt: integer("decided_at"),
    expiresAt: integer("expires_at"),
  },
  (t) => [index("approvals_run_idx").on(t.runId), index("approvals_status_idx").on(t.status, t.expiresAt)],
);

export type Approval = typeof approvals.$inferSelect;

/**
 * One-time links emailed to approvers, so they can decide without signing in.
 * Only a SHA-256 of the token is stored; a link works once, until the approval is decided or it expires.
 */
export const approvalLinks = sqliteTable(
  "approval_links",
  {
    id: text("id").primaryKey(),
    approvalId: text("approval_id")
      .notNull()
      .references(() => approvals.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    email: text("email").notNull(),
    createdAt: integer("created_at").notNull().$defaultFn(now),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
  },
  (t) => [index("approval_links_approval_idx").on(t.approvalId)],
);

/** IMAP mailboxes the "Email received" trigger can read. Passwords never leave the server. */
export const emailAccounts = sqliteTable("email_accounts", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  host: text("host").notNull(),
  port: integer("port").notNull().default(993),
  secure: integer("secure", { mode: "boolean" }).notNull().default(true),
  user: text("user").notNull(),
  password: text("password").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(now),
  updatedAt: integer("updated_at").notNull().$defaultFn(now),
});

export type EmailAccount = typeof emailAccounts.$inferSelect;
