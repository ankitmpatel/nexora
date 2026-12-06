import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { interrupt } from "@langchain/langgraph";
import { getChatModel } from "@/lib/llm/providers";
import type { NodeExecContext, NodeExecutor } from "../context";
import { ChildWaitingError, pauseHere, resumedWith, type SubrunResume, type WaitRequest } from "../waits";
import type { ApprovalDecision } from "../types";
import { stringify } from "../template";
import { parseCases } from "./meta";
import { messageText, modelSpec } from "./ai";

/** Delays up to this wait in place; longer ones pause the run. */
const MAX_INLINE_DELAY_MS = 10 * 60_000;
const MAX_DELAY_MS = 30 * 24 * 3_600_000;
const CANT_PAUSE = "This run can't pause: an agent started it through a tool, and the agent can't wait. Use a Run workflow step to call this workflow instead.";
const MAX_ITEMS = 500;

// ---- Switch ----

const norm = (s: string) => s.toLowerCase().replace(/^[\s"'`*.:-]+|[\s"'`*.:-]+$/g, "");

/** Map an LLM's answer onto one of the cases: exact match first, then the longest case it mentions. */
export function pickCase(answer: string, cases: string[]): string | undefined {
  const a = norm(answer);
  const exact = cases.find((c) => norm(c) === a);
  if (exact) return exact;
  return [...cases].sort((x, y) => y.length - x.length).find((c) => a.includes(norm(c)));
}

export function matchCase(value: string, cases: string[], match: string, caseSensitive: boolean): string | undefined {
  const v = caseSensitive ? value : value.toLowerCase();
  for (const c of cases) {
    const k = caseSensitive ? c : c.toLowerCase();
    if (match === "contains" && v.includes(k)) return c;
    if (match === "equals" && v.trim() === k.trim()) return c;
    if (match === "regex") {
      let re: RegExp;
      try {
        re = new RegExp(c, caseSensitive ? "" : "i");
      } catch (e) {
        throw new Error(`Case "${c}" is not a valid regex: ${(e as Error).message}`);
      }
      if (re.test(value)) return c;
    }
  }
  return undefined;
}

export const switchNode: NodeExecutor = async (ctx, c) => {
  const cases = parseCases(c.cases);
  if (!cases.length) throw new Error("Add at least one case.");
  if (c.mode === "llm") {
    const model = getChatModel({ ...modelSpec(ctx, c), maxTokens: 256 });
    const res = await model.invoke(
      [
        new SystemMessage(`Answer with exactly one of these options and nothing else:\n${cases.map((x) => `- ${x}`).join("\n")}\nIf none of them fits, answer: default`),
        new HumanMessage(stringify(c.question)),
      ],
      ctx.lc,
    );
    const answer = messageText(res).trim();
    const hit = pickCase(answer, cases);
    return { output: { match: hit ?? "default", answer }, route: hit ?? "default" };
  }
  const value = stringify(c.value);
  const hit = matchCase(value, cases, String(c.match ?? "equals"), Boolean(c.caseSensitive));
  return { output: { match: hit ?? "default", value }, route: hit ?? "default" };
};

// ---- Run workflow / For each ----

/** A workflow input from a template value: objects pass through, JSON object strings are parsed, other text becomes { text }. */
export function toWorkflowInput(v: unknown): unknown {
  if (v === undefined || v === null || v === "") return {};
  if (typeof v !== "string") return v;
  try {
    const parsed = JSON.parse(v);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    /* plain text */
  }
  return { text: v };
}

function targetWorkflow(ctx: NodeExecContext, c: Record<string, unknown>): string {
  const id = String(c.workflowId ?? "").trim();
  if (!id) throw new Error("Choose a workflow to run.");
  if (id === ctx.run.workflowId) throw new Error("A workflow can't run itself.");
  return id;
}

export const runWorkflowNode: NodeExecutor = async (ctx, c) => {
  if (ctx.resumed) {
    // The sub-run paused earlier and has now finished.
    const { children } = resumedWith<SubrunResume>(ctx.stepId, ctx.node.id);
    const [childId, outcome] = Object.entries(children)[0] ?? [];
    if (!childId) throw new Error("The sub-workflow run is missing.");
    ctx.run.childFinished(ctx.stepId, childId, outcome);
    if (outcome.status !== "succeeded") throw new Error(`Sub-workflow ${outcome.status}: ${outcome.error ?? ""}`);
    return { output: outcome.output ?? null };
  }
  const id = targetWorkflow(ctx, c);
  try {
    return { output: await ctx.run.callWorkflow(id, toWorkflowInput(c.input), { stepId: ctx.stepId, canPause: ctx.run.canPause }) };
  } catch (e) {
    // The sub-run paused (an Approval, a long Delay…): pause here too until it finishes.
    if (e instanceof ChildWaitingError) pauseHere({ kind: "subrun", stepId: ctx.stepId, nodeId: ctx.node.id, children: [e.childRunId] });
    throw e;
  }
};

function toItems(v: unknown): unknown[] {
  let items = v;
  if (typeof items === "string") {
    const s = items.trim();
    if (!s) return [];
    try {
      items = JSON.parse(s);
    } catch {
      throw new Error("Items must be an array or a JSON array string.");
    }
  }
  if (!Array.isArray(items)) {
    throw new Error(`Items must be an array, got ${items === null ? "null" : typeof items}. Point it at a list, e.g. {{prev.items}} or {{nodes.some_id.json.rows}}.`);
  }
  if (items.length > MAX_ITEMS) throw new Error(`Too many items (${items.length}); the limit is ${MAX_ITEMS}.`);
  return items;
}

/** What For each keeps while some of its items' runs are paused. */
interface ForEachPartial {
  results: unknown[];
  errors: { index: number; error: string }[];
  /** item index → the paused run */
  waiting: Record<string, string>;
}

function forEachOutput(p: ForEachPartial) {
  p.errors.sort((a, b) => a.index - b.index);
  return { output: { results: p.results, errors: p.errors, count: p.results.length } };
}

export const forEachNode: NodeExecutor = async (ctx, c) => {
  const keepGoing = Boolean(c.continueOnItemError);
  if (ctx.resumed) {
    // Some items' runs paused; they have all finished now. The rest was saved when this step paused.
    const { children, partial } = resumedWith<SubrunResume>(ctx.stepId, ctx.node.id);
    const p = partial as ForEachPartial;
    let failure: string | undefined;
    for (const [index, childId] of Object.entries(p.waiting).sort((a, b) => Number(a[0]) - Number(b[0]))) {
      const outcome = children[childId];
      if (!outcome) throw new Error(`The run for item ${index} is missing.`);
      ctx.run.childFinished(ctx.stepId, childId, outcome);
      if (outcome.status === "succeeded") p.results[Number(index)] = outcome.output ?? null;
      else if (keepGoing) p.errors.push({ index: Number(index), error: `Sub-workflow ${outcome.status}: ${outcome.error ?? ""}` });
      else failure ??= `Item ${index}: Sub-workflow ${outcome.status}: ${outcome.error ?? ""}`;
    }
    if (failure) throw new Error(failure);
    return forEachOutput(p);
  }

  const id = targetWorkflow(ctx, c);
  const items = toItems(c.items);
  const total = items.length;
  const limit = Math.min(10, Math.max(1, Math.floor(Number(c.concurrency) || 3)));
  const p: ForEachPartial = { results: new Array(total).fill(null), errors: [], waiting: {} };
  let next = 0;
  let failure: Error | undefined;

  // Each worker takes the next item until the list runs out or an item fails (unless failures are allowed).
  const worker = async () => {
    while (next < total && !failure) {
      if (ctx.run.signal?.aborted) return;
      const index = next++;
      try {
        p.results[index] = await ctx.run.callWorkflow(id, { item: items[index], index, total }, { stepId: ctx.stepId, canPause: ctx.run.canPause });
      } catch (e) {
        if (e instanceof ChildWaitingError) {
          p.waiting[index] = e.childRunId;
          continue;
        }
        const message = e instanceof Error ? e.message : String(e);
        if (!keepGoing) failure ??= new Error(`Item ${index}: ${message}`);
        else p.errors.push({ index, error: message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, total) }, worker));
  const paused = Object.values(p.waiting);
  if (ctx.run.signal?.aborted || failure) {
    ctx.run.cancelChildren(paused);
    if (failure) throw failure;
    throw new Error("Run cancelled");
  }
  // Some items' runs paused (an Approval, a long Delay…): wait for them, keeping what's done.
  if (paused.length) pauseHere({ kind: "subrun", stepId: ctx.stepId, nodeId: ctx.node.id, children: paused, partial: p });
  return forEachOutput(p);
};

// ---- Approval ----

/**
 * Pauses the run (LangGraph interrupt). The run saves its state and stops; when every pending
 * approval is decided, the run resumes and this node runs again, getting the decision back.
 */
export const approvalNode: NodeExecutor = async (ctx, c) => {
  if (!ctx.run.canPause) throw new Error(CANT_PAUSE);
  const decision = interrupt<WaitRequest, ApprovalDecision>({
    kind: "approval",
    stepId: ctx.stepId,
    nodeId: ctx.node.id,
    message: stringify(c.message),
    notifyEmail: stringify(c.notifyEmail).trim(),
    timeoutHours: Math.max(0, Number(c.timeoutHours) || 0),
  });
  return { output: decision, route: decision.approved ? "approved" : "rejected" };
};

// ---- Delay ----

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Run cancelled"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("Run cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export const delayNode: NodeExecutor = async (ctx, c) => {
  // A long delay paused the run; the scheduler resumed it when the time came.
  if (ctx.resumed) return { output: resumedWith<{ waitedMs: number }>(ctx.stepId, ctx.node.id) };
  let ms: number;
  if (c.mode === "until") {
    const at = Date.parse(stringify(c.until));
    if (Number.isNaN(at)) throw new Error(`"${stringify(c.until)}" is not a date/time. Use ISO format, e.g. 2026-12-31T09:00:00Z.`);
    ms = Math.max(0, at - Date.now());
  } else {
    const seconds = Number(c.seconds);
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error("Seconds must be a number of 0 or more.");
    ms = seconds * 1000;
  }
  if (ms <= MAX_INLINE_DELAY_MS) {
    const started = Date.now();
    await sleep(ms, ctx.run.signal);
    return { output: { waitedMs: Date.now() - started } };
  }
  // Longer: pause the run (it survives restarts) and let the scheduler wake it.
  if (ms > MAX_DELAY_MS) throw new Error(`A delay can be at most 30 days (asked for ${Math.round(ms / 86_400_000)} days).`);
  if (!ctx.run.canPause) throw new Error(`Delays over 10 minutes pause the run. ${CANT_PAUSE}`);
  const from = Date.now();
  pauseHere({ kind: "timer", stepId: ctx.stepId, nodeId: ctx.node.id, from, until: from + ms });
};
