import { PageHeader } from "@/components/PageHeader";
import { RunsView } from "@/components/runs/RunsView";
import { listAllRuns, parseRunFilters, runFilterOptions } from "@/lib/runs";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function RunsPage({ searchParams }: PageProps<"/runs">) {
  await requireUser();
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string") params.set(k, v);
  const filters = parseRunFilters(params);
  return (
    <>
      <PageHeader title="Runs" description="Every run of every workflow, newest first. Sub-runs show under the run that started them unless you include them." />
      <RunsView initial={listAllRuns(filters)} initialFilters={filters} options={runFilterOptions()} />
    </>
  );
}
