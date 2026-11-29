/**
 * Client-safe node catalog: labels, ports, and config fields.
 * The editor renders config forms from `fields`; the server pairs each type with an executor
 * in `src/engine/registry.ts`.
 */
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "@/lib/llm/models";

export type FieldKind =
  | "text"
  | "textarea"
  | "code"
  | "number"
  | "boolean"
  | "select"
  | "multiselect"
  | "json"
  | "provider"
  | "model"
  | "knowledgeBase"
  | "workflows"
  | "mcpServers";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  default?: unknown;
  required?: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  /** Field is shown only when another field has one of these values (or includes it, for arrays). */
  showIf?: { key: string; values: unknown[] };
  /** Do not template-resolve this field (code, expressions). */
  raw?: boolean;
  rows?: number;
}

export type NodeCategory = "Core" | "AI" | "Logic" | "Integrations" | "Memory & RAG";

export interface NodeMeta {
  type: string;
  label: string;
  category: NodeCategory;
  description: string;
  icon: string; // lucide icon name
  color: string; // tailwind-ish hex accent
  inputs: string[]; // target handles ([] for trigger)
  outputs: string[]; // source handles
  fields: FieldDef[];
  /** Shape of this node's output, shown in the config panel. */
  outputHint?: string;
  /** One-line summary shown on the canvas node. */
  summary?: (config: Record<string, unknown>) => string;
}

const modelFields = (opts: { withTemperature?: boolean } = {}): FieldDef[] => [
  { key: "provider", label: "Provider", kind: "provider", default: "" , help: "Empty = agent default" },
  { key: "model", label: "Model", kind: "model", default: "", help: "Empty = agent default" },
  ...(opts.withTemperature
    ? [{ key: "temperature", label: "Temperature", kind: "number", help: "OpenAI/Ollama only. Current Claude models ignore sampling params." } as FieldDef]
    : []),
];

const memoryFields: FieldDef[] = [
  { key: "useMemory", label: "Conversation memory", kind: "boolean", default: false, help: "Persist the conversation per session (LangGraph checkpointer)." },
  { key: "memoryKey", label: "Memory key", kind: "text", default: "main", showIf: { key: "useMemory", values: [true] }, help: "Nodes sharing a key share history." },
];

export const TOOL_OPTIONS = [
  { value: "calculator", label: "Calculator" },
  { value: "http_request", label: "HTTP request" },
  { value: "js_code", label: "Run JavaScript" },
  { value: "kb_search", label: "Knowledge base search" },
  { value: "call_workflow", label: "Call other workflows" },
  { value: "current_time", label: "Current date/time" },
];

const truncate = (s: unknown, n = 48) => {
  const str = typeof s === "string" ? s : s == null ? "" : JSON.stringify(s);
  return str.length > n ? `${str.slice(0, n)}…` : str;
};

