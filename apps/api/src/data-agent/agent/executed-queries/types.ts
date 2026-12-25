/**
 * Executed queries (DA4.20, #353): every statement that ran for an answer,
 * in run order, at `metadata.executedQueries`. The one source of the "SQL
 * Queries" section of the Insights panel, the evidence receipt's
 * `queries[].queryId` and the research report's links.
 *
 * Spec: docs/specs/DATA_AGENT.md (sections 11 and 13).
 *
 * The record holds SQL and can hold filter literals and warehouse error
 * text: it is message metadata (chat owner; share link) and is never logged.
 */

/**
 * Why the statement ran. `answer` and `combine` make the answer; the others
 * support it. `exploration`: a statement of the investigation loop of Deep
 * research that looked at the data and is not part of the answer (#858).
 */
export type ExecutedQueryKind = 'answer' | 'reconcile' | 'probe' | 'corroboration' | 'combine' | 'exploration';

/**
 * Who wrote the text that ran: the model, a compiler (`compiled`, reserved for
 * a later SQL compiler; nothing produces it yet), a repair of the model's text
 * (`repaired`), or code (`code`: probes and other code-built statements).
 */
export type ExecutedQueryOrigin = 'model' | 'compiled' | 'repaired' | 'code';

export type ExecutedQueryEngine = 'warehouse' | 'duckdb';

export interface ExecutedQuery {
  /** Unique within the message (`q1`, `q2`, ... in run order). */
  id: string;
  stepId: number | null;
  subQuestionId: string | null;
  findingId: string | null;
  kind: ExecutedQueryKind;
  origin: ExecutedQueryOrigin;
  engine: ExecutedQueryEngine;
  /** Connection type of the warehouse (`postgresql`, `snowflake`, ...), or `duckdb`. */
  dialect: string;
  /** The connection it ran on, by source key (#649). Absent while the model has one connection, and on a combine. */
  sourceKey?: string;
  /**
   * Exactly the text sent to the engine, after any repair; with `queryDatasets`,
   * the statement as it was written, in front of which code put those queries.
   */
  sql: string;
  /**
   * The query datasets the statement names (#674): the checked query of each
   * was put in front of `sql`, as a CTE of that name, when it was sent. The
   * query itself is in the semantic model and is not copied here.
   */
  queryDatasets?: string[];
  /** False for a DuckDB combine over finding tables, and for a statement over a query dataset (`queryDatasets`): the copied text does not run on its own. */
  runnableOnSource: boolean;
  /** One statement the user can run on the warehouse, for a combine query (see `standalone-sql.ts`). */
  standaloneSql?: string;
  rowCount: number | null;
  truncated: boolean;
  /** Execution time of the statement (the dry run is not counted). */
  durationMs: number;
  executedAt: string;
  /** What a probe of the investigation loop looked at (#859): text of the model, shown to the user. Never logged. */
  purpose?: string;
  /** Engine error when the statement ran and failed. */
  error?: string;
}

/** An executed query on the public share view: no ids or timings. */
export interface SharedExecutedQuery {
  sql: string;
  kind: ExecutedQueryKind;
  origin: ExecutedQueryOrigin;
  rowCount: number | null;
  runnableOnSource?: boolean;
  standaloneSql?: string;
  /** The query datasets the statement names (#674): names only. */
  queryDatasets?: string[];
  /** What a probe looked at (#859): the same kind of text as the statement shown with it. */
  purpose?: string;
}
