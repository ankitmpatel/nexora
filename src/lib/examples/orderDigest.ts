import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { defaultConfig } from "@/engine/nodes/meta";
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "@/engine/types";
import { createWorkflow } from "@/lib/repo";

/**
 * "Order digest — automation example": loops over a list (For each), routes each item (Switch),
 * and emails a summary (Send email, set to continue on error so it runs without SMTP).
 *
 *   Order digest:       trigger → For each order ─(runs)→ Handle one order → digest (JavaScript) → Send email → Output
 *   Handle one order:   trigger → Switch on status → paid | refunded | failed | default → Output (one line)
 */

export const DIGEST_NAME = "Order digest — automation example";
export const HANDLE_ORDER_NAME = "Handle one order";

const X = 270;
const n = (id: string, type: string, col: number, y: number, label: string, config: Record<string, unknown>, notes: string): WorkflowNode => ({
  id,
  type,
  position: { x: col * X, y },
  data: { label, config: { ...defaultConfig(type), ...config, notes } },
});
const e = (source: string, target: string, sourceHandle?: string): WorkflowEdge => ({
  id: `e_${source}_${sourceHandle ?? "out"}_${target}`,
  source,
  target,
  sourceHandle: sourceHandle ?? null,
});

export const SAMPLE_ORDERS = [
  { id: "1001", customer: "Ada", status: "paid", amount: 42 },
  { id: "1002", customer: "Grace", status: "failed", amount: 99 },
  { id: "1003", customer: "Linus", status: "refunded", amount: 15 },
  { id: "1004", customer: "Margaret", status: "paid", amount: 120 },
  { id: "1005", customer: "Alan", status: "on hold", amount: 7 },
];

export function handleOrderGraph(): WorkflowGraph {
  const line = (id: string, y: number, label: string, text: string, notes: string) => n(id, "template", 2, y, label, { template: text }, notes);
  return {
    nodes: [
      n(
        "order",
        "trigger",
        0,
        200,
        "Order",
        { sampleInput: { item: SAMPLE_ORDERS[1], index: 1, total: SAMPLE_ORDERS.length } },
        `For each runs this workflow once per list item, with { item, index, total } as the input. Run it on its own with the sample input to try one order.`,
      ),
      n(
        "by_status",
        "switch",
        1,
        200,
        "By status",
        { value: "{{input.item.status}}", cases: "paid\nrefunded\nfailed", match: "equals" },
        `Switch has one output per case (one per line in Cases) plus "default" for anything else. Here it matches the order's status exactly; "on hold" matches no case, so it goes out of default.`,
      ),
      line("paid", 0, "Paid", "✅ #{{input.item.id}} {{input.item.customer}}: paid {{input.item.amount}}", "Each case gets its own steps. A template turns the order into one line of the digest."),
      line("refunded", 130, "Refunded", "↩️ #{{input.item.id}} {{input.item.customer}}: refunded {{input.item.amount}}", "Refunds need no action, just a line in the digest."),
      line("failed", 260, "Failed", "⚠️ #{{input.item.id}} {{input.item.customer}}: payment failed ({{input.item.amount}}). Follow up.", "A failed payment is flagged for follow-up. You could add an Approval step or a Chat message here."),
      line("other", 390, "Other", '❓ #{{input.item.id}} {{input.item.customer}}: unknown status "{{input.item.status}}"', "The default output catches statuses no case lists."),
      n(
        "line",
        "output",
        3,
        200,
        "Line",
        { name: "line", value: "{{prev.text}}" },
        `Only one branch runs, so this Output fires once, and {{prev}} is whichever branch ran. Its value is what For each collects for this item.`,
      ),
    ],
    edges: [
      e("order", "by_status"),
      e("by_status", "paid", "paid"),
      e("by_status", "refunded", "refunded"),
      e("by_status", "failed", "failed"),
      e("by_status", "other", "default"),
      e("paid", "line"),
      e("refunded", "line"),
      e("failed", "line"),
      e("other", "line"),
    ],
  };
}

export function digestGraph(handleOrderId: string): WorkflowGraph {
  return {
    nodes: [
      n(
        "orders",
        "trigger",
        0,
        100,
        "Orders",
        { sampleInput: { notify: "", orders: SAMPLE_ORDERS } },
        `Run it with the sample input: five orders, and "notify" for who gets the digest. Put your address in notify to receive it (Send email needs SMTP set up on the server).`,
      ),
      n(
        "each",
        "for_each",
        1,
        100,
        "For each order",
        { items: "{{input.orders}}", workflowId: handleOrderId, concurrency: 3, continueOnItemError: true },
        `For each runs "${HANDLE_ORDER_NAME}" once per order, three at a time, and collects { results, errors, count } in list order. With "Keep going when an item fails" on, one bad order doesn't stop the rest; it lands in errors. Click a run's sub-runs in the run page to see each order's path.`,
      ),
      n(
        "digest",
        "transform",
        2,
        100,
        "Build the digest",
        {
          code: `// prev is For each's output: { results, errors, count }
const lines = prev.results.filter(Boolean);
const followUp = lines.filter((l) => l.startsWith("⚠️")).length;
return {
  followUp,
  text: "Orders: " + prev.count + ", to follow up: " + followUp + "\\n\\n" + lines.join("\\n") +
    (prev.errors.length ? "\\n\\n" + prev.errors.length + " order(s) could not be handled." : ""),
};`,
        },
        `Plain JavaScript, sandboxed. It counts the orders that need follow-up and joins the lines into the digest text.`,
      ),
      n(
        "email",
        "send_email",
        3,
        100,
        "Email the digest",
        { to: "{{input.notify}}", subject: "Order digest: {{prev.followUp}} to follow up", body: "{{prev.text}}", format: "text", onError: "continue" },
        `Its "On error" setting is "Continue, with { error } as the output": without a recipient or SMTP the step fails, outputs { error }, and the run still finishes. Choose "Go to the error output" instead to handle the failure on its own branch.`,
      ),
      n("result", "output", 4, 100, "Digest", { name: "digest", value: "{{nodes.digest.text}}" }, `The digest is the workflow's result, whether or not the email went out.`),
    ],
    edges: [e("orders", "each"), e("each", "digest"), e("digest", "email"), e("email", "result")],
  };
}

/** Create the example for an agent: the per-order workflow (reused if it exists) and the digest. */
export function createOrderDigest(agentId: string) {
  const handle =
    db
      .select({ id: schema.workflows.id })
      .from(schema.workflows)
      .where(and(eq(schema.workflows.agentId, agentId), eq(schema.workflows.name, HANDLE_ORDER_NAME)))
      .get() ?? createWorkflow(agentId, HANDLE_ORDER_NAME, "Routes one order by status and returns a line for the digest. Run by the Order digest example.", handleOrderGraph());
  const wf = createWorkflow(
    agentId,
    DIGEST_NAME,
    "Loops over orders with For each, routes each one with a Switch, and emails a digest. Run it with the sample input, then open the run to see each order's sub-run.",
    digestGraph(handle.id),
  );
  return { workflowId: wf.id, handleOrderWorkflowId: handle.id };
}