export const NODE_METAS: NodeMeta[] = [
  {
    type: "trigger",
    outputHint: "The run input, e.g. { text } — reference it as {{input.text}}",
    label: "Trigger",
    category: "Core",
    description: "Start of the workflow: manual run, webhook, or cron schedule.",
    icon: "Zap",
    color: "#f59e0b",
    inputs: [],
    outputs: ["out"],
    fields: [
      {
        key: "mode",
        label: "Trigger type",
        kind: "select",
        default: "manual",
        options: [
          { value: "manual", label: "Manual" },
          { value: "webhook", label: "Webhook (POST /api/hooks/:workflowId)" },
          { value: "cron", label: "Schedule (cron)" },
        ],
      },
      { key: "cron", label: "Cron expression", kind: "text", default: "0 * * * *", placeholder: "*/5 * * * *", showIf: { key: "mode", values: ["cron"] }, help: "min hour day month weekday", raw: true },
      { key: "cronInput", label: "Scheduled input (JSON)", kind: "json", default: { text: "" }, showIf: { key: "mode", values: ["cron"] }, raw: true },
      { key: "webhookSecret", label: "Webhook secret", kind: "text", default: "", showIf: { key: "mode", values: ["webhook"] }, help: "If set, callers must send header x-webhook-secret.", raw: true },
      { key: "sampleInput", label: "Sample input (JSON)", kind: "json", default: { text: "Hello!" }, help: "Pre-filled when you click Run.", raw: true },
    ],
    summary: (c) => (c.mode === "cron" ? `cron: ${c.cron}` : c.mode === "webhook" ? "webhook" : "manual"),
  },
  {
    type: "llm",
    outputHint: "{ text } (plus { json } when Parse JSON output is on)",
    label: "LLM",
    category: "AI",
    description: "Single chat-model call with a prompt template.",
    icon: "Sparkles",
    color: "#8b5cf6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      ...modelFields({ withTemperature: true }),
      { key: "systemPrompt", label: "System prompt", kind: "textarea", default: "", rows: 3 },
      { key: "prompt", label: "Prompt", kind: "textarea", default: "{{prev}}", required: true, rows: 5 },
      { key: "jsonOutput", label: "Parse JSON output", kind: "boolean", default: false, help: "Ask for JSON and parse it into output.json." },
      { key: "maxTokens", label: "Max output tokens", kind: "number", default: 16000 },
      ...memoryFields,
    ],
    summary: (c) => truncate(c.prompt),
  },
  {
    type: "agent",
    outputHint: "{ text, steps: [{ tool, input, output }] }",
    label: "Agent",
    category: "AI",
    description: "Autonomous tool-using agent (LangChain createAgent / ReAct loop).",
    icon: "Bot",
    color: "#6366f1",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      ...modelFields(),
      { key: "systemPrompt", label: "Instructions", kind: "textarea", default: "You are a helpful assistant. Use tools when they help.", rows: 4 },
      { key: "prompt", label: "Task / user message", kind: "textarea", default: "{{prev}}", required: true, rows: 4 },
      { key: "tools", label: "Tools", kind: "multiselect", default: ["calculator"], options: TOOL_OPTIONS },
      { key: "kbId", label: "Knowledge base", kind: "knowledgeBase", showIf: { key: "tools", values: ["kb_search"] } },
      { key: "workflowIds", label: "Callable workflows", kind: "workflows", default: [], showIf: { key: "tools", values: ["call_workflow"] }, help: "Each becomes a tool; its description is shown to the model." },
      { key: "httpAllowlist", label: "HTTP allowed hosts", kind: "text", default: "", showIf: { key: "tools", values: ["http_request"] }, help: "Comma-separated hostnames. Empty = any.", raw: true },
      { key: "mcpServerIds", label: "MCP servers", kind: "mcpServers", default: [], help: "Every tool on the selected servers is available to the agent, named <server>_<tool>." },
      { key: "mcpTools", label: "Only these MCP tools", kind: "text", default: "", raw: true, help: "Optional, comma-separated, e.g. github_create_issue. Empty = all tools from the selected servers." },
      { key: "maxIterations", label: "Max iterations", kind: "number", default: 10 },
      ...memoryFields,
    ],
    summary: (c) => {
      const mcp = (c.mcpServerIds as string[] | undefined)?.length ?? 0;
      return `${(c.tools as string[] | undefined)?.length ?? 0} tools${mcp ? ` + ${mcp} MCP` : ""} · ${truncate(c.prompt, 28)}`;
    },
  },
  {
    type: "condition",
    outputHint: "{ result: true|false } and routes to the matching branch",
    label: "Condition",
    category: "Logic",
    description: "Branch on a comparison, JS expression, or LLM yes/no judgement.",
    icon: "GitBranch",
    color: "#0ea5e9",
    inputs: ["in"],
    outputs: ["true", "false"],
    fields: [
      {
        key: "mode",
        label: "Mode",
        kind: "select",
        default: "compare",
        options: [
          { value: "compare", label: "Compare values" },
          { value: "expression", label: "JavaScript expression" },
          { value: "llm", label: "Ask an LLM (yes/no)" },
        ],
      },
      { key: "left", label: "Value", kind: "text", default: "{{prev}}", showIf: { key: "mode", values: ["compare"] } },
      {
        key: "operator",
        label: "Operator",
        kind: "select",
        default: "contains",
        showIf: { key: "mode", values: ["compare"] },
        options: [
          { value: "equals", label: "equals" },
          { value: "not_equals", label: "does not equal" },
          { value: "contains", label: "contains" },
          { value: "not_contains", label: "does not contain" },
          { value: "gt", label: "> (number)" },
          { value: "lt", label: "< (number)" },
          { value: "is_empty", label: "is empty" },
          { value: "is_not_empty", label: "is not empty" },
          { value: "regex", label: "matches regex" },
        ],
      },
      { key: "right", label: "Compare to", kind: "text", default: "", showIf: { key: "mode", values: ["compare"] } },
      { key: "caseSensitive", label: "Case sensitive", kind: "boolean", default: false, showIf: { key: "mode", values: ["compare"] } },
      { key: "expression", label: "Expression", kind: "code", default: "prev.text.length > 100", raw: true, showIf: { key: "mode", values: ["expression"] }, help: "Has input, prev, nodes, vars. Truthy → true branch." },
      ...modelFields().map((f) => ({ ...f, showIf: { key: "mode", values: ["llm"] } })),
      { key: "question", label: "Question", kind: "textarea", default: "Is the following text a complaint?\n\n{{prev}}", showIf: { key: "mode", values: ["llm"] } },
    ],
    summary: (c) =>
      c.mode === "expression" ? truncate(c.expression) : c.mode === "llm" ? truncate(c.question) : `${truncate(c.left, 16)} ${c.operator} ${truncate(c.right, 16)}`,
  },
  {
    type: "template",
    outputHint: "{ text } (or the parsed JSON value)",
    label: "Template",
    category: "Core",
    description: "Build text (or JSON) from upstream values.",
    icon: "FileText",
    color: "#64748b",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "template", label: "Template", kind: "textarea", default: "Summary:\n{{prev}}", rows: 6 },
      { key: "format", label: "Output format", kind: "select", default: "text", options: [{ value: "text", label: "Text" }, { value: "json", label: "Parse as JSON" }] },
    ],
    summary: (c) => truncate(c.template),
  },
  {
    type: "transform",
    outputHint: "Whatever your code returns",
    label: "Code",
    category: "Core",
    description: "Transform data with sandboxed JavaScript (QuickJS).",
    icon: "Code",
    color: "#10b981",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "code", label: "JavaScript (function body)", kind: "code", default: "// input, prev, nodes, vars are available\nreturn { length: String(prev?.text ?? prev).length };", raw: true, rows: 10 },
      { key: "timeoutMs", label: "Timeout (ms)", kind: "number", default: 2000 },
    ],
    summary: (c) => truncate(String(c.code ?? "").split("\n").find((l) => l.trim() && !l.trim().startsWith("//"))),
  },
  {
    type: "set_variable",
    outputHint: "{ <name>: value } — also available as {{vars.<name>}}",
    label: "Set variable",
    category: "Logic",
    description: "Store a value in vars for later nodes (useful in loops).",
    icon: "Variable",
    color: "#14b8a6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "name", label: "Variable name", kind: "text", default: "count", required: true, raw: true },
      { key: "value", label: "Value", kind: "text", default: "{{prev}}", help: "Template, or use JS mode below." },
      { key: "useExpression", label: "Compute with JS expression", kind: "boolean", default: false },
      { key: "expression", label: "Expression", kind: "code", default: "(vars.count ?? 0) + 1", raw: true, showIf: { key: "useExpression", values: [true] } },
    ],
    summary: (c) => `${c.name} = ${c.useExpression ? truncate(c.expression, 28) : truncate(c.value, 28)}`,
  },
  {
    type: "merge",
    outputHint: "{ inputs: { <nodeId>: output }, items: [outputs] }",
    label: "Merge",
    category: "Logic",
    description: "Join parallel branches. 'Wait for all' runs once every input has arrived.",
    icon: "Merge",
    color: "#a855f7",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      {
        key: "mode",
        label: "Mode",
        kind: "select",
        default: "all",
        options: [
          { value: "all", label: "Wait for all inputs" },
          { value: "any", label: "Continue on any input" },
        ],
      },
    ],
    summary: (c) => (c.mode === "any" ? "any input" : "wait for all"),
  },
  {
    type: "http_request",
    outputHint: "{ status, ok, headers, body } — JSON responses are parsed into body, e.g. {{prev.body.field}}",
    label: "HTTP Request",
    category: "Integrations",
    description: "Call any HTTP API.",
    icon: "Globe",
    color: "#3b82f6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      {
        key: "method",
        label: "Method",
        kind: "select",
        default: "GET",
        options: ["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => ({ value: m, label: m })),
      },
      { key: "url", label: "URL", kind: "text", default: "https://httpbin.org/get", required: true },
      { key: "headers", label: "Headers (JSON)", kind: "json", default: {} },
      { key: "body", label: "Body", kind: "textarea", default: "", showIf: { key: "method", values: ["POST", "PUT", "PATCH", "DELETE"] }, help: "JSON body is sent with content-type application/json." },
      { key: "timeoutMs", label: "Timeout (ms)", kind: "number", default: 30000 },
      { key: "failOnError", label: "Fail on non-2xx", kind: "boolean", default: true },
    ],
    summary: (c) => `${c.method} ${truncate(c.url, 36)}`,
  },
  {
    type: "kb_retrieve",
    outputHint: "{ text, chunks: [{ content, score, document }], query }",
    label: "Retrieve",
    category: "Memory & RAG",
    description: "Semantic search in a knowledge base (RAG).",
    icon: "Search",
    color: "#ec4899",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "kbId", label: "Knowledge base", kind: "knowledgeBase", required: true },
      { key: "query", label: "Query", kind: "text", default: "{{input.text}}", required: true },
      { key: "topK", label: "Results", kind: "number", default: 4 },
    ],
    summary: (c) => `top ${c.topK ?? 4}: ${truncate(c.query, 30)}`,
  },
  {
    type: "memory_clear",
    outputHint: "{ cleared }",
    label: "Clear memory",
    category: "Memory & RAG",
    description: "Reset conversation memory for the current session.",
    icon: "Eraser",
    color: "#f43f5e",
    inputs: ["in"],
    outputs: ["out"],
    fields: [{ key: "memoryKey", label: "Memory key", kind: "text", default: "main", raw: true }],
    summary: (c) => `key: ${c.memoryKey}`,
  },
  {
    type: "output",
    outputHint: "Becomes the workflow result",
    label: "Output",
    category: "Core",
    description: "Return a value from the workflow.",
    icon: "Flag",
    color: "#22c55e",
    inputs: ["in"],
    outputs: [],
    fields: [
      { key: "name", label: "Output name", kind: "text", default: "result", raw: true },
      { key: "value", label: "Value", kind: "textarea", default: "{{prev}}" },
    ],
    summary: (c) => `${c.name}: ${truncate(c.value, 30)}`,
  },
];

