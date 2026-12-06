"use client";

import { useState } from "react";
import { Check, MessageCircleQuestion, Send, ShieldCheck, X } from "lucide-react";
import { Button, Input, Textarea, api, cn } from "@/components/ui";
import { LocalTime } from "@/components/Time";

export interface ApprovalCardData {
  id: string;
  /** approval: approve / reject. question: an agent asked something (ask_human) and waits for a typed answer. */
  kind?: "approval" | "question";
  nodeId: string;
  message: string;
  expiresAt: number | null;
}

/** Where a decision goes: the signed-in API, or an emailed one-time link. */
type Submit = (body: { decision?: "approve" | "reject"; answer?: string; comment?: string }) => Promise<{ resumed: boolean; runId?: string }>;

/** The controls of a pending approval (Approve / Reject + comment) or question (answer box). */
export function DecisionControls({ kind = "approval", submit, onDone, compact }: { kind?: "approval" | "question"; submit: Submit; onDone: (r: { resumed: boolean; runId?: string }) => void; compact?: boolean }) {
  const [comment, setComment] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | "answer" | null>(null);
  const [error, setError] = useState("");

  const send = async (what: "approve" | "reject" | "answer") => {
    setBusy(what);
    setError("");
    try {
      onDone(await submit(what === "answer" ? { answer } : { decision: what, comment }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  if (kind === "question")
    return (
      <div>
        <Textarea
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && answer.trim()) void send("answer");
          }}
          placeholder="Your answer"
          rows={compact ? 2 : 3}
          className="text-sm"
        />
        <div className="mt-2 flex items-center justify-end gap-2">
          {error && <p className="mr-auto text-[11px] text-danger">{error}</p>}
          <Button size="sm" variant="primary" disabled={!!busy || !answer.trim()} onClick={() => send("answer")}>
            <Send size={13} /> {busy ? "Sending…" : "Send answer"}
          </Button>
        </div>
      </div>
    );
  return (
    <div>
      <div className="flex items-center gap-2">
        <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Comment (optional)" className="h-8 flex-1 text-xs" />
        <Button size="sm" variant="primary" disabled={!!busy} onClick={() => send("approve")}>
          <Check size={13} /> {busy === "approve" ? "Approving…" : "Approve"}
        </Button>
        <Button size="sm" variant="danger" disabled={!!busy} onClick={() => send("reject")}>
          <X size={13} /> {busy === "reject" ? "Rejecting…" : "Reject"}
        </Button>
      </div>
      {error && <p className="mt-1 text-[11px] text-danger">{error}</p>}
    </div>
  );
}

/** One pending Approval step or agent question, with its controls. */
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
  const question = approval.kind === "question";
  return (
    <div className={cn("rounded-lg border border-warning/50 bg-warning/10", compact ? "p-2" : "p-3")}>
      <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-warning">
        {question ? <MessageCircleQuestion size={13} /> : <ShieldCheck size={13} />} {question ? "The agent asks" : "Waiting for approval"}
        {label ? ` · ${label}` : ""}
        {approval.expiresAt && (
          <span className="ml-auto font-normal text-muted">
            {question ? "closes" : "auto-rejects"} <LocalTime ts={approval.expiresAt} />
          </span>
        )}
      </div>
      <div className={cn("mb-2 overflow-y-auto text-sm whitespace-pre-wrap", compact ? "max-h-20" : "max-h-60")}>{approval.message || "(no message)"}</div>
      <DecisionControls
        kind={approval.kind}
        compact={compact}
        submit={(body) => api<{ runId: string; resumed: boolean }>(`/api/approvals/${approval.id}`, { method: "POST", json: body })}
        onDone={(r) => onDecided(r as { runId: string; resumed: boolean })}
      />
    </div>
  );
}
