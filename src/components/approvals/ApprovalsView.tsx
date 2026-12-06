"use client";

import Link from "next/link";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { ApprovalRow } from "@/engine/approvals";
import { ApprovalCard } from "@/components/ApprovalCard";
import { Badge, Card, EmptyState, api, cn, timeAgo } from "@/components/ui";

export function ApprovalsView({ initial }: { initial: ApprovalRow[] }) {
  const [rows, setRows] = useState(initial);
  const reload = () => api<{ approvals: ApprovalRow[] }>("/api/approvals").then((r) => setRows(r.approvals), () => {});
  const pending = rows.filter((r) => r.status === "pending");
  const decided = rows.filter((r) => r.status !== "pending").slice(0, 50);

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-6">
      {pending.length === 0 ? (
        <EmptyState icon={<ShieldCheck size={22} />} title="Nothing waiting">
          Add an Approval step to a workflow to pause it until someone here approves or rejects. Agents with the Ask a person tool post their questions here too.
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {pending.map((a) => (
            <div key={a.id}>
              <div className="mb-1 flex items-center gap-2 text-xs text-muted">
                <Link href={`/workflows/${a.workflowId}`} className="font-medium text-fg hover:text-accent-ink">
                  {a.workflowName}
                </Link>
                ·
                <Link href={`/runs/${a.runId}`} className="font-mono hover:text-fg">
                  run {a.runId.slice(0, 8)}
                </Link>
                <span className="ml-auto" suppressHydrationWarning>
                  waiting since {timeAgo(a.createdAt)}
                </span>
              </div>
              <ApprovalCard approval={a} label={a.nodeId} onDecided={reload} />
            </div>
          ))}
        </div>
      )}

      {decided.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold">Recently decided</h2>
          <Card>
            {decided.map((a, i) => (
              <div key={a.id} className={cn("flex items-center gap-3 px-4 py-2 text-sm", i && "border-t border-border")}>
                <Badge tone={a.status === "approved" || a.status === "answered" ? "success" : a.status === "rejected" || a.status === "expired" ? "danger" : "neutral"}>{a.status}</Badge>
                <Link href={`/runs/${a.runId}`} className="min-w-0 flex-1 truncate hover:text-accent-ink" title={a.message}>
                  {a.workflowName}: {a.message.split("\n")[0]}
                  {a.answer && <span className="text-muted"> → {a.answer.split("\n")[0]}</span>}
                </Link>
                <span className="shrink-0 text-xs text-muted" suppressHydrationWarning>
                  {a.decidedBy ? `${a.decidedBy} · ` : ""}
                  {a.decidedAt ? timeAgo(a.decidedAt) : ""}
                </span>
              </div>
            ))}
          </Card>
        </div>
      )}
    </div>
  );
}
