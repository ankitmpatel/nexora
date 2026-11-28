import { Annotation } from "@langchain/langgraph";

const merge = <T,>(a: Record<string, T>, b: Record<string, T> | undefined) => (b ? { ...a, ...b } : a);

/**
 * Shared state for a compiled workflow graph. Every channel has a reducer so parallel
 * branches can write in the same superstep.
 */
export const WorkflowState = Annotation.Root({
  input: Annotation<unknown>({ reducer: (a, b) => (b === undefined ? a : b), default: () => null }),
  vars: Annotation<Record<string, unknown>>({ reducer: merge, default: () => ({}) }),
  /** Latest output of each node, keyed by node id. */
  outputs: Annotation<Record<string, unknown>>({ reducer: merge, default: () => ({}) }),
  /** Monotonic sequence of when each node last produced output (used to resolve {{prev}}). */
  outputSeq: Annotation<Record<string, number>>({ reducer: merge, default: () => ({}) }),
  /** Selected branch handle for condition nodes. */
  route: Annotation<Record<string, string>>({ reducer: merge, default: () => ({}) }),
  /** Values written by Output nodes. */
  results: Annotation<Record<string, unknown>>({ reducer: merge, default: () => ({}) }),
  /** How many times each node has run (loops). */
  visits: Annotation<Record<string, number>>({
    reducer: (a, b) => {
      if (!b) return a;
      const out = { ...a };
      for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
      return out;
    },
    default: () => ({}),
  }),
});

export type WorkflowStateType = typeof WorkflowState.State;
export type WorkflowStateUpdate = typeof WorkflowState.Update;
