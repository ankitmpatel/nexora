import { and, eq, gt, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { appBaseUrl } from "@/lib/auth/config";
import { hashToken, newToken } from "@/lib/auth/password";
import { ApprovalError, decideApproval } from "@/engine/approvals";

/** A link without its own deadline (the approval has no timeout) works this long. */
export const LINK_HOURS = 7 * 24;

/**
 * One-time links that let each emailed approver decide (or answer) without signing in.
 * Only a SHA-256 of each token is stored. A link works once, while its approval is pending.
 */
export function createApprovalLinks(approvalId: string, emails: string[], approvalExpiresAt: number | null): { email: string; link: string }[] {
  const expiresAt = approvalExpiresAt ?? Date.now() + LINK_HOURS * 3_600_000;
  return emails.map((email) => {
    const { token, hash } = newToken();
    db.insert(schema.approvalLinks).values({ id: nanoid(), approvalId, tokenHash: hash, email, expiresAt }).run();
    return { email, link: `${appBaseUrl()}/approve/${encodeURIComponent(token)}` };
  });
}

function findLink(token: string) {
  if (!token || token.length > 200) return undefined;
  return db.select().from(schema.approvalLinks).where(eq(schema.approvalLinks.tokenHash, hashToken(token))).get();
}

export interface LinkView {
  kind: "approval" | "question";
  workflowName: string;
  message: string;
  email: string;
  /** pending: the form can be shown. Otherwise why it can't. */
  state: "pending" | "used" | "expired" | "decided";
  /** For a decided approval: what happened. */
  status?: string;
}

/** What the approve page shows for a token, or null if the token isn't a link at all. GET never decides. */
export function inspectApprovalLink(token: string): LinkView | null {
  const link = findLink(token);
  if (!link) return null;
  const a = db.select().from(schema.approvals).where(eq(schema.approvals.id, link.approvalId)).get();
  if (!a) return null;
  const wf = db.select({ name: schema.workflows.name }).from(schema.workflows).where(eq(schema.workflows.id, a.workflowId)).get();
  const view: LinkView = { kind: a.kind, workflowName: wf?.name ?? "(deleted workflow)", message: a.message, email: link.email, state: "pending" };
  if (a.status !== "pending") return { ...view, state: "decided", status: a.status };
  if (link.usedAt) return { ...view, state: "used" };
  if (link.expiresAt <= Date.now()) return { ...view, state: "expired" };
  return view;
}

/** Decide (or answer) through a link. The link is spent first, so it can't be used twice. */
export async function decideByLink(token: string, d: { approved?: boolean; answer?: string; comment?: string }) {
  const link = findLink(token);
  if (!link) throw new ApprovalError("This link is not valid.", 404);
  const claimed = db
    .update(schema.approvalLinks)
    .set({ usedAt: Date.now() })
    .where(and(eq(schema.approvalLinks.id, link.id), isNull(schema.approvalLinks.usedAt), gt(schema.approvalLinks.expiresAt, Date.now())))
    .run();
  if (claimed.changes !== 1) throw new ApprovalError(link.usedAt ? "This link was already used." : "This link has expired.", 410);
  try {
    return await decideApproval(link.approvalId, { ...d, by: `${link.email} (email link)` });
  } catch (e) {
    // Nothing was decided (e.g. an empty answer): give the link back.
    if (e instanceof ApprovalError && e.status === 400) db.update(schema.approvalLinks).set({ usedAt: null }).where(eq(schema.approvalLinks.id, link.id)).run();
    throw e;
  }
}
