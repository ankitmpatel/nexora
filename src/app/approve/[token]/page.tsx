import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { ApproveLinkForm } from "@/components/approvals/ApproveLinkForm";
import { inspectApprovalLink } from "@/lib/approvalLinks";

export const dynamic = "force-dynamic";
// The token is in the URL: don't leak it to other sites through the Referer header.
export const metadata: Metadata = { title: "Approval", referrer: "no-referrer", robots: { index: false, follow: false } };

const DONE: Record<string, string> = {
  approved: "It was approved.",
  rejected: "It was rejected.",
  answered: "It was answered.",
  expired: "Its time ran out.",
  cancelled: "The run was cancelled.",
};

/** Opening the page never decides anything (mail scanners open links): the form below does, by POST. */
export default async function ApprovePage({ params }: PageProps<"/approve/[token]">) {
  const { token } = await params;
  const view = inspectApprovalLink(token);
  if (!view)
    return (
      <AuthShell title="This link doesn't work">
        <p className="text-sm text-muted">The link is invalid. Check that you opened the whole link from the email.</p>
      </AuthShell>
    );
  const question = view.kind === "question";
  if (view.state !== "pending")
    return (
      <AuthShell title={question ? "Question closed" : "Approval closed"} description={view.workflowName}>
        <p className="text-sm text-muted">
          {view.state === "decided" && `This ${view.kind} is no longer open. ${DONE[view.status ?? ""] ?? ""}`}
          {view.state === "used" && "This link was already used."}
          {view.state === "expired" && "This link has expired."}
        </p>
      </AuthShell>
    );
  return (
    <AuthShell title={question ? "A question for you" : "Approval needed"} description={view.workflowName}>
      <ApproveLinkForm token={token} kind={view.kind} message={view.message} email={view.email} />
    </AuthShell>
  );
}
