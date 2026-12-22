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
  | "metadataFilter"
  | "workflow"
  | "workflows"
  | "mcpServers"
  | "emailAccount";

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

export type NodeCategory = "Core" | "AI" | "Logic" | "Flow" | "Integrations" | "Memory & RAG";

export interface NodeMeta {
  type: string;
  label: string;
  category: NodeCategory;
  description: string;
  icon: string; // lucide icon name
  color: string; // tailwind-ish hex accent
  inputs: string[]; // target handles ([] for trigger)
  outputs: string[]; // source handles
  /** Output handles that depend on the config (e.g. one per Switch case). Overrides `outputs` when set. */
  outputsFor?: (config: Record<string, unknown>) => string[];
  /** How the assistant catalog describes dynamic outputs. */
  outputsHint?: string;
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
  { value: "send_email", label: "Send email" },
  { value: "data_store", label: "Data store (get / set / list)" },
  { value: "fetch_url", label: "Read a web page" },
  { value: "web_search", label: "Web search" },
  { value: "ask_human", label: "Ask a person (pauses the run)" },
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
    description: "Start of the workflow: manual run, webhook, cron schedule, new feed items, or new email.",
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
          { value: "poll", label: "New items in a feed (RSS, Atom or JSON)" },
          { value: "email", label: "Email received (IMAP)" },
        ],
      },
      { key: "pollUrl", label: "Feed URL", kind: "text", default: "", placeholder: "https://example.com/feed.xml", showIf: { key: "mode", values: ["poll"] }, raw: true, help: "Each new item starts one run with { item }. The first check only records what's already there." },
      { key: "pollEvery", label: "Check (cron)", kind: "text", default: "*/15 * * * *", showIf: { key: "mode", values: ["poll"] }, raw: true },
      { key: "itemsPath", label: "Items path (JSON feeds)", kind: "text", default: "", placeholder: "data.items", showIf: { key: "mode", values: ["poll"] }, raw: true, help: "Where the list is in a JSON response. Empty = RSS/Atom, or a top-level array." },
      { key: "idPath", label: "Item id path (JSON feeds)", kind: "text", default: "", placeholder: "id", showIf: { key: "mode", values: ["poll"] }, raw: true, help: "Empty = id, guid, link or url." },
      { key: "emailAccountId", label: "Email account", kind: "emailAccount", showIf: { key: "mode", values: ["email"] }, help: "Accounts are set up in Settings → Integrations. Empty = the only account, when there is just one." },
      { key: "emailEvery", label: "Check (cron)", kind: "text", default: "*/2 * * * *", showIf: { key: "mode", values: ["email"] }, raw: true },
      { key: "emailFolder", label: "Folder", kind: "text", default: "INBOX", showIf: { key: "mode", values: ["email"] }, raw: true },
      { key: "fromFilter", label: "Only from (contains)", kind: "text", default: "", showIf: { key: "mode", values: ["email"] }, raw: true },
      { key: "subjectFilter", label: "Only subjects containing", kind: "text", default: "", showIf: { key: "mode", values: ["email"] }, raw: true, help: "Each new unread message starts one run with { from, to, subject, text, html, date, messageId }, then is marked read." },
      { key: "cron", label: "Cron expression", kind: "text", default: "0 * * * *", placeholder: "*/5 * * * *", showIf: { key: "mode", values: ["cron"] }, help: "min hour day month weekday", raw: true },
      { key: "cronInput", label: "Scheduled input (JSON)", kind: "json", default: { text: "" }, showIf: { key: "mode", values: ["cron"] }, raw: true },
      { key: "webhookSecret", label: "Webhook secret", kind: "text", default: "", showIf: { key: "mode", values: ["webhook"] }, help: "If set, callers must send header x-webhook-secret.", raw: true },
      { key: "sampleInput", label: "Sample input (JSON)", kind: "json", default: { text: "Hello!" }, help: "Pre-filled when you click Run.", raw: true },
    ],
    summary: (c) =>
      c.mode === "cron" ? `cron: ${c.cron}` : c.mode === "webhook" ? "webhook" : c.mode === "poll" ? `feed: ${truncate(c.pollUrl, 34)}` : c.mode === "email" ? `email: ${c.emailFolder || "INBOX"}` : "manual",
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
      { key: "httpAllowlist", label: "HTTP allowed hosts", kind: "text", default: "", showIf: { key: "tools", values: ["http_request", "fetch_url"] }, help: "Comma-separated hostnames. Empty = any public host (Read a web page also refuses private addresses unless listed).", raw: true },
      { key: "emailAllowlist", label: "Email allowed recipients", kind: "text", default: "", showIf: { key: "tools", values: ["send_email"] }, help: "Comma-separated addresses or @domain.com. Empty = only the app's own users.", raw: true },
      { key: "askEmail", label: "Email questions to", kind: "text", default: "", showIf: { key: "tools", values: ["ask_human"] }, help: "Optional, comma-separated. Each gets a one-time link to answer without signing in. Questions also show on the Approvals page." },
      { key: "askTimeoutHours", label: "Question timeout (hours)", kind: "number", default: 0, showIf: { key: "tools", values: ["ask_human"] }, help: "0 = wait until someone answers. After the timeout the agent is told no one answered." },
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
    outputHint: "{ text, chunks: [{ content, score, document, version, section, metadata }], query }",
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
      {
        key: "filter",
        label: "Metadata filter",
        kind: "metadataFilter",
        default: {},
        help: "Only search documents whose metadata matches every condition. A list [a, b] matches any of its values. A condition whose value comes out empty, like an unset {{input.plan}}, is skipped.",
      },
    ],
    summary: (c) => `top ${c.topK ?? 4}: ${truncate(c.query, 30)}`,
  },
  {
    type: "data_store",
    outputHint: "get: { key, value, found } · set/increment: { key, value } · seen: { key, seen } · delete: { deleted } · list: { items: [{ key, value }], count }",
    label: "Data store",
    category: "Memory & RAG",
    description: "Save and read values that last between runs: counters, last-seen ids, de-duplication.",
    icon: "Database",
    color: "#ec4899",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      {
        key: "operation",
        label: "Operation",
        kind: "select",
        default: "get",
        options: [
          { value: "get", label: "Get a value" },
          { value: "set", label: "Set a value" },
          { value: "increment", label: "Add to a number" },
          { value: "seen", label: "Seen before? (records the key)" },
          { value: "delete", label: "Delete a key" },
          { value: "list", label: "List keys" },
        ],
      },
      {
        key: "scope",
        label: "Shared with",
        kind: "select",
        default: "agent",
        options: [
          { value: "agent", label: "Every workflow of this agent" },
          { value: "workflow", label: "This workflow only" },
        ],
      },
      { key: "key", label: "Key", kind: "text", default: "", placeholder: "last_id or seen:{{input.id}}", showIf: { key: "operation", values: ["get", "set", "increment", "seen", "delete"] } },
      { key: "value", label: "Value", kind: "textarea", default: "{{prev}}", rows: 3, showIf: { key: "operation", values: ["set"] }, help: "A {{path}} on its own keeps its type (object, number…)." },
      { key: "by", label: "Add", kind: "number", default: 1, showIf: { key: "operation", values: ["increment"] } },
      { key: "ttlSeconds", label: "Expire after (seconds)", kind: "number", default: 0, showIf: { key: "operation", values: ["set", "increment", "seen"] }, help: "0 = keep forever." },
      { key: "prefix", label: "Key starts with", kind: "text", default: "", showIf: { key: "operation", values: ["list"] } },
    ],
    summary: (c) => `${c.operation ?? "get"}${c.operation === "list" ? ` ${truncate(c.prefix, 30)}` : ` ${truncate(c.key, 34)}`}`,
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
    type: "extract",
    outputHint: "An object shaped like the schema, e.g. {{prev.name}}",
    label: "Extract",
    category: "AI",
    description: "Pull structured fields out of text with an LLM, shaped by a JSON Schema.",
    icon: "ScanText",
    color: "#8b5cf6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      ...modelFields(),
      { key: "text", label: "Text", kind: "textarea", default: "{{prev.text}}", required: true, rows: 4 },
      {
        key: "schema",
        label: "JSON Schema",
        kind: "json",
        raw: true,
        required: true,
        default: {
          type: "object",
          properties: {
            name: { type: "string", description: "Customer's full name" },
            email: { type: "string" },
            urgent: { type: "boolean", description: "Needs a reply today" },
          },
          required: ["name", "urgent"],
        },
        help: "An object schema. Field descriptions guide the model.",
      },
      { key: "instructions", label: "Instructions", kind: "textarea", default: "Extract the fields from the text. Leave out anything that isn't stated.", rows: 2 },
    ],
    summary: (c) => {
      const props = (c.schema as { properties?: Record<string, unknown> } | undefined)?.properties;
      return props ? Object.keys(props).join(", ") : "";
    },
  },
  {
    type: "switch",
    outputHint: "{ match, value } — routes to the output named after the matching case, or default",
    label: "Switch",
    category: "Flow",
    description: "Route to one of several branches: match a value against cases, or let an LLM pick the category.",
    icon: "Split",
    color: "#f59e0b",
    inputs: ["in"],
    outputs: ["default"],
    outputsFor: (c) => [...parseCases(c.cases), "default"],
    outputsHint: "one output per line of cases, plus default (connect each with handle = the case text)",
    fields: [
      {
        key: "mode",
        label: "Mode",
        kind: "select",
        default: "value",
        options: [
          { value: "value", label: "Match a value" },
          { value: "llm", label: "Ask an LLM to pick a case" },
        ],
      },
      { key: "cases", label: "Cases (one per line)", kind: "textarea", default: "billing\ntechnical\nsales", required: true, raw: true, rows: 4, help: "Each case becomes an output. Unmatched values go to default." },
      { key: "value", label: "Value", kind: "text", default: "{{prev.text}}", showIf: { key: "mode", values: ["value"] } },
      {
        key: "match",
        label: "Match when the value",
        kind: "select",
        default: "equals",
        showIf: { key: "mode", values: ["value"] },
        options: [
          { value: "equals", label: "equals the case" },
          { value: "contains", label: "contains the case" },
          { value: "regex", label: "matches the case as a regex" },
        ],
      },
      { key: "caseSensitive", label: "Case sensitive", kind: "boolean", default: false, showIf: { key: "mode", values: ["value"] } },
      ...modelFields().map((f) => ({ ...f, showIf: { key: "mode", values: ["llm"] } })),
      { key: "question", label: "Question", kind: "textarea", default: "Which category best fits this message?\n\n{{prev.text}}", rows: 4, showIf: { key: "mode", values: ["llm"] } },
    ],
    summary: (c) => `${c.mode === "llm" ? "LLM: " : ""}${parseCases(c.cases).join(" | ") || "no cases"}`,
  },
  {
    type: "for_each",
    outputHint: "{ results: [output per item], errors: [{ index, error }], count }",
    label: "For each",
    category: "Flow",
    description: "Run a workflow once for every item of a list, a few at a time.",
    icon: "Repeat",
    color: "#f59e0b",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "items", label: "Items", kind: "text", default: "{{prev.items}}", required: true, help: "An array, or a JSON array string. Each run gets { item, index, total } as input." },
      { key: "workflowId", label: "Workflow to run", kind: "workflow", required: true },
      { key: "concurrency", label: "At a time", kind: "number", default: 3, help: "1 to 10." },
      { key: "continueOnItemError", label: "Keep going when an item fails", kind: "boolean", default: false, help: "Failed items are listed in errors instead of failing the step." },
    ],
    summary: (c) => `each of ${truncate(c.items, 30)}`,
  },
  {
    type: "run_workflow",
    outputHint: "The called workflow's output",
    label: "Run workflow",
    category: "Flow",
    description: "Run another workflow as a step and use its output.",
    icon: "Workflow",
    color: "#f59e0b",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "workflowId", label: "Workflow", kind: "workflow", required: true },
      { key: "input", label: "Input", kind: "textarea", default: "{{prev}}", rows: 3, help: "Becomes the workflow's {{input}}. A JSON object string is parsed; other text is sent as { text }." },
    ],
    summary: (c) => `input: ${truncate(c.input, 34)}`,
  },
  {
    type: "approval",
    outputHint: "{ approved, comment, by } — continues on approved or rejected",
    label: "Approval",
    category: "Flow",
    description: "Pause the run until someone approves or rejects it (on the run page, the Approvals page, or by email link). Works in sub-workflows too.",
    icon: "ShieldCheck",
    color: "#f59e0b",
    inputs: ["in"],
    outputs: ["approved", "rejected"],
    fields: [
      { key: "message", label: "What to approve", kind: "textarea", default: "Send this reply?\n\n{{prev.text}}", required: true, rows: 5, help: "Shown to the approver." },
      { key: "notifyEmail", label: "Email these people", kind: "text", default: "", placeholder: "lead@example.com", help: "Optional. Each gets a one-time link to decide without signing in." },
      { key: "timeoutHours", label: "Reject after (hours)", kind: "number", default: 0, help: "0 = wait until someone decides." },
    ],
    summary: (c) => truncate(String(c.message ?? "").split("\n")[0], 40),
  },
  {
    type: "delay",
    outputHint: "{ waitedMs }",
    label: "Delay",
    category: "Flow",
    description: "Wait a number of seconds, or until a time (up to 30 days; over 10 minutes the run pauses and survives restarts).",
    icon: "Timer",
    color: "#f59e0b",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      {
        key: "mode",
        label: "Wait",
        kind: "select",
        default: "seconds",
        options: [
          { value: "seconds", label: "For a number of seconds" },
          { value: "until", label: "Until a date/time" },
        ],
      },
      { key: "seconds", label: "Seconds", kind: "number", default: 5, showIf: { key: "mode", values: ["seconds"] }, help: "Up to 10 minutes waits in place. Longer (e.g. 86400 = a day) pauses the run until then." },
      { key: "until", label: "Until", kind: "text", default: "", placeholder: "2026-12-31T09:00:00Z", showIf: { key: "mode", values: ["until"] }, help: "ISO date/time. Past times don't wait." },
    ],
    summary: (c) => (c.mode === "until" ? `until ${truncate(c.until, 30)}` : `${c.seconds ?? 5}s`),
  },
  {
    type: "web_search",
    outputHint: "{ query, results: [{ title, url, snippet }], text }",
    label: "Web search",
    category: "Integrations",
    description: "Search the web with the provider set in Settings → Integrations.",
    icon: "Search",
    color: "#3b82f6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "query", label: "Query", kind: "text", default: "{{input.text}}", required: true },
      { key: "count", label: "Results", kind: "number", default: 5, help: "1 to 10." },
    ],
    summary: (c) => truncate(c.query, 40),
  },
  {
    type: "fetch_url",
    outputHint: "{ url, status, title, text, truncated }",
    label: "Read web page",
    category: "Integrations",
    description: "Fetch a page and turn it into readable text for an LLM.",
    icon: "Link",
    color: "#3b82f6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "url", label: "URL", kind: "text", default: "{{prev.results[0].url}}", required: true },
      { key: "maxChars", label: "Max characters", kind: "number", default: 20000 },
      { key: "allowedHosts", label: "Private hosts allowed", kind: "text", default: "", raw: true, help: "Comma-separated. Private/local addresses are refused unless listed here." },
    ],
    summary: (c) => truncate(c.url, 40),
  },
  {
    type: "send_email",
    outputHint: "{ to, subject, delivered }",
    label: "Send email",
    category: "Integrations",
    description: "Send an email with the SMTP settings in Settings → Users & sign-in.",
    icon: "Mail",
    color: "#3b82f6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      { key: "to", label: "To", kind: "text", default: "", required: true, placeholder: "a@example.com, b@example.com" },
      { key: "subject", label: "Subject", kind: "text", default: "", required: true },
      { key: "body", label: "Body", kind: "textarea", default: "{{prev.text}}", required: true, rows: 6 },
      {
        key: "format",
        label: "Format",
        kind: "select",
        default: "text",
        options: [
          { value: "text", label: "Plain text" },
          { value: "html", label: "HTML" },
        ],
      },
    ],
    summary: (c) => `to ${truncate(c.to, 36)}`,
  },
  {
    type: "chat_message",
    outputHint: "{ status, ok, body }",
    label: "Chat message",
    category: "Integrations",
    description: "Post a message to Slack, Discord, Microsoft Teams or any webhook.",
    icon: "MessageSquare",
    color: "#3b82f6",
    inputs: ["in"],
    outputs: ["out"],
    fields: [
      {
        key: "service",
        label: "Service",
        kind: "select",
        default: "slack",
        options: [
          { value: "slack", label: "Slack" },
          { value: "discord", label: "Discord" },
          { value: "teams", label: "Microsoft Teams" },
          { value: "generic", label: "Other (POST { text })" },
        ],
      },
      { key: "webhookUrl", label: "Incoming webhook URL", kind: "text", default: "", required: true, raw: true, help: "Create one in the channel's integration settings." },
      { key: "text", label: "Message", kind: "textarea", default: "{{prev.text}}", required: true, rows: 4 },
    ],
    summary: (c) => `${c.service ?? "slack"}: ${truncate(c.text, 30)}`,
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

/** Switch cases: one per line, trimmed, unique, never "default". */
export function parseCases(v: unknown): string[] {
  const lines = String(v ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && l !== "default");
  return [...new Set(lines)];
}

export const NODE_META_MAP: Record<string, NodeMeta> = Object.fromEntries(NODE_METAS.map((m) => [m.type, m]));

export type ErrorMode = "fail" | "continue" | "route";

export const ON_ERROR_FIELD: FieldDef = {
  key: "onError",
  label: "On error",
  kind: "select",
  default: "fail",
  options: [
    { value: "fail", label: "Fail the run" },
    { value: "continue", label: "Continue, with { error } as the output" },
    { value: "route", label: "Go to the error output" },
  ],
  help: "Applies after any retries.",
};

export const RETRY_FIELDS: FieldDef[] = [
  { key: "retries", label: "Retries", kind: "number", default: 0, help: "Run the step again this many times (0–5) before giving up." },
  { key: "retryDelayMs", label: "First retry after (ms)", kind: "number", default: 1000, help: "Doubles on each retry, up to 60 s." },
];

/** Nodes that retrying makes no sense for. */
const NO_RETRY = new Set(["trigger", "delay", "output", "approval"]);

/** Settings every node has, after its own fields (error handling, retries). */
export function commonFields(type: string): FieldDef[] {
  if (type === "trigger") return [];
  return [ON_ERROR_FIELD, ...(NO_RETRY.has(type) ? [] : RETRY_FIELDS)];
}

/** onError, reading the older continueOnError boolean when onError isn't set. */
export function errorMode(config: Record<string, unknown> | undefined): ErrorMode {
  const v = config?.onError;
  if (v === "fail" || v === "continue" || v === "route") return v;
  return config?.continueOnError ? "continue" : "fail";
}

export function retryCount(config: Record<string, unknown> | undefined): number {
  const n = Math.floor(Number(config?.retries) || 0);
  return Math.min(5, Math.max(0, n));
}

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

/** The output handles of a node, given its config. */
export function nodeOutputs(type: string, config: Record<string, unknown> | undefined): string[] {
  const meta = NODE_META_MAP[type];
  if (!meta) return [];
  const base = meta.outputsFor ? meta.outputsFor({ ...defaultConfig(type), ...(config ?? {}) }) : meta.outputs;
  // "Go to the error output" adds an error branch to any node that has outputs.
  if (type !== "trigger" && base.length && errorMode(config) === "route" && !base.includes("error")) return [...base, "error"];
  return base;
}

/** Whether a node routes to one of several named outputs (so each connection needs a handle). */
export function isBranching(type: string, config: Record<string, unknown> | undefined): boolean {
  return !!NODE_META_MAP[type]?.outputsFor || nodeOutputs(type, config).length > 1;
}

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
