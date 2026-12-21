/**
 * Shared types of benchmark grading (BM.8, #245; docs/specs/BENCHMARKS.md §8.2).
 * Moved from `test/benchmark/lib/types.ts`; the command-line runner re-exports them.
 */
export type { BenchmarkQuestion, Category, Expectation } from '../suites/questions';

/** What the agent did with the question, derived from the event stream. */
/** `information` (DA3.6): answered from the ontology's definitions (routing tier `information`), no SQL. */
export type OutcomeType = 'answer' | 'clarification' | 'cannot_answer' | 'information' | 'error';

/** A tabular result: column names plus rows of plain values. */
export interface ResultSet {
  columns: string[];
  rows: unknown[][];
}

/** One agent event as received by the runner, with its arrival time. */
export interface TimedEvent {
  at: number; // epoch ms
  event: { type: string; [key: string]: any };
}

/** Row of the `llm_traces` table, reduced to what the harness reads. */
export interface TraceRow {
  phase: string;
  purpose?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  error?: string | null;
}

export interface RunMetrics {
  durationMs: number;
  /** ms from the start of the run to the first `text` or `message_chunk` event; null if none. */
  timeToFirstTextMs: number | null;
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /**
   * wall-clock ms per phase (discovery, planner, ...), summed over revisions; `warehouse`
   * is the time spent in the warehouse (dry runs, connect, execute) inside the executor
   */
  phaseDurationsMs: Record<string, number>;
  revisionsUsed: number;
  /** a phase ended without producing its artifact (its error path), or an LLM call failed */
  fallbackOccurred: boolean;
  fallbackReasons: string[];
  /** verification was skipped or bypassed (`simple_query_bypass`, `error_bypass`) */
  verifierBypass: boolean;
  verifierBypassChecks: string[];
  outcome: OutcomeType;
  /** SQL the agent ran for its final answer, if any */
  finalSql: string | null;
  errorMessage: string | null;
  /** Tables the grounding step put in the context pack (DA2.6); absent in older reports. */
  retrievedTables?: string[];
  /** Share of the reference SQL's tables among `retrievedTables`; null without reference SQL. */
  retrievalRecall?: number | null;
}
