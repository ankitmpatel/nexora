import { interrupt, isGraphInterrupt } from "@langchain/langgraph";
import type { UsageTotals } from "./trace";

/**
 * What a paused run is waiting for. Each is a LangGraph interrupt payload; the run records it when it
 * pauses (see pause() in run.ts) and resumeRun() continues once every one of them is ready.
 */
export type WaitRequest =
  /** An Approval step: someone approves or rejects. */
  | { kind: "approval"; stepId: string; nodeId: string; message: string; notifyEmail: string; timeoutHours: number }
  /** An agent's ask_human tool: someone types an answer. */
  | { kind: "question"; stepId: string; nodeId: string; message: string; notifyEmail: string; timeoutHours: number }
  /** Run workflow / For each: sub-runs that paused; continues when they have all finished. */
  | { kind: "subrun"; stepId: string; nodeId: string; children: string[]; partial?: unknown }
  /** A long Delay: continues when the time comes. */
  | { kind: "timer"; stepId: string; nodeId: string; from: number; until: number };

/** How a sub-run ended, as handed back to the step that started it. */
export interface ChildOutcome {
  status: "succeeded" | "failed" | "cancelled";
  output?: unknown;
  error?: string;
  usage: UsageTotals;
}

/** Thrown by callWorkflow when the sub-run paused (it may only pause when its caller can). */
export class ChildWaitingError extends Error {
  constructor(public childRunId: string) {
    super(`Sub-workflow run ${childRunId} is waiting`);
  }
}

/**
 * Pause the run here. Unlike calling interrupt() once, this always pauses, even in a step that was
 * already resumed earlier (where the first interrupt() calls return the earlier answers): it keeps
 * asking until LangGraph has no stored answer left. Use it when the step reads what it needs itself.
 */
export function pauseHere(payload: WaitRequest): never {
  for (let i = 0; i < 1000; i++) interrupt(payload);
  throw new Error("pauseHere: too many pauses in one step");
}

/** What a resumed subrun wait gets back: each child's outcome, and what the step saved when it paused. */
export interface SubrunResume {
  children: Record<string, ChildOutcome>;
  partial: unknown;
}

/**
 * In a step that is resuming (ctx.resumed), the value it was resumed with. Throws (rather than
 * pausing again) if there is none, which would mean the run resumed the wrong step.
 */
export function resumedWith<T>(stepId: string, nodeId: string): T {
  try {
    return interrupt<WaitRequest, T>({ kind: "subrun", stepId, nodeId, children: [] });
  } catch (e) {
    if (isGraphInterrupt(e)) throw new Error("The step resumed without the value it waited for.");
    throw e;
  }
}
