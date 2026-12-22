import { and, desc, eq, gte, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { RUN_PERIODS, RUN_STATUSES, type RunFilters, type RunStatus } from "./runFilters";

export * from "./runFilters";

const r = schema.runs;
const w = schema.workflows;
const a = schema.agents;

/** Every condition but status: the status tabs count over these. */
function baseConditions(f: RunFilters, now: number): SQL[] {
  const c: SQL[] = [];
  if (f.trigger) c.push(eq(r.trigger, f.trigger));
  if (f.workflowId) c.push(eq(r.workflowId, f.workflowId));
  if (f.agentId) c.push(eq(w.agentId, f.agentId));
  if (f.period !== "all") c.push(gte(r.startedAt, now - RUN_PERIODS[f.period]));
  if (!f.subRuns) c.push(isNull(r.parentRunId));
  if (f.q) {
    // LIKE wildcards in what was typed are matched literally.
    const esc = f.q.replace(/[\\%_]/g, (m) => `\\${m}`);
    c.push(or(sql`${r.id} like ${`${esc}%`} escape '\\'`, sql`${w.name} like ${`%${esc}%`} escape '\\'`, sql`${r.error} like ${`%${esc}%`} escape '\\'`)!);
  }
  return c;
}

/** Where the next page starts: the last row's start time and id (runs can start in the same millisecond). */
export const encodeCursor = (row: { startedAt: number; id: string }) => `${row.startedAt}.${row.id}`;
function decodeCursor(cursor: string | undefined): { t: number; id: string } | null {
  const m = cursor && /^(\d+)\.([\w-]+)$/.exec(cursor);
  return m ? { t: Number(m[1]), id: m[2] } : null;
}

export type RunListRow = Awaited<ReturnType<typeof listAllRuns>>["runs"][number];

/** Runs across every workflow, newest first, a page at a time, with counts per status for the status tabs. */
export function listAllRuns(f: RunFilters, opts: { cursor?: string; limit?: number; now?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const base = baseConditions(f, opts.now ?? Date.now());
  const where = [...base];
  if (f.status) where.push(eq(r.status, f.status));
  const cur = decodeCursor(opts.cursor);
  if (cur) where.push(or(lt(r.startedAt, cur.t), and(eq(r.startedAt, cur.t), lt(r.id, cur.id)))!);

  const rows = db
    .select({
      id: r.id,
      status: r.status,
      trigger: r.trigger,
      error: r.error,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      llmCalls: r.llmCalls,
      costUsd: r.costUsd,
      costIncomplete: r.costIncomplete,
      workflowVersion: r.workflowVersion,
      isDraft: r.isDraft,
      parentRunId: r.parentRunId,
      workflowId: r.workflowId,
      workflowName: w.name,
      agentId: a.id,
      agentName: a.name,
    })
    .from(r)
    .innerJoin(w, eq(w.id, r.workflowId))
    .innerJoin(a, eq(a.id, w.agentId))
    .where(and(...where))
    .orderBy(desc(r.startedAt), desc(r.id))
    .limit(limit + 1)
    .all();

  const counts = Object.fromEntries(RUN_STATUSES.map((s) => [s, 0])) as Record<RunStatus, number>;
  for (const row of db
    .select({ status: r.status, n: sql<number>`count(*)` })
    .from(r)
    .innerJoin(w, eq(w.id, r.workflowId))
    .where(base.length ? and(...base) : undefined)
    .groupBy(r.status)
    .all()) {
    counts[row.status] = row.n;
  }

  const page = rows.slice(0, limit);
  return { runs: page, nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null, counts };
}

/** Agents and their workflows, for the filter menus. */
export function runFilterOptions() {
  const agents = db.select({ id: a.id, name: a.name }).from(a).orderBy(a.name).all();
  const workflows = db.select({ id: w.id, name: w.name, agentId: w.agentId }).from(w).orderBy(w.name).all();
  return { agents, workflows };
}
