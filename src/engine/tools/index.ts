import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";
import { inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { evalMath, runSandboxed } from "@/lib/sandbox";
import { metadataFacets, searchKnowledgeBase } from "@/lib/rag/kb";
import { MetadataFilterSchema } from "@/lib/rag/chunkingConfig";
import { agentScope, kvGet, kvList, kvSet } from "@/lib/kv";
import { parseRecipients, recipientAllowed, sendWorkflowEmail } from "@/lib/email";
import { httpRequest } from "./http";
import { fetchPage, webSearch } from "@/lib/web";
import { hostAllowed } from "@/lib/netguard";
import { interrupt } from "@langchain/langgraph";
import type { RunContext } from "../context";
import type { ApprovalDecision } from "../types";

export interface ToolBuildOptions {
  tools: string[];
  kbId?: string;
  workflowIds?: string[];
  httpAllowlist?: string;
  emailAllowlist?: string;
  run: RunContext;
}

const asText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/** The search tool's description, naming the metadata keys this knowledge base's documents can be filtered by. */
function kbSearchDescription(kbId: string) {
  const base = "Search the knowledge base for passages relevant to a query. Use it for questions about the user's documents.";
  const facets = metadataFacets(kbId);
  if (!facets.length) return base;
  const list = facets.map((f) => (f.values.length ? `${f.key} (${f.values.map((v) => JSON.stringify(v)).join(", ")}${f.more ? ", …" : ""})` : f.key)).join("; ");
  return `${base} To narrow the search, pass a filter on document metadata. Keys and some of their values: ${list}. Filter only when the question clearly calls for it.`;
}

/** Build LangChain tools for an Agent node from its config. */
export function buildTools(opts: ToolBuildOptions): StructuredToolInterface[] {
  const out: StructuredToolInterface[] = [];
  const enabled = new Set(opts.tools);

  if (enabled.has("calculator")) {
    out.push(
      tool(async ({ expression }) => String(await evalMath(expression)), {
        name: "calculator",
        description:
          "Evaluate a math expression. Math functions and constants are available unqualified, e.g. `sqrt(2) * PI`, `pow(1.05, 10)`, `(3+4)*2`.",
        schema: z.object({ expression: z.string().describe("A JavaScript math expression") }),
      }),
    );
  }

  if (enabled.has("current_time")) {
    out.push(
      tool(async () => new Date().toString(), {
        name: "current_time",
        description: "Get the current local date and time.",
        schema: z.object({}),
      }),
    );
  }

  if (enabled.has("http_request")) {
    const allow = (opts.httpAllowlist ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    out.push(
      tool(
        async ({ method, url, headers, body }) => {
          const host = new URL(url).hostname.toLowerCase();
          if (allow.length && !allow.some((a) => host === a || host.endsWith(`.${a}`))) {
            return `Error: host ${host} is not in the allowed hosts list (${allow.join(", ")}).`;
          }
          const res = await httpRequest({ method, url, headers, body, timeoutMs: 30000, signal: opts.run.signal });
          const text = asText(res.body);
          return JSON.stringify({ status: res.status, body: text.length > 20000 ? `${text.slice(0, 20000)}…[truncated]` : res.body });
        },
        {
          name: "http_request",
          description: "Make an HTTP request to a URL and return the status and response body.",
          schema: z.object({
            method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
            url: z.string().describe("Absolute URL"),
            headers: z.record(z.string(), z.string()).optional(),
            body: z.string().optional().describe("Request body (JSON string for JSON APIs)"),
          }),
        },
      ),
    );
  }

  if (enabled.has("js_code")) {
    out.push(
      tool(
        async ({ code }) => {
          const r = await runSandboxed(code, {}, { timeoutMs: 3000 });
          return JSON.stringify(r);
        },
        {
          name: "run_javascript",
          description:
            "Run JavaScript in an isolated sandbox (no network/filesystem). The code is a function body: use `return` for the result; console.log output is captured.",
          schema: z.object({ code: z.string() }),
        },
      ),
    );
  }

  if (enabled.has("kb_search") && opts.kbId) {
    const kbId = opts.kbId;
    out.push(
      tool(
        async ({ query, k, filter }) => {
          const active = filter && Object.keys(filter).length ? filter : undefined;
          const hits = await searchKnowledgeBase(kbId, query, k ?? 4, active);
          if (!hits.length) return active ? `No passages match the filter ${JSON.stringify(active)}. Try another filter, or none.` : "No relevant documents found.";
          return hits.map((h, i) => `[${i + 1}] (${h.document}${h.section ? ` › ${h.section}` : ""}, v${h.version}, score ${h.score})\n${h.content}`).join("\n\n");
        },
        {
          name: "knowledge_base_search",
          description: kbSearchDescription(kbId),
          schema: z.object({
            query: z.string(),
            k: z.number().int().min(1).max(10).optional(),
            filter: MetadataFilterSchema.optional().describe(
              'Only search documents whose metadata matches, e.g. {"plan": "pro"}. Every key must match; a list of values matches any of them. Leave it out to search everything.',
            ),
          }),
        },
      ),
    );
  }

  if (enabled.has("send_email")) {
    const allowlist = opts.emailAllowlist ?? "";
    out.push(
      tool(
        async ({ to, subject, body }) => {
          let recipients: string[];
          try {
            recipients = parseRecipients(to);
          } catch (e) {
            return `Error: ${(e as Error).message}`;
          }
          const blocked = recipients.filter((r) => !recipientAllowed(r, allowlist));
          if (blocked.length) {
            return `Error: not allowed to email ${blocked.join(", ")}. ${allowlist.trim() ? `Allowed recipients: ${allowlist}.` : "Only the app's own users can be emailed."}`;
          }
          return JSON.stringify(await sendWorkflowEmail({ to: recipients, subject, body }));
        },
        {
          name: "send_email",
          description: "Send a plain-text email. Only allowed recipients can be emailed; others are refused.",
          schema: z.object({
            to: z.string().describe("Recipient address(es), comma-separated"),
            subject: z.string(),
            body: z.string().describe("Plain-text body"),
          }),
        },
      ),
    );
  }

  if (enabled.has("fetch_url")) {
    const allow = (opts.httpAllowlist ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    out.push(
      tool(
        async ({ url }) => {
          try {
            const host = new URL(url).hostname.toLowerCase();
            if (allow.length && !hostAllowed(host, allow)) return `Error: host ${host} is not in the allowed hosts list (${allow.join(", ")}).`;
            const page = await fetchPage(url, { allowlist: allow, signal: opts.run.signal });
            return `${page.title ? `# ${page.title}\n` : ""}${page.url} (HTTP ${page.status})\n\n${page.text}`;
          } catch (e) {
            return `Error: ${(e as Error).message}`;
          }
        },
        {
          name: "fetch_url",
          description: "Read a web page and return its text (links kept as 'text (url)'). Use it to read search results or pages the user mentions.",
          schema: z.object({ url: z.string().describe("Absolute http(s) URL") }),
        },
      ),
    );
  }

  // Added even when no provider is set: the tool's error tells the user where to set one up.
  if (enabled.has("web_search")) {
    out.push(
      tool(
        async ({ query, count }) => {
          try {
            const results = await webSearch(query, count ?? 5, opts.run.signal);
            if (!results.length) return "No results.";
            return results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`).join("\n\n");
          } catch (e) {
            return `Error: ${(e as Error).message}`;
          }
        },
        {
          name: "web_search",
          description: "Search the web. Returns titles, URLs and snippets; read a page with fetch_url for details.",
          schema: z.object({ query: z.string(), count: z.number().int().min(1).max(10).optional() }),
        },
      ),
    );
  }

  if (enabled.has("data_store")) {
    const scope = agentScope(opts.run.agentId);
    out.push(
      tool(
        async ({ key }) => {
          const hit = kvGet(scope, key);
          return hit ? JSON.stringify({ key, value: hit.value }) : `No value stored under "${key}".`;
        },
        {
          name: "store_get",
          description: "Read a value saved earlier (by any run of this agent) under a key.",
          schema: z.object({ key: z.string() }),
        },
      ),
      tool(
        async ({ key, value, ttlSeconds }) => {
          let v: unknown = value;
          try {
            v = JSON.parse(value);
          } catch {
            /* keep as text */
          }
          kvSet(scope, key, v, ttlSeconds);
          return `Saved "${key}".`;
        },
        {
          name: "store_set",
          description: "Save a value under a key so later runs of this agent can read it. Overwrites any existing value.",
          schema: z.object({
            key: z.string(),
            value: z.string().describe("Text, or JSON for structured values"),
            ttlSeconds: z.number().int().positive().optional().describe("Forget the value after this many seconds"),
          }),
        },
      ),
      tool(
        async ({ prefix }) => {
          const items = kvList(scope, prefix ?? "", 50);
          return items.length ? JSON.stringify(items.map(({ key, value }) => ({ key, value }))) : "Nothing stored yet.";
        },
        {
          name: "store_list",
          description: "List saved keys and values (up to 50), optionally only keys starting with a prefix.",
          schema: z.object({ prefix: z.string().optional() }),
        },
      ),
    );
  }

  // Only offered when the run can pause: an agent started through another agent's tool can't wait.
  if (enabled.has("ask_human") && opts.run.canPause) {
    out.push(
      tool(
        async ({ question }) => {
          // Pauses the agent (and with it the run) until someone answers on the Approvals page or by email.
          const reply = interrupt<{ question: string }, ApprovalDecision>({ question });
          if (reply.expired) return "No one answered in time. Carry on without the answer, and say what you assumed.";
          return `${reply.by ? `${reply.by} answered` : "The answer"}: ${reply.answer ?? ""}`;
        },
        {
          name: "ask_human",
          description:
            "Ask a person a question and wait for the answer. Use it only when you can't go on without information or a decision only a person can give. The run pauses until they answer, which can take hours. Ask one clear, self-contained question.",
          schema: z.object({ question: z.string().describe("The question, with the context the person needs to answer it") }),
        },
      ),
    );
  }

  if (enabled.has("call_workflow") && opts.workflowIds?.length) {
    const wfs = db
      .select({ id: schema.workflows.id, name: schema.workflows.name, description: schema.workflows.description })
      .from(schema.workflows)
      .where(inArray(schema.workflows.id, opts.workflowIds))
      .all();
    for (const wf of wfs) {
      if (wf.id === opts.run.workflowId) continue; // no direct self-recursion
      const name = `workflow_${wf.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || wf.id}`;
      out.push(
        tool(
          async ({ input }, config) => {
            let payload: unknown = { text: input };
            try {
              const parsed = JSON.parse(input);
              if (parsed && typeof parsed === "object") payload = parsed;
            } catch {
              /* plain text */
            }
            // Tell the run which step (and tool call) this is, so the sub-run's cost lands there.
            const stepId = config?.metadata?.wf_step;
            const toolCallId = (config as { toolCall?: { id?: string } } | undefined)?.toolCall?.id;
            return asText(await opts.run.callWorkflow(wf.id, payload, { stepId: typeof stepId === "string" ? stepId : undefined, toolCallId }));
          },
          {
            name,
            description: `Run the "${wf.name}" workflow. ${wf.description || ""}`.trim(),
            schema: z.object({ input: z.string().describe("Text input, or a JSON object string, for the workflow") }),
          },
        ),
      );
    }
  }

  return out;
}
