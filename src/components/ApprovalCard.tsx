"use client";

import { useState } from "react";
import { Check, ShieldCheck, X } from "lucide-react";
import { Button, Input, api, cn } from "@/components/ui";

export interface ApprovalCardData {
  id: string;
  nodeId: string;
  message: string;
  expiresAt: number | null;
}

/** One pending Approval step: what's asked, plus Approve / Reject with an optional comment. */
export function ApprovalCard({
  approval,
  label,
  onDecided,
  compact,
}: {
  approval: ApprovalCardData;
  label?: string;
  onDecided: (r: { runId: string; resumed: boolean }) => void;
  compact?: boolean;
}) {
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState("");

  const decide = async (decision: "approve" | "reject") => {
    setBusy(decision);
    setError("");
    try {
      onDecided(await api<{ runId: string; resumed: boolean }>(`/api/approvals/${approval.id}`, { method: "POST", json: { decision, comment } }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  return (
    <div className={cn("rounded-lg border border-warning/50 bg-warning/10", compact ? "p-2" : "p-3")}>
      <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-warning">
        <ShieldCheck size={13} /> Waiting for approval{label ? ` · ${label}` : ""}
        {approval.expiresAt && (
          <span className="ml-auto font-normal text-muted" suppressHydrationWarning>
            auto-rejects {new Date(approval.expiresAt).toLocaleString()}
          </span>
        )}
      </div>
      <div className={cn("mb-2 overflow-y-auto text-sm whitespace-pre-wrap", compact ? "max-h-20" : "max-h-60")}>{approval.message || "(no message)"}</div>
      <div className="flex items-center gap-2">
        <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Comment (optional)" className="h-8 flex-1 text-xs" />
        <Button size="sm" variant="primary" disabled={!!busy} onClick={() => decide("approve")}>
          <Check size={13} /> {busy === "approve" ? "Approving…" : "Approve"}
        </Button>
        <Button size="sm" variant="danger" disabled={!!busy} onClick={() => decide("reject")}>
          <X size={13} /> {busy === "reject" ? "Rejecting…" : "Reject"}
        </Button>
      </div>
      {error && <p className="mt-1 text-[11px] text-danger">{error}</p>}
    </div>
  );
}
