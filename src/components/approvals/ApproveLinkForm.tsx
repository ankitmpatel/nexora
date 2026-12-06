"use client";

import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { DecisionControls } from "@/components/ApprovalCard";

/** The decision form behind an emailed one-time link (no sign-in). */
export function ApproveLinkForm({ token, kind, message, email }: { token: string; kind: "approval" | "question"; message: string; email: string }) {
  const [done, setDone] = useState(false);
  if (done)
    return (
      <p className="flex items-center gap-2 text-sm">
        <CheckCircle2 size={16} className="text-success" /> Thanks, it&apos;s recorded. You can close this page.
      </p>
    );
  return (
    <div className="space-y-3">
      <div className="max-h-72 overflow-y-auto rounded-md border border-border bg-bg p-3 text-sm whitespace-pre-wrap">{message || "(no message)"}</div>
      <DecisionControls
        kind={kind}
        submit={async (body) => {
          // A plain fetch: this page has no session, so a 401 must not bounce to the sign-in page.
          const res = await fetch(`/api/approve/${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          const data = (await res.json().catch(() => ({}))) as { error?: string; resumed?: boolean };
          if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
          return { resumed: !!data.resumed };
        }}
        onDone={() => setDone(true)}
      />
      <p className="text-[11px] text-muted">Recorded as {email}. The link works once.</p>
    </div>
  );
}
