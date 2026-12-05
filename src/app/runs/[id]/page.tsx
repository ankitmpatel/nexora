import Link from "next/link";
import { loadOr404 } from "@/lib/api";
import { getRun, getWorkflow } from "@/lib/repo";
import { PageHeader } from "@/components/PageHeader";
import { RunDetail } from "@/components/RunDetail";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function RunPage({ params }: PageProps<"/runs/[id]">) {
  await requireUser();
  const { id } = await params;
  const { run, steps } = await loadOr404(() => getRun(id));
  const wf = getWorkflow(run.workflowId);
  const labels = Object.fromEntries(wf.graph.nodes.map((n) => [n.id, n.data.label || n.id]));
  return (
    <>
      <PageHeader back={<Link href={`/workflows/${wf.id}`} className="hover:text-fg">← {wf.name}</Link>} title={`Run ${run.id}`} description={`${run.trigger} · session ${run.sessionId ?? "—"}`} />
      <RunDetail run={run} steps={steps} labels={labels} />
    </>
  );
}
