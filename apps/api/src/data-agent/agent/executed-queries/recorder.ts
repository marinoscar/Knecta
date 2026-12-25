/**
 * Records the statements that ran for an answer (DA4.20, #353), in run order.
 *
 * Every place that calls `runValidatedQuery` for an answer passes
 * `recorder.hook(...)` as its `onExecuted`: the record then holds exactly the
 * text sent to the engine, after any repair. Nothing here logs.
 */
import type { QueryExecutionRecord } from '../utils/validated-query';
import type { ExecutedQuery, ExecutedQueryEngine, ExecutedQueryKind, ExecutedQueryOrigin, SharedExecutedQuery } from './types';

/** The SQL dialect of a connection type: file sources (S3, Azure Blob) are read by DuckDB. */
export function dialectOf(databaseType: string | null | undefined): string {
  const t = (databaseType ?? '').toLowerCase();
  if (t === 's3' || t === 'azure_blob') return 'duckdb';
  return t || 'unknown';
}

export interface ExecutedQueryContext {
  kind: ExecutedQueryKind;
  /**
   * Who wrote the text. When `repairedOrigin` is true (the default for
   * `model`), a statement whose text was repaired is recorded as `repaired`.
   */
  origin: ExecutedQueryOrigin;
  repairedOrigin?: boolean;
  stepId?: number | null;
  subQuestionId?: string | null;
  findingId?: string | null;
  engine?: ExecutedQueryEngine;
  dialect?: string;
  sourceKey?: string;
  runnableOnSource?: boolean;
  standaloneSql?: string;
  purpose?: string;
}

export class ExecutedQueryRecorder {
  private readonly entries: ExecutedQuery[] = [];

  /**
   * @param dialect Dialect of the run's warehouse (`dialectOf(databaseType)`).
   * @param ids Id counter; share one between recorders of the same answer (a
   *   revision re-runs the executor) so ids stay unique in the stream.
   */
  constructor(
    private readonly dialect: string,
    private readonly ids: { next: number } = { next: 1 },
  ) {}

  /** Adds one statement that ran and returns its record. */
  record(ctx: ExecutedQueryContext, run: QueryExecutionRecord): ExecutedQuery {
    const engine = ctx.engine ?? 'warehouse';
    const repairedOrigin = ctx.repairedOrigin ?? ctx.origin === 'model';
    const origin: ExecutedQueryOrigin = run.repaired && repairedOrigin ? 'repaired' : ctx.origin;
    const query: ExecutedQuery = {
      id: `q${this.ids.next++}`,
      stepId: ctx.stepId ?? null,
      subQuestionId: ctx.subQuestionId ?? null,
      findingId: ctx.findingId ?? null,
      kind: ctx.kind,
      origin,
      engine,
      dialect: ctx.dialect ?? (engine === 'duckdb' ? 'duckdb' : this.dialect),
      ...(ctx.sourceKey ? { sourceKey: ctx.sourceKey } : {}),
      sql: run.sql,
      ...(run.queryDatasets?.length ? { queryDatasets: [...run.queryDatasets] } : {}),
      // A statement over a query dataset does not run on its own: the query of the dataset is not part of it (#674)
      runnableOnSource: run.queryDatasets?.length ? false : (ctx.runnableOnSource ?? engine === 'warehouse'),
      ...(ctx.standaloneSql ? { standaloneSql: ctx.standaloneSql } : {}),
      ...(ctx.purpose ? { purpose: ctx.purpose } : {}),
      rowCount: run.rowCount,
      truncated: run.truncated,
      durationMs: Math.max(0, Math.round(run.durationMs)),
      executedAt: run.executedAt,
      ...(run.error !== undefined ? { error: run.error } : {}),
    };
    this.entries.push(query);
    return query;
  }

  /** An `onExecuted` callback for `runValidatedQuery`; `onRecord` gets the record (for its id). */
  hook(ctx: ExecutedQueryContext, onRecord?: (query: ExecutedQuery) => void): (run: QueryExecutionRecord) => void {
    return (run) => {
      const query = this.record(ctx, run);
      onRecord?.(query);
    };
  }

  /** Changes the kind of a record already made (an answer statement superseded by the empty-result repair becomes a `probe`). */
  relabel(id: string, kind: ExecutedQueryKind): void {
    const entry = this.entries.find((q) => q.id === id);
    if (entry) entry.kind = kind;
  }

  /** The records in run order (a copy). */
  list(): ExecutedQuery[] {
    return this.entries.map((q) => ({ ...q }));
  }
}

const KINDS: ReadonlySet<string> = new Set(['answer', 'reconcile', 'probe', 'corroboration', 'combine', 'exploration']);
const ORIGINS: ReadonlySet<string> = new Set(['model', 'compiled', 'repaired', 'code']);

/**
 * The executed queries of a message for the public share view: `sql`, `kind`,
 * `origin` and `rowCount` (plus `runnableOnSource` and `standaloneSql`, so the
 * share view can copy a combine statement, and `queryDatasets`, the names of
 * the query datasets a statement reads, so it can say why that statement does
 * not run on its own, and `purpose`, what a probe looked at); ids, step links, timings and errors are dropped. Null when the message has none (older messages).
 */
export function shareExecutedQueries(raw: unknown): SharedExecutedQuery[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SharedExecutedQuery[] = [];
  for (const q of raw) {
    if (!q || typeof q !== 'object') continue;
    const r = q as Record<string, unknown>;
    if (typeof r.sql !== 'string' || !KINDS.has(String(r.kind)) || !ORIGINS.has(String(r.origin))) continue;
    out.push({
      sql: r.sql,
      kind: r.kind as SharedExecutedQuery['kind'],
      origin: r.origin as SharedExecutedQuery['origin'],
      rowCount: typeof r.rowCount === 'number' ? r.rowCount : null,
      ...(typeof r.runnableOnSource === 'boolean' ? { runnableOnSource: r.runnableOnSource } : {}),
      // Names of datasets only: they say why the statement does not run on its own
      ...(Array.isArray(r.queryDatasets) && r.queryDatasets.length > 0 && r.queryDatasets.every((n) => typeof n === 'string')
        ? { queryDatasets: [...(r.queryDatasets as string[])] }
        : {}),
      ...(typeof r.standaloneSql === 'string' && r.standaloneSql ? { standaloneSql: r.standaloneSql } : {}),
      ...(typeof r.purpose === 'string' && r.purpose ? { purpose: r.purpose } : {}),
    });
  }
  return out;
}
