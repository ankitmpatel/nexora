import Link from "next/link";
import { Bot, Workflow } from "lucide-react";
import { listAgents } from "@/lib/repo";
import { PageHeader } from "@/components/PageHeader";
import { NewAgentButton } from "@/components/agents/NewAgentButton";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  await requireUser();
  const agents = listAgents();
  return (
    <>
      <PageHeader title="Agents" description="Each agent has a default model, instructions, memory sessions, and one or more workflows." actions={<NewAgentButton />} />
      <div className="mx-auto max-w-6xl px-6 py-6">
        {agents.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-12 text-center text-muted">No agents yet. Create one to get started.</div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {agents.map((a) => (
              <Link key={a.id} href={`/agents/${a.id}`} className="group rounded-lg border border-border bg-surface p-4 transition-colors hover:border-accent/60">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
                    <Bot size={18} />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate font-medium group-hover:text-accent-ink">{a.name}</div>
                    <div className="line-clamp-2 text-sm text-muted">{a.description || "No description"}</div>
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between text-xs text-muted">
                  <span className="inline-flex items-center gap-1">
                    <Workflow size={12} /> {a.workflowCount} workflow{a.workflowCount === 1 ? "" : "s"}
                  </span>
                  <span className="font-mono">{a.defaultModel}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
