import { describe, it, expect, vi, beforeAll } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent } from "./helpers";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({ getChatModel: () => fakeModel, ProviderConfigError: class extends Error {} }));

// Stand-in for the JSONPlaceholder customer API.
const CUSTOMERS: Record<string, unknown[]> = { "Sincere@april.biz": [{ name: "Leanne Graham", email: "Sincere@april.biz", company: { name: "Romaguera-Crona" } }] };
vi.mock("@/engine/tools/http", () => ({
  httpRequest: async ({ url }: { url: string }) => ({ status: 200, ok: true, headers: {}, body: CUSTOMERS[new URL(url).searchParams.get("email") ?? ""] ?? [] }),
}));

const { createSupportTour } = await import("@/lib/examples/supportTour");
const { getWorkflow } = await import("@/lib/repo");
const { validateGraph } = await import("@/engine/validate");
const { runWorkflow } = await import("@/engine/run");

const classify = (urgency: number, category = "billing") => new AIMessage(JSON.stringify({ category, urgency, sentiment: "neutral", summary: "Customer asks about a refund" }));
type Result = { route: string; reply: string; customer: string | null; ticketId: string; policySources: string[]; toolsUsed: string[] };

let agentId: string;
let workflowId: string;
beforeAll(async () => {
  agentId = makeAgent();
  ({ workflowId } = await createSupportTour(agentId));
});

describe("Support triage guided tour", () => {
  it("is a valid graph that uses nearly every node type, with notes everywhere", () => {
    const g = getWorkflow(workflowId).graph;
    expect(validateGraph(g)).toEqual([]);
    expect(new Set(g.nodes.map((n) => n.type))).toEqual(new Set(["trigger", "set_variable", "transform", "llm", "http_request", "kb_retrieve", "merge", "condition", "agent", "memory_clear", "template", "output"]));
    expect(g.nodes.every((n) => String(n.data.config.notes ?? "").length > 40)).toBe(true);
  });

  it("asks an unknown sender to verify, after clearing memory", async () => {
    fakeModel = new ScriptedChatModel([classify(2)]);
    const r = await runWorkflow({ workflowId, input: { email: "someone@example.com", subject: "Help", message: "What plan is my company on?" } });
    expect(r.error ?? "").toBe("");
    const out = r.output as Result;
    expect(out).toMatchObject({ route: "verify-identity", customer: null });
    expect(out.ticketId).toMatch(/^T-/);
    expect(out.reply).toContain("someone@example.com");
  });

  it("auto-replies to a known customer when the policy answers the question", async () => {
    fakeModel = new ScriptedChatModel([classify(2), new AIMessage("yes"), new AIMessage("Hi Leanne, duplicate charges are refunded within 5 business days. — Acme Support")]);
    const r = await runWorkflow({ workflowId, input: { email: "Sincere@april.biz", subject: "Refund", message: "How long do refunds for duplicate charges take?" }, sessionId: "tour-test" });
    const out = r.output as Result;
    expect(out).toMatchObject({ route: "auto-reply", customer: "Leanne Graham" });
    expect(out.policySources).toContain("refunds-and-billing.md");
    // The reply prompt was personalised from the HTTP lookup and grounded in the handbook.
    const replyPrompt = String(fakeModel.calls.at(-1)!.at(-1)!.content);
    expect(replyPrompt).toContain("Customer: Leanne Graham (Romaguera-Crona)");
    expect(replyPrompt).toContain("5 business days");
  });

  it("routes account-specific work to a human", async () => {
    fakeModel = new ScriptedChatModel([classify(2, "account"), new AIMessage("no")]);
    const out = (await runWorkflow({ workflowId, input: { email: "Sincere@april.biz", subject: "Export", message: "Please export all our invoices for 2024." } })).output as Result;
    expect(out.route).toBe("human-queue");
    expect(out.reply).toContain("Hi Leanne Graham");
    expect(out.reply).toContain("account team");
  });

  it("escalates urgent tickets through the agent, which calls the notify workflow", async () => {
    fakeModel = new ScriptedChatModel([
      classify(5),
      new AIMessage({ content: "", tool_calls: [{ id: "t1", name: "knowledge_base_search", args: { query: "SLA for duplicate charge" } }] }),
      new AIMessage({ content: "", tool_calls: [{ id: "t2", name: "workflow_notify_on_call", args: { input: JSON.stringify({ priority: "P1", summary: "Charged twice", deadline: "in 1 hour" }) } }] }),
      new AIMessage("Sorry Leanne! We've paged our on-call team; you'll hear from us within 1 hour. — Acme Support"),
    ]);
    const out = (await runWorkflow({ workflowId, input: { email: "Sincere@april.biz", subject: "Charged twice", message: "I was charged twice, urgent!" } })).output as Result;
    expect(out.route).toBe("escalated");
    expect(out.toolsUsed).toEqual(["knowledge_base_search", "workflow_notify_on_call"]);
    // The notify workflow's Output came back to the agent as the tool result.
    const toolResult = fakeModel.calls.at(-1)!.at(-1)!;
    expect(String(toolResult.content)).toContain("🚨 P1 escalation");
  });

  it("reuses the knowledge base and notify workflow when added again", async () => {
    const a = await createSupportTour(agentId);
    const b = await createSupportTour(agentId);
    expect(a.kbId).toBe(b.kbId);
    expect(a.notifyWorkflowId).toBe(b.notifyWorkflowId);
  });
});

describe("Order digest example", () => {
  it("loops over the orders, routes each by status, and finishes without SMTP", async () => {
    const { createOrderDigest } = await import("@/lib/examples/orderDigest");
    const { workflowId: digest, handleOrderWorkflowId } = createOrderDigest(agentId);
    expect(validateGraph(getWorkflow(digest).graph)).toEqual([]);
    expect(validateGraph(getWorkflow(handleOrderWorkflowId).graph)).toEqual([]);
    // Adding it again reuses the per-order workflow.
    expect(createOrderDigest(agentId).handleOrderWorkflowId).toBe(handleOrderWorkflowId);

    const sample = getWorkflow(digest).graph.nodes.find((x) => x.type === "trigger")!.data.config.sampleInput;
    const r = await runWorkflow({ workflowId: digest, input: sample });
    expect(r.status).toBe("succeeded");
    expect(r.output).toBe(
      [
        "Orders: 5, to follow up: 1",
        "",
        "✅ #1001 Ada: paid 42",
        "⚠️ #1002 Grace: payment failed (99). Follow up.",
        "↩️ #1003 Linus: refunded 15",
        "✅ #1004 Margaret: paid 120",
        '❓ #1005 Alan: unknown status "on hold"',
      ].join("\n"),
    );
  });
});
