import Link from "next/link";
import { loadOr404 } from "@/lib/api";
import { getRunTrace, getWorkflow } from "@/lib/repo";
import { retryInfo } from "@/engine/run";
import { PageHeader } from "@/components/PageHeader";
import { RunDetail } from "@/components/RunDetail";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function RunPage({ params }: PageProps<"/runs/[id]">) {
  await requireUser();
  const { id } = await params;
  const trace = await loadOr404(() => getRunTrace(id));
  const { run } = trace;
  const wf = getWorkflow(run.workflowId);
  // The graph the run used, when it was kept (draft, audited and paused runs); steps since removed keep their names.
  const labels = Object.fromEntries([...wf.graph.nodes, ...(run.graphSnapshot?.nodes ?? [])].map((n) => [n.id, n.data.label || n.id]));
  return (
    <>
      <PageHeader back={<Link href={`/workflows/${wf.id}`} className="hover:text-fg">← {wf.name}</Link>} title={`Run ${run.id}`} description={`${run.trigger} · ${run.isDraft ? "draft" : run.workflowVersion ? `v${run.workflowVersion}` : "version unknown"} · session ${run.sessionId ?? "—"}`} />
      <RunDetail initial={{ ...trace, retry: await retryInfo(run) }} labels={labels} />
    </>
  );
}
