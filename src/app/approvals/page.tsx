import { PageHeader } from "@/components/PageHeader";
import { ApprovalsView } from "@/components/approvals/ApprovalsView";
import { listApprovals } from "@/engine/approvals";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function ApprovalsPage() {
  await requireUser();
  return (
    <>
      <PageHeader title="Approvals" description="Runs paused at an Approval step. Approving or rejecting one lets its run continue." />
      <ApprovalsView initial={listApprovals()} />
    </>
  );
}
