import { loadOr404 } from "@/lib/api";
import { getAgent, listSessions, listWorkflows } from "@/lib/repo";
import { AgentView } from "@/components/agents/AgentView";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function AgentPage({ params }: PageProps<"/agents/[id]">) {
  await requireUser();
  const { id } = await params;
  const agent = await loadOr404(() => getAgent(id));
  return <AgentView key={id} agent={agent} workflows={listWorkflows(id)} sessions={listSessions(id)} />;
}
