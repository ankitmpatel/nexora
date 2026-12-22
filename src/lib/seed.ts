import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { defaultConfig } from "@/engine/nodes/meta";
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "@/engine/types";
import { insertWorkflow } from "@/lib/repo";

const n = (id: string, type: string, x: number, y: number, config: Record<string, unknown> = {}, label?: string): WorkflowNode => ({
  id,
  type,
  position: { x, y },
  data: { label, config: { ...defaultConfig(type), ...config } },
});
const e = (source: string, target: string, sourceHandle?: string): WorkflowEdge => ({
  id: `e_${source}_${sourceHandle ?? "out"}_${target}`,
  source,
  target,
  sourceHandle: sourceHandle ?? null,
});

const EXAMPLES: { name: string; description: string; graph: WorkflowGraph }[] = [
  {
    name: "Support triage",
    description: "Classifies an incoming message and drafts either an escalation note or a friendly reply.",
    graph: {
      nodes: [
        n("trigger_s1", "trigger", 0, 120, { sampleInput: { text: "My invoice was charged twice and I need a refund today!" } }),
        n("cond_s1", "condition", 300, 120, { mode: "llm", question: "Is this customer message urgent or about money/billing?\n\n{{input.text}}" }, "Urgent?"),
        n("llm_s1", "llm", 620, 0, { systemPrompt: "You are a support lead.", prompt: "Write a short internal escalation note for this message:\n\n{{input.text}}" }, "Escalation note"),
        n("llm_s2", "llm", 620, 240, { systemPrompt: "You are a friendly support agent.", prompt: "Write a short, warm reply to:\n\n{{input.text}}" }, "Friendly reply"),
        n("out_s1", "output", 940, 120, { name: "result", value: "{{prev.text}}" }),
      ],
      edges: [e("trigger_s1", "cond_s1"), e("cond_s1", "llm_s1", "true"), e("cond_s1", "llm_s2", "false"), e("llm_s1", "out_s1"), e("llm_s2", "out_s1")],
    },
  },
  {
    name: "Research assistant",
    description: "Tool-using agent with calculator, HTTP and clock tools.",
    graph: {
      nodes: [
        n("trigger_r1", "trigger", 0, 100, { sampleInput: { text: "What is the compound value of $1000 at 5% for 10 years? Also, what time is it?" } }),
        n("agent_r1", "agent", 320, 100, { prompt: "{{input.text}}", tools: ["calculator", "http_request", "current_time"] }),
        n("out_r1", "output", 660, 100, { name: "result", value: "{{prev.text}}" }),
      ],
      edges: [e("trigger_r1", "agent_r1"), e("agent_r1", "out_r1")],
    },
  },
  {
    name: "Chat with memory",
    description: "Conversational LLM that remembers each session (pass a session id when running).",
    graph: {
      nodes: [
        n("trigger_c1", "trigger", 0, 100, { sampleInput: { text: "Hi! My name is Ada." } }),
        n("llm_c1", "llm", 320, 100, { prompt: "{{input.text}}", useMemory: true, memoryKey: "chat" }),
        n("out_c1", "output", 640, 100, { name: "result", value: "{{prev.text}}" }),
      ],
      edges: [e("trigger_c1", "llm_c1"), e("llm_c1", "out_c1")],
    },
  },
  {
    name: "Draft → critique loop",
    description: "Writes a draft, critiques it, and revises until it passes (max 2 revisions). Shows cycles.",
    graph: {
      nodes: [
        n("trigger_l1", "trigger", 0, 160, { sampleInput: { text: "a tagline for a local-first AI workflow builder" } }),
        n("llm_l1", "llm", 280, 160, { prompt: "Write {{input.text}}. Reply with only the text." }, "Draft"),
        n("llm_l2", "llm", 560, 160, {
          jsonOutput: true,
          prompt: 'Critique this text for "{{input.text}}":\n\n{{prev.text}}\n\nReturn JSON: {"good": boolean, "feedback": string, "text": the text you reviewed}',
        }, "Critique"),
        n("cond_l1", "condition", 840, 160, { mode: "expression", expression: "prev.json.good || (vars.rounds ?? 0) >= 2" }, "Good enough?"),
        n("var_l1", "set_variable", 840, 360, { name: "rounds", useExpression: true, expression: "(vars.rounds ?? 0) + 1" }, "Count round"),
        n("llm_l3", "llm", 560, 360, { prompt: "Revise the text using this feedback.\n\nText: {{nodes.llm_l2.json.text}}\nFeedback: {{nodes.llm_l2.json.feedback}}\n\nReply with only the revised text." }, "Revise"),
        n("out_l1", "output", 1120, 160, { name: "result", value: "{{nodes.llm_l2.json.text}}" }),
      ],
      edges: [
        e("trigger_l1", "llm_l1"),
        e("llm_l1", "llm_l2"),
        e("llm_l2", "cond_l1"),
        e("cond_l1", "out_l1", "true"),
        e("cond_l1", "var_l1", "false"),
        e("var_l1", "llm_l3"),
        e("llm_l3", "llm_l2"),
      ],
    },
  },
];

export function seedIfEmpty() {
  if (db.select({ id: schema.agents.id }).from(schema.agents).limit(1).all().length) return;
  const agentId = nanoid();
  db.insert(schema.agents)
    .values({
      id: agentId,
      name: "Starter Agent",
      description: "Example workflows: branching, tools, memory, and loops.",
      defaultProvider: "anthropic",
      defaultModel: "claude-opus-5-5",
      systemPrompt: "",
    })
    .run();
  for (const ex of EXAMPLES) {
    insertWorkflow({ agentId, name: ex.name, description: ex.description, graph: ex.graph });
  }
  console.log("[seed] created Starter Agent with example workflows");
}
