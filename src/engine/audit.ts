import crypto from "node:crypto";
import { asc, desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";

/**
 * Tamper-evident audit log for one run. Events are append-only and hash-chained:
 *   hash = SHA-256(prevHash + "\n" + canonical JSON of {seq, at, type, stepId, nodeId, data})
 * The first event chains from SHA-256("run:<runId>"), and the last hash is stored on the run when it
 * finishes, so editing, reordering, deleting or truncating events all fail verifyAudit().
 */

const MAX_FIELD = 20_000;

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** JSON with object keys sorted, so the same value always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(v as Record<string, unknown>)
    .filter(([, x]) => x !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
}

/** A value as it's stored: the full SHA-256 always, the value itself only if it isn't huge. */
export function digest(v: unknown): { sha256: string; value?: unknown; truncated?: true; preview?: string } {
  const json = canonicalJson(v ?? null);
  const hash = sha256(json);
  if (json.length <= MAX_FIELD) return { sha256: hash, value: JSON.parse(json) };
  return { sha256: hash, truncated: true, preview: json.slice(0, MAX_FIELD) };
}

const genesis = (runId: string) => sha256(`run:${runId}`);

function eventHash(prevHash: string, e: { seq: number; at: number; type: string; stepId: string | null; nodeId: string | null; data: unknown }) {
  return sha256(`${prevHash}\n${canonicalJson({ seq: e.seq, at: e.at, type: e.type, stepId: e.stepId, nodeId: e.nodeId, data: e.data })}`);
}

export class AuditLog {
  private seq = 0;
  private head: string;

  constructor(private runId: string) {
    this.head = genesis(runId);
  }

  /** Continue a run's chain after it was paused (Approval step): picks up from its last event. */
  static resume(runId: string): AuditLog {
    const log = new AuditLog(runId);
    const last = db.select({ seq: schema.runAudit.seq, hash: schema.runAudit.hash }).from(schema.runAudit).where(eq(schema.runAudit.runId, runId)).orderBy(desc(schema.runAudit.seq)).limit(1).get();
    if (last) {
      log.seq = last.seq;
      log.head = last.hash;
    }
    return log;
  }

  get lastHash() {
    return this.head;
  }

  append(type: string, data: Record<string, unknown>, where: { stepId?: string; nodeId?: string } = {}) {
    // Round-trip through JSON so what's hashed is exactly what's stored and read back.
    const clean = JSON.parse(canonicalJson(data)) as Record<string, unknown>;
    const e = { seq: ++this.seq, at: Date.now(), type, stepId: where.stepId ?? null, nodeId: where.nodeId ?? null, data: clean };
    const hash = eventHash(this.head, e);
    db.insert(schema.runAudit)
      .values({ id: nanoid(), runId: this.runId, ...e, prevHash: this.head, hash })
      .run();
    this.head = hash;
  }
}

export interface AuditVerification {
  ok: boolean;
  events: number;
  /** First event (by seq) where the chain breaks, or "end" when events are missing after the last one. */
  brokenAt?: number | "end";
  reason?: string;
}

export function listAudit(runId: string) {
  return db.select().from(schema.runAudit).where(eq(schema.runAudit.runId, runId)).orderBy(asc(schema.runAudit.seq)).all();
}

export function verifyAudit(runId: string): AuditVerification {
  const events = listAudit(runId);
  const run = db.select({ auditHash: schema.runs.auditHash, status: schema.runs.status }).from(schema.runs).where(eq(schema.runs.id, runId)).get();
  let prev = genesis(runId);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.seq !== i + 1) return { ok: false, events: events.length, brokenAt: i + 1, reason: `Event ${i + 1} is missing` };
    if (e.prevHash !== prev) return { ok: false, events: events.length, brokenAt: e.seq, reason: `Event ${e.seq} doesn't follow the one before it` };
    if (eventHash(prev, e) !== e.hash) return { ok: false, events: events.length, brokenAt: e.seq, reason: `Event ${e.seq} was changed after it was written` };
    prev = e.hash;
  }
  if (run?.auditHash && run.auditHash !== prev) return { ok: false, events: events.length, brokenAt: "end", reason: "Events after the last one were removed" };
  if (!run?.auditHash && run && run.status !== "running" && run.status !== "queued") return { ok: false, events: events.length, brokenAt: "end", reason: "The run has no closing audit hash" };
  return { ok: true, events: events.length };
}
