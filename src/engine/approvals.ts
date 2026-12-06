import { and, desc, eq, isNotNull, lte } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resumeRun, type RunOutcome } from "./run";

export class ApprovalError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export interface ApprovalRow {
  id: string;
  runId: string;
  workflowId: string;
  workflowName: string;
  nodeId: string;
  kind: "approval" | "question";
  message: string;
  status: string;
  answer: string | null;
  decidedBy: string | null;
  comment: string | null;
  createdAt: number;
  decidedAt: number | null;
  expiresAt: number | null;
}

/** Approvals, newest first, with their workflow's name. */
export function listApprovals(filter: { status?: string; runId?: string } = {}): ApprovalRow[] {
  const a = schema.approvals;
  const where = and(filter.status ? eq(a.status, filter.status as "pending") : undefined, filter.runId ? eq(a.runId, filter.runId) : undefined);
  return db
    .select({
      id: a.id,
      runId: a.runId,
      workflowId: a.workflowId,
      workflowName: schema.workflows.name,
      nodeId: a.nodeId,
      kind: a.kind,
      message: a.message,
      status: a.status,
      answer: a.answer,
      decidedBy: a.decidedBy,
      comment: a.comment,
      createdAt: a.createdAt,
      decidedAt: a.decidedAt,
      expiresAt: a.expiresAt,
    })
    .from(a)
    .leftJoin(schema.workflows, eq(schema.workflows.id, a.workflowId))
    .where(where)
    .orderBy(desc(a.createdAt))
    .limit(200)
    .all()
    .map((r) => ({ ...r, workflowName: r.workflowName ?? "(deleted workflow)" }));
}

export function pendingCount(): number {
  return db.select({ id: schema.approvals.id }).from(schema.approvals).where(eq(schema.approvals.status, "pending")).all().length;
}

/**
 * Approve or reject an approval, or answer a question. When nothing else holds its run, the run
 * resumes; `done` resolves when the run next finishes or pauses.
 */
export async function decideApproval(
  id: string,
  d: { approved?: boolean; answer?: string; by: string; comment?: string },
): Promise<{ runId: string; resumed: boolean; done?: Promise<RunOutcome> }> {
  const row = db.select().from(schema.approvals).where(eq(schema.approvals.id, id)).get();
  if (!row) throw new ApprovalError("Approval not found", 404);
  const comment = d.comment?.trim().slice(0, 2000) || null;
  let set: Partial<typeof schema.approvals.$inferInsert>;
  if (row.kind === "question") {
    const answer = d.answer?.trim().slice(0, 10_000) ?? "";
    if (!answer) throw new ApprovalError("Type an answer.", 400);
    set = { status: "answered", answer };
  } else {
    if (typeof d.approved !== "boolean") throw new ApprovalError("Approve or reject.", 400);
    set = { status: d.approved ? "approved" : "rejected" };
  }
  const changed = db
    .update(schema.approvals)
    .set({ ...set, decidedBy: d.by, comment, decidedAt: Date.now() })
    .where(and(eq(schema.approvals.id, id), eq(schema.approvals.status, "pending")))
    .run();
  if (changed.changes !== 1) throw new ApprovalError(`This ${row.kind} was already ${row.status}.`, 409);
  const resumed = await resumeRun(row.runId);
  return { runId: row.runId, resumed: !!resumed, done: resumed?.done };
}

/** Reject approvals (and close questions) whose time ran out, and resume their runs. Called every minute by the scheduler. */
export async function expireApprovals(now = Date.now()): Promise<number> {
  const a = schema.approvals;
  const due = db.select({ id: a.id, runId: a.runId }).from(a).where(and(eq(a.status, "pending"), isNotNull(a.expiresAt), lte(a.expiresAt, now))).all();
  for (const r of due) {
    db.update(a).set({ status: "expired", decidedBy: "timeout", decidedAt: now }).where(and(eq(a.id, r.id), eq(a.status, "pending"))).run();
  }
  for (const runId of new Set(due.map((r) => r.runId))) {
    try {
      await resumeRun(runId);
    } catch (e) {
      console.error(`[approvals] could not resume run ${runId}:`, (e as Error).message);
    }
  }
  return due.length;
}
