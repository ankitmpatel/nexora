import { and, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { defaultConfig } from "@/engine/nodes/meta";
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "@/engine/types";
import { createWorkflow } from "@/lib/repo";
import { ingestDocument } from "@/lib/rag/kb";

/**
 * "Support triage — guided tour": one realistic workflow that uses nearly every node type,
 * with a note on each node explaining what it does and how data flows into the next one.
 *
 * Story: Acme Cloud receives a support ticket { email, subject, message }.
 *   prepare → (classify | look up customer | find policy, in parallel) → join → route:
 *     urgent            → Agent escalates (searches SLA, computes deadline, calls the "Notify on-call" workflow)
 *     known customer    → LLM judge: can the policy answer it? → auto-reply (with memory) | human queue
 *     unknown sender    → clear memory (don't leak history) → ask them to verify
 *   → join any branch → package the result → Output
 *
 * Laid out in two rows so it stays readable when the canvas fits to screen.
 */

export const TOUR_NAME = "Support triage — guided tour";
export const TOUR_KB_NAME = "Acme Support Handbook";
export const NOTIFY_NAME = "Notify on-call";

const X = 270; // column spacing
const n = (id: string, type: string, col: number, y: number, label: string, config: Record<string, unknown>, notes: string): WorkflowNode => ({
  id,
  type,
  position: { x: col * X, y },
  data: { label, config: { ...defaultConfig(type), ...config, notes } },
});
const e = (source: string, target: string, sourceHandle?: "true" | "false"): WorkflowEdge => ({
  id: `e_${source}_${sourceHandle ?? "out"}_${target}`,
  source,
  target,
  sourceHandle: sourceHandle ?? null,
});

const HANDBOOK: { name: string; content: string }[] = [
  {
    name: "sla-and-priorities.md",
    content: `# Response times (SLA)

Every ticket gets a priority.

- P1 — outage, security incident, data loss, or a customer charged twice: first response within 1 hour, 24/7. Page the on-call engineer.
- P2 — billing errors, a feature broken for one customer: first response within 4 hours on business days.
- P3 — questions, how-to, feature requests: first response within 1 business day.

Escalations must include the ticket id, a one-line summary, and the response deadline.`,
  },
  {
    name: "refunds-and-billing.md",
    content: `# Refunds and billing

- Monthly plans can be refunded within 30 days of the charge.
- Annual plans are refunded pro rata for the unused months.
- Duplicate charges (charged twice) are always refunded in full within 5 business days, no questions asked. Billing reverses the duplicate as soon as the ticket is confirmed.
- Invoices can be downloaded from Settings → Billing → Invoices.
- We never ask for full card numbers by email.`,
  },
  {
    name: "account-and-security.md",
    content: `# Account and security

- Password reset: use "Forgot password" on the login page. The link is valid for 30 minutes.
- Two-factor authentication can be enabled under Settings → Security.
- Acme staff will never ask for your password.
- We only discuss an account with a sender whose email matches the account. Otherwise ask them to write from the account email or send their account id.
- Data deletion requests are completed within 30 days.`,
  },
  {
    name: "troubleshooting.md",
    content: `# Troubleshooting

- Check status.acme.example for ongoing incidents before debugging.
- API rate limit: 100 requests per minute per key; a 429 response means slow down and retry after the Retry-After header.
- Dashboard not loading: clear the browser cache and disable extensions, then try a private window.
- Webhooks are retried 5 times with exponential backoff.`,
  },
];

function notifyGraph(): WorkflowGraph {
  return {
    nodes: [
      n("in", "trigger", 0, 100, "Escalation request", { sampleInput: { priority: "P1", summary: "Customer charged twice for order #48213", deadline: "in 1 hour" } }, "Called as a tool by the escalation Agent in the guided tour. The agent passes a JSON string, which becomes this run's input: { priority, summary, deadline }."),
      n("page", "template", 1, 100, "Format page", { template: "🚨 {{input.priority}} escalation\n{{input.summary}}\nRespond by: {{input.deadline}}" }, "Builds the on-call message from {{input.*}}. In a real setup, follow this with an HTTP Request to Slack, PagerDuty or email."),
      n("done", "output", 2, 100, "Notification", { name: "notification", value: "{{prev.text}}" }, "Whatever this Output returns is what the calling agent sees as the tool result."),
    ],
    edges: [e("in", "page"), e("page", "done")],
  };
}

function tourGraph(kbId: string): WorkflowGraph {
  const nodes: WorkflowNode[] = [
    n(
      "ticket",
      "trigger",
      0,
      200,
      "1 · New ticket",
      {
        sampleInput: {
          email: "Sincere@april.biz",
          subject: "Charged twice for order #48213",
          message: "Hi, my card was charged twice for order #48213 this morning. This is urgent, please refund the duplicate charge ASAP.",
        },
      },
      `START HERE. The run input is the ticket: { email, subject, message }. Every node can read it as {{input.email}}, {{input.message}}…

Try these inputs (Run → edit JSON):
• Urgent → Agent path: the sample above.
• Known customer, policy question → auto-reply: {"email":"Shanna@melissa.tv","subject":"Annual plan refund","message":"How are refunds handled if I cancel my annual plan?"}
• Known customer, account-specific → human queue: {"email":"Shanna@melissa.tv","subject":"Export","message":"Can you export all invoices for my team for 2024 and send them to finance?"}
• Unknown sender → verify path: {"email":"someone@example.com","subject":"Help","message":"Please tell me what plan my company is on."}

Switch Trigger type to Webhook to receive tickets from your helpdesk.`,
    ),
    n(
      "ctx",
      "set_variable",
      1,
      200,
      "2 · Ticket id",
      { name: "ticketId", useExpression: true, expression: `"T-" + Date.now().toString(36).toUpperCase()` },
      `Set variable stores a value in vars so ANY later node can use it, even ones not directly connected: {{vars.ticketId}}.

This one is computed with a JS expression. (Use the plain Value field for templates instead.) Its output, { ticketId }, is also available as {{nodes.ctx.ticketId}}.`,
    ),
    n(
      "normalize",
      "transform",
      2,
      200,
      "3 · Clean up & extract",
      {
        code: `// Code nodes run sandboxed JavaScript. Available: input, prev, nodes, vars.
// Whatever you return becomes this node's output ({{nodes.normalize.*}}).
const text = \`\${input.subject ?? ""}\\n\\n\${input.message ?? input.text ?? ""}\`.trim();
const lower = text.toLowerCase();
const urgentWords = ["outage", "down", "urgent", "asap", "charged twice", "security", "hacked", "data loss"]
  .filter((w) => lower.includes(w));
const orderId = (text.match(/#(\\d{4,})/) || [])[1] ?? null;
return {
  email: String(input.email ?? "").trim(),
  text,
  orderId,
  urgentWords,
  wordCount: text.split(/\\s+/).filter(Boolean).length,
};`,
      },
      `Deterministic pre-processing before any AI: joins subject + message, finds urgent keywords, and pulls out an order number with a regex.

Later nodes read {{nodes.normalize.text}}, {{nodes.normalize.email}}, and nodes.normalize.urgentWords. Open "Last run output" below to see the exact shape.`,
    ),
    n(
      "classify",
      "llm",
      3,
      0,
      "4a · Classify (LLM → JSON)",
      {
        systemPrompt: "You triage support tickets for Acme Cloud. Respond with JSON only.",
        prompt: `Classify this ticket.

{{nodes.normalize.text}}

Return JSON with exactly these keys:
{"category": "billing" | "technical" | "account" | "other", "urgency": 1-5 (5 = outage, security or money taken wrongly), "sentiment": "negative" | "neutral" | "positive", "summary": "one sentence"}`,
        jsonOutput: true,
        maxTokens: 1024,
      },
      `Runs in PARALLEL with 4b and 4c: all three leave step 3, so LangGraph runs them at the same time.

"Parse JSON output" is on, so the output is { text, json }. Later nodes use {{nodes.classify.json.category}} and nodes.classify.json.urgency.`,
    ),
    n(
      "lookup",
      "http_request",
      3,
      200,
      "4b · Look up customer (HTTP)",
      { method: "GET", url: "https://jsonplaceholder.typicode.com/users?email={{nodes.normalize.email}}", continueOnError: true, timeoutMs: 10000 },
      `Calls an API with the email in the URL. JSONPlaceholder is a free fake API standing in for your CRM.

HTTP output is { status, ok, headers, body }, and the parsed JSON is under body. This API returns an array, so the customer's name is {{nodes.lookup.body[0].name}} (not nodes.lookup.name!).

"Continue on error" is on: if the API is down, the output becomes { error } and the run carries on as an unknown customer.`,
    ),
    n(
      "policy",
      "kb_retrieve",
      3,
      400,
      "4c · Find policy (RAG)",
      { kbId, query: "{{nodes.normalize.text}}", topK: 2 },
      `Searches the "${TOUR_KB_NAME}" knowledge base (Knowledge page) for the passages most similar to the ticket.

Output: { text, chunks: [{ content, score, document }] }. {{nodes.policy.text}} is ready to paste into a prompt, which is how RAG grounds the LLM in your own documents.`,
    ),
    n(
      "gather",
      "merge",
      4,
      200,
      "5 · Wait for all three",
      { mode: "all" },
      `Merge in "Wait for all inputs" mode is a JOIN: it runs once, after 4a, 4b and 4c have all finished.

Its output is { inputs: { classify, lookup, policy }, items: [...] }, but most nodes simply read {{nodes.<id>}} directly.`,
    ),
    n(
      "is_urgent",
      "condition",
      0,
      880,
      "6 · Urgent?",
      { mode: "expression", expression: "(nodes.classify.json?.urgency ?? 0) >= 4 || nodes.normalize.urgentWords.length >= 2" },
      `Condition in JavaScript-expression mode. It combines the LLM's judgement (urgency ≥ 4) with the keyword count from step 3, so an AI misjudgement alone can't hide an outage.

Only ONE branch runs: true → Agent escalation, false → customer checks. The canvas shows which way it went after a run.`,
    ),
    n(
      "escalate",
      "agent",
      1,
      700,
      "7 · Escalation agent",
      {
        systemPrompt: `You are the escalation desk at Acme Cloud. For every ticket:
1. Use knowledge_base_search to find the SLA (response time) for this kind of issue.
2. Use current_time, then calculator if needed, to state the exact response deadline.
3. Call the workflow_notify_on_call tool once, with a JSON string: {"priority": "P1", "summary": "<one line>", "deadline": "<time>"}.
4. Finally write the reply to the customer: apologise, confirm what happens next and by when. Max 120 words, sign as "Acme Support".`,
        prompt: `Ticket {{vars.ticketId}} from {{nodes.lookup.body[0].name}} <{{nodes.normalize.email}}>
Order: {{nodes.normalize.orderId}}
Classification: {{nodes.classify.json.summary}} (urgency {{nodes.classify.json.urgency}})

{{nodes.normalize.text}}`,
        tools: ["kb_search", "current_time", "calculator", "call_workflow"],
        kbId,
        workflowIds: [],
        maxIterations: 8,
      },
      `An Agent decides by itself which tools to call and in what order (a ReAct loop), unlike an LLM node, which makes one call.

Tools here: knowledge base search, clock, calculator, and "Call other workflows". The "${NOTIFY_NAME}" workflow becomes the tool workflow_notify_on_call.

Its output, { text, steps }, lists every tool call. Watch them stream in the Console while it runs.`,
    ),
    n(
      "known_customer",
      "condition",
      1,
      1000,
      "7 · Known customer?",
      { mode: "compare", left: "{{nodes.lookup.body[0].email}}", operator: "is_not_empty", right: "" },
      `Condition in Compare mode: checks that the HTTP lookup found someone.

If the API returned [] or failed, {{nodes.lookup.body[0].email}} resolves to nothing → false. (You'll see a yellow "resolved to nothing" warning in that case. That's expected here, and it's how you spot a wrong path elsewhere.)`,
    ),
    n(
      "answerable",
      "condition",
      2,
      900,
      "8 · Policy answers it?",
      {
        mode: "llm",
        question: `Policy excerpts:
{{nodes.policy.text}}

Customer message:
{{nodes.normalize.text}}

Can this message be fully answered using only the policy excerpts above, without looking at the customer's account or doing work for them?`,
      },
      `Condition in "Ask an LLM" mode: the model answers yes/no, and the run routes on that.

Use it for fuzzy decisions that are hard to code. The output { result, answer } shows what the model said.`,
    ),
    n(
      "forget",
      "memory_clear",
      2,
      1130,
      "8 · Clear memory",
      { memoryKey: "support" },
      `Security step: the sender isn't a known customer, so wipe this session's conversation memory (key "support"). That way a stranger can't see a previous conversation held in the same session.

The memory itself is written by the auto-reply LLM (step 9) when "Conversation memory" is on.`,
    ),
    n(
      "reply",
      "llm",
      3,
      760,
      "9 · Auto-reply (memory)",
      {
        systemPrompt: "You are a friendly Acme Cloud support agent. Answer only from the policy excerpts you are given. If this customer wrote before in this conversation, briefly acknowledge it.",
        prompt: `Customer: {{nodes.lookup.body[0].name}} ({{nodes.lookup.body[0].company.name}})
Ticket: {{vars.ticketId}}

Policy excerpts:
{{nodes.policy.text}}

Message:
{{nodes.normalize.text}}

Write the reply (max 120 words). Sign as "Acme Support".`,
        useMemory: true,
        memoryKey: "support",
      },
      `An LLM node grounded in RAG ({{nodes.policy.text}}) and personalised from the HTTP lookup ({{nodes.lookup.body[0].name}}).

"Conversation memory" is on (key "support"). Run twice with the same Session id (e.g. the customer's email) and the second reply remembers the first. The Agent page lists the sessions.`,
    ),
    n(
      "handoff",
      "template",
      3,
      960,
      "9 · Route to a human",
      {
        template:
          "Hi {{nodes.lookup.body[0].name}}, thanks for reaching out. Your ticket {{vars.ticketId}} is with our {{nodes.classify.json.category}} team.\nSummary: {{nodes.classify.json.summary}}\nWe'll get back to you within one business day.\n— Acme Support",
      },
      `A Template node: plain text built from upstream values, with no AI and no cost. It's ideal for fixed messages.

Output: { text }. Set "Output format" to JSON to build structured data instead.`,
    ),
    n(
      "unknown_msg",
      "template",
      3,
      1150,
      "9 · Ask to verify",
      {
        template:
          "Hi, thanks for contacting Acme Cloud. We couldn't find an account for {{nodes.normalize.email}}. To protect customer data, please write from the email address on your account, or reply with your account id. (Ticket {{vars.ticketId}})\n— Acme Support",
      },
      "Reply for unknown senders, following the account & security policy in the handbook.",
    ),
    n(
      "finalize",
      "merge",
      4,
      960,
      "10 · First branch wins",
      { mode: "any" },
      `Merge in "Continue on any input" mode: four branches lead here, but only one runs per ticket, and this node continues as soon as it arrives.

Compare step 5: "Wait for all" would never fire here, because three of these branches never run.`,
    ),
    n(
      "package",
      "transform",
      5,
      960,
      "11 · Package result",
      {
        code: `// Collect a tidy result from whichever branch ran.
const route = nodes.escalate ? "escalated" : nodes.reply ? "auto-reply" : nodes.handoff ? "human-queue" : "verify-identity";
const branch = nodes.escalate || nodes.reply || nodes.handoff || nodes.unknown_msg;
return {
  ticketId: vars.ticketId,
  route,
  reply: branch?.text ?? "",
  customer: nodes.lookup?.body?.[0]?.name ?? null,
  classification: nodes.classify?.json ?? null,
  policySources: (nodes.policy?.chunks ?? []).map((c) => c.document),
  toolsUsed: (nodes.escalate?.steps ?? []).map((s) => s.tool),
};`,
      },
      `A second Code node turns the run into one clean object, something your helpdesk could save.

Note how it checks which branch ran: nodes.<id> exists only for nodes that actually ran in this run.`,
    ),
    n(
      "result",
      "output",
      6,
      960,
      "12 · Result",
      { name: "result", value: "{{prev}}" },
      `The Output becomes the workflow result: the Console shows it, a webhook with ?wait=1 returns it, and "Call other workflows" tools receive it.

{{prev}} on its own passes the previous node's whole object through unchanged.`,
    ),
  ];

  const edges = [
    e("ticket", "ctx"),
    e("ctx", "normalize"),
    e("normalize", "classify"),
    e("normalize", "lookup"),
    e("normalize", "policy"),
    e("classify", "gather"),
    e("lookup", "gather"),
    e("policy", "gather"),
    e("gather", "is_urgent"),
    e("is_urgent", "escalate", "true"),
    e("is_urgent", "known_customer", "false"),
    e("known_customer", "answerable", "true"),
    e("known_customer", "forget", "false"),
    e("answerable", "reply", "true"),
    e("answerable", "handoff", "false"),
    e("forget", "unknown_msg"),
    e("escalate", "finalize"),
    e("reply", "finalize"),
    e("handoff", "finalize"),
    e("unknown_msg", "finalize"),
    e("finalize", "package"),
    e("package", "result"),
  ];
  return { nodes, edges };
}

async function ensureHandbook(): Promise<string> {
  const existing = db.select().from(schema.knowledgeBases).where(eq(schema.knowledgeBases.name, TOUR_KB_NAME)).get();
  if (existing) return existing.id;
  const id = nanoid();
  // Built-in embeddings: works without any API key.
  db.insert(schema.knowledgeBases)
    .values({ id, name: TOUR_KB_NAME, description: "Sample policies used by the Support triage guided tour.", embeddingProvider: "local", embeddingModel: "lexical-v1" })
    .run();
  for (const doc of HANDBOOK) await ingestDocument(id, doc.name, doc.content);
  return id;
}

/** Create the tour for an agent: knowledge base (shared), the notify sub-workflow, and the tour workflow. */
export async function createSupportTour(agentId: string) {
  const kbId = await ensureHandbook();
  const notify =
    db
      .select({ id: schema.workflows.id })
      .from(schema.workflows)
      .where(and(eq(schema.workflows.agentId, agentId), eq(schema.workflows.name, NOTIFY_NAME)))
      .get() ?? createWorkflow(agentId, NOTIFY_NAME, "Formats an on-call page. Used as a tool by the Support triage tour's escalation agent.", notifyGraph());

  const graph = tourGraph(kbId);
  const agent = graph.nodes.find((x) => x.id === "escalate")!;
  agent.data.config.workflowIds = [notify.id];
  const wf = createWorkflow(
    agentId,
    TOUR_NAME,
    "A support desk that uses almost every node type. Click a node to read its notes, run it with the sample inputs listed on the trigger, and watch data flow through Input data.",
    graph,
  );
  return { workflowId: wf.id, notifyWorkflowId: notify.id, kbId };
}
