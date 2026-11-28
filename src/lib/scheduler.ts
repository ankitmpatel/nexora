import cron, { type ScheduledTask } from "node-cron";
import { db, schema } from "@/db/client";
import { startRun } from "@/engine/run";

const g = globalThis as unknown as { __cronTasks?: Map<string, { expr: string; task: ScheduledTask }> };
const tasks: Map<string, { expr: string; task: ScheduledTask }> = g.__cronTasks ?? (g.__cronTasks = new Map());

/** (Re)schedule cron-triggered workflows. Call after any workflow create/update/delete. */
export function refreshSchedules() {
  const wanted = new Map<string, { expr: string; input: unknown }>();
  for (const wf of db.select().from(schema.workflows).all()) {
    if (!wf.enabled) continue;
    const trigger = wf.graph.nodes.find((n) => n.type === "trigger");
    const cfg = trigger?.data?.config ?? {};
    if (cfg.mode !== "cron" || typeof cfg.cron !== "string") continue;
    const expr = cfg.cron.trim();
    if (!cron.validate(expr)) {
      console.warn(`[scheduler] invalid cron "${expr}" for workflow ${wf.id}`);
      continue;
    }
    wanted.set(wf.id, { expr, input: cfg.cronInput ?? {} });
  }

  for (const [id, t] of tasks) {
    if (!wanted.has(id) || wanted.get(id)!.expr !== t.expr) {
      void t.task.destroy();
      tasks.delete(id);
    }
  }
  for (const [id, { expr }] of wanted) {
    if (tasks.has(id)) continue;
    const task = cron.schedule(
      expr,
      () => {
        // Re-read the input at fire time so edits apply without rescheduling.
        const wf = db.select().from(schema.workflows).all().find((w) => w.id === id);
        const input = wf?.graph.nodes.find((n) => n.type === "trigger")?.data?.config?.cronInput ?? {};
        try {
          startRun({ workflowId: id, input, trigger: "cron", sessionId: "cron" });
        } catch (e) {
          console.error(`[scheduler] failed to start ${id}:`, e);
        }
      },
      { name: `wf-${id}`, noOverlap: true },
    );
    tasks.set(id, { expr, task });
  }
  return [...tasks.keys()];
}

export function startScheduler() {
  const ids = refreshSchedules();
  console.log(`[scheduler] ${ids.length} cron workflow(s) scheduled`);
}
