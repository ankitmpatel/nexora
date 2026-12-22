import { loadOr404 } from "@/lib/api";
import { draftState, editorGraph, getAgent, getWorkflow } from "@/lib/repo";
import { validateGraph } from "@/engine/validate";
import { WorkflowEditor } from "@/components/editor/WorkflowEditor";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function WorkflowPage({ params }: PageProps<"/workflows/[id]">) {
  await requireUser();
  const { id } = await params;
  const wf = await loadOr404(() => getWorkflow(id));
  const agent = getAgent(wf.agentId);
  return (
    <WorkflowEditor
      key={wf.id}
      meta={{ id: wf.id, agentId: wf.agentId, name: wf.name, description: wf.description, enabled: wf.enabled, recursionLimit: wf.recursionLimit, traceEnabled: wf.traceEnabled, auditEnabled: wf.auditEnabled }}
      agentName={agent.name}
      graph={editorGraph(wf)}
      issues={validateGraph(editorGraph(wf))}
      draft={draftState(wf)}
    />
  );
}
