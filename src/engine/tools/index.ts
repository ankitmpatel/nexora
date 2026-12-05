import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";
import { inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { evalMath, runSandboxed } from "@/lib/sandbox";
import { searchKnowledgeBase } from "@/lib/rag/kb";
import { httpRequest } from "./http";
import type { RunContext } from "../context";

export interface ToolBuildOptions {
  tools: string[];
  kbId?: string;
  workflowIds?: string[];
  httpAllowlist?: string;
  run: RunContext;
}

const asText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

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
        async ({ query, k }) => {
          const hits = await searchKnowledgeBase(kbId, query, k ?? 4);
          if (!hits.length) return "No relevant documents found.";
          return hits.map((h, i) => `[${i + 1}] (${h.document}, score ${h.score})\n${h.content}`).join("\n\n");
        },
        {
          name: "knowledge_base_search",
          description: "Search the knowledge base for passages relevant to a query. Use it for questions about the user's documents.",
          schema: z.object({ query: z.string(), k: z.number().int().min(1).max(10).optional() }),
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
