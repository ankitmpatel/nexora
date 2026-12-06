import cron, { type ScheduledTask } from "node-cron";
import { db, schema } from "@/db/client";
import { startRun } from "@/engine/run";

const g = globalThis as unknown as { __cronTasks?: Map<string, { expr: string; task: ScheduledTask }> };
const tasks: Map<string, { expr: string; task: ScheduledTask }> = g.__cronTasks ?? (g.__cronTasks = new Map());

type Mode = "cron" | "poll" | "email";
const EXPR_KEY: Record<Mode, string> = { cron: "cron", poll: "pollEvery", email: "emailEvery" };

/** What a timed trigger does when its schedule fires. */
async function fire(id: string, mode: Mode) {
  if (mode === "cron") {
    // Re-read the input at fire time so edits apply without rescheduling.
    const wf = db.select().from(schema.workflows).all().find((w) => w.id === id);
    const input = wf?.graph.nodes.find((n) => n.type === "trigger")?.data?.config?.cronInput ?? {};
    startRun({ workflowId: id, input, trigger: "cron", sessionId: "cron" });
    return;
  }
  const { checkEmail, checkFeed } = await import("./triggers");
  const r = mode === "poll" ? await checkFeed(id) : await checkEmail(id);
  if (r.started.length) console.log(`[scheduler] ${mode} trigger of ${id} started ${r.started.length} run(s)`);
}

/** (Re)schedule cron, feed and email triggers. Call after any workflow create/update/delete. */
export function refreshSchedules() {
  const wanted = new Map<string, { expr: string; mode: Mode }>();
  for (const wf of db.select().from(schema.workflows).all()) {
    if (!wf.enabled) continue;
    const trigger = wf.graph.nodes.find((n) => n.type === "trigger");
    const cfg = trigger?.data?.config ?? {};
    const mode = cfg.mode as Mode;
    if (!(mode in EXPR_KEY)) continue;
    const raw = cfg[EXPR_KEY[mode]] ?? (mode === "poll" ? "*/15 * * * *" : mode === "email" ? "*/2 * * * *" : undefined);
    if (typeof raw !== "string") continue;
    const expr = raw.trim();
    if (!cron.validate(expr)) {
      console.warn(`[scheduler] invalid cron "${expr}" for workflow ${wf.id}`);
      continue;
    }
    // The mode is part of the key, so switching cron → feed reschedules.
    wanted.set(wf.id, { expr: `${mode}|${expr}`, mode });
  }

  for (const [id, t] of tasks) {
    if (!wanted.has(id) || wanted.get(id)!.expr !== t.expr) {
      void t.task.destroy();
      tasks.delete(id);
    }
  }
  for (const [id, { expr, mode }] of wanted) {
    if (tasks.has(id)) continue;
    const task = cron.schedule(
      expr.slice(expr.indexOf("|") + 1),
      async () => {
        try {
          await fire(id, mode);
        } catch (e) {
          console.error(`[scheduler] ${mode} trigger of ${id} failed:`, (e as Error).message);
        }
      },
      { name: `wf-${id}`, noOverlap: true },
    );
    tasks.set(id, { expr, task });
  }
  return [...tasks.keys()];
}

/**
 * Every minute: reject approvals (and close questions) whose time ran out, and wake runs whose long
 * Delay came due, so they continue. Paused runs survive restarts: this picks them up again.
 */
function startPauseSweep() {
  const g2 = globalThis as unknown as { __approvalSweep?: ScheduledTask };
  if (g2.__approvalSweep) return;
  g2.__approvalSweep = cron.schedule(
    "* * * * *",
    async () => {
      const { expireApprovals } = await import("@/engine/approvals");
      const { wakeDueRuns } = await import("@/engine/run");
      const n = await expireApprovals().catch((e) => (console.error("[scheduler] approval sweep failed:", e), 0));
      if (n) console.log(`[scheduler] ${n} approval(s) expired`);
      const woken = await wakeDueRuns().catch((e) => (console.error("[scheduler] timer sweep failed:", e), 0));
      if (woken) console.log(`[scheduler] ${woken} delayed run(s) resumed`);
    },
    { name: "pause-sweep", noOverlap: true },
  );
}

export function startScheduler() {
  startPauseSweep();
  const ids = refreshSchedules();
  console.log(`[scheduler] ${ids.length} cron workflow(s) scheduled`);
}
