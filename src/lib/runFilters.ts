/** Filters for the runs page, shared by the server and the browser (no server imports). */

/** Run statuses and triggers, in the order the runs page shows them. */
export const RUN_STATUSES = ["running", "waiting", "queued", "failed", "succeeded", "cancelled"] as const;
export const RUN_TRIGGERS = ["manual", "api", "webhook", "cron", "poll", "email", "workflow"] as const;
export const RUN_PERIODS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000, all: 0 } as const;

export type RunStatus = (typeof RUN_STATUSES)[number];
export type RunTriggerName = (typeof RUN_TRIGGERS)[number];
export type RunPeriod = keyof typeof RUN_PERIODS;

export interface RunFilters {
  status?: RunStatus;
  trigger?: RunTriggerName;
  agentId?: string;
  workflowId?: string;
  period: RunPeriod;
  /** Matches a run id prefix, the workflow's name, or the error text. */
  q?: string;
  /** Also list runs started by another run (Run workflow, For each, agent tools). Off: those show under their parent. */
  subRuns: boolean;
}

const pick = <T extends string>(v: string | null, allowed: readonly T[]): T | undefined => (v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined);

/** Filters from a URL's query string. Anything unknown is dropped rather than refused, so old links still open. */
export function parseRunFilters(p: URLSearchParams): RunFilters {
  const text = (k: string) => p.get(k)?.trim().slice(0, 200) || undefined;
  return {
    status: pick(p.get("status"), RUN_STATUSES),
    trigger: pick(p.get("trigger"), RUN_TRIGGERS),
    agentId: text("agent"),
    workflowId: text("workflow"),
    period: pick(p.get("period"), Object.keys(RUN_PERIODS) as RunPeriod[]) ?? "all",
    q: text("q"),
    subRuns: p.get("sub") === "1",
  };
}

/** The query string for filters, leaving out defaults (the inverse of parseRunFilters). */
export function runFiltersQuery(f: RunFilters): string {
  const p = new URLSearchParams();
  if (f.status) p.set("status", f.status);
  if (f.trigger) p.set("trigger", f.trigger);
  if (f.agentId) p.set("agent", f.agentId);
  if (f.workflowId) p.set("workflow", f.workflowId);
  if (f.period !== "all") p.set("period", f.period);
  if (f.q) p.set("q", f.q);
  if (f.subRuns) p.set("sub", "1");
  return p.toString();
}