export const NODE_META_MAP: Record<string, NodeMeta> = Object.fromEntries(NODE_METAS.map((m) => [m.type, m]));

export const CONTINUE_ON_ERROR_FIELD: FieldDef = {
  key: "continueOnError",
  label: "Continue on error",
  kind: "boolean",
  default: false,
  help: "On failure, output { error } instead of failing the run.",
};

/** Free-text notes on any node: documentation for people, ignored when the workflow runs. */
export const NOTES_FIELD: FieldDef = {
  key: "notes",
  label: "Notes",
  kind: "textarea",
  default: "",
  raw: true,
  rows: 4,
  help: "For you and your team. Shown on the canvas; not used when the workflow runs.",
};

export function defaultConfig(type: string): Record<string, unknown> {
  const meta = NODE_META_MAP[type];
  if (!meta) return {};
  const cfg: Record<string, unknown> = {};
  for (const f of meta.fields) if (f.default !== undefined) cfg[f.key] = structuredClone(f.default);
  if (type === "llm" || type === "agent") {
    cfg.provider = "";
    cfg.model = "";
  }
  return cfg;
}

export function isFieldVisible(field: FieldDef, config: Record<string, unknown>, meta?: NodeMeta): boolean {
  if (!field.showIf) return true;
  const dep = field.showIf.key;
  const v = config[dep] ?? meta?.fields.find((f) => f.key === dep)?.default;
  if (Array.isArray(v)) return field.showIf.values.some((x) => v.includes(x));
  return field.showIf.values.includes(v);
}

export { DEFAULT_MODEL, DEFAULT_PROVIDER };
