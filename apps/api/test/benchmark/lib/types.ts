/** Shared types for the Data Agent benchmark harness. */

export const CATEGORIES = [
  'single_table',
  'join_2',
  'join_3_4',
  'metric',
  'filter_literal',
  'time',
  'fan_out',
  'ambiguous_join',
  'follow_up',
  'cannot_answer',
  /** DA3.2 (#169): the first query returns no rows; a wrong literal or a genuinely empty slice. */
  'empty_result',
  /** DA3.6: questions about the data itself, answered from the ontology's definitions without SQL. */
  'information',
] as const;
export type Category = (typeof CATEGORIES)[number];

export type Expectation = 'cannot_answer' | 'clarification' | 'information';

export interface BenchmarkQuestion {
  id: string;
  question: string;
  category: Category;
  referenceSql?: string;
  orderMatters?: boolean;
  followUpOf?: string;
  expect?: Expectation;
  tolerance?: number;
}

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

export interface RunResult {
  run: number;
  correct: boolean;
  /** why the run was graded incorrect; null when correct */
  failureReason: string | null;
  metrics: RunMetrics;
}

export interface QuestionResult {
  id: string;
  category: Category;
  question: string;
  expect?: Expectation;
  accuracy: number;
  runs: RunResult[];
}

export interface Distribution {
  median: number | null;
  p90: number | null;
}

export interface CategoryStats {
  questions: number;
  runs: number;
  correctRuns: number;
  accuracy: number;
  durationMs: Distribution;
  timeToFirstTextMs: Distribution;
  llmCalls: Distribution;
  totalTokens: Distribution;
  meanRevisions: number;
  fallbackRate: number;
  verifierBypassRate: number;
  /** median wall-clock ms per phase */
  phaseMedianMs: Record<string, number>;
  /** Mean retrieval recall over runs that have one (DA2.6); null when none. */
  retrievalRecall?: number | null;
}

export interface ReportSettings {
  provider: string;
  model: string;
  temperature: number | null;
  runsPerQuestion: number;
  questionCount: number;
  filter: string | null;
  fixtureFingerprint: string;
  gitSha: string | null;
  /** DA2.15: verified queries loaded into the benchmark ontology for this run (0 or absent: none). */
  verifiedQueries?: number;
}

export interface BenchmarkReport {
  schemaVersion: 1;
  generatedAt: string;
  settings: ReportSettings;
  overall: CategoryStats;
  categories: Partial<Record<Category, CategoryStats>>;
  questions: QuestionResult[];
}
