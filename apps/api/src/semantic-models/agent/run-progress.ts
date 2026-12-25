/** What the graph and its nodes tell about a run while it works (#821). They write nothing themselves. */
import type { RunCode, RunStepKey } from '../runs/run-steps';

/** How a step ended in one of its nodes. */
export type StepEnd = { state: 'done' } | { state: 'failed' | 'skipped'; code: RunCode };

export interface RunProgress {
  /** Before a node works. Rejects when the run must stop. */
  nodeStarted(node: string): Promise<void>;
  /** `end` null: the step goes on in the next node. Rejects when the run must stop. */
  nodeEnded(node: string, end: StepEnd | null): Promise<void>;
  /** `done` is the count so far; `total` once it is known. Returns at once. */
  counted(step: RunStepKey, done: number, total: number): void;
}

/** For a graph that nobody follows (a replay, a test). */
export const NO_PROGRESS: RunProgress = {
  nodeStarted: async () => undefined,
  nodeEnded: async () => undefined,
  counted: () => undefined,
};
