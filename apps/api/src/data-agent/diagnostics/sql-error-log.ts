import { yamlFieldNames } from '../agent/utils/name-suggestions';
import { currentSubQuestionId } from '../agent/utils/sub-question-context';
import type { DiagnosticSqlError } from './bundle.types';
import { buildModelNames, classifyError, copyErrorInfo, ERROR_ENGINES, errorEngineOf, type ErrorEngine, type ModelNames } from './error-info';

/**
 * The SQL errors of one run (DIAG2.2, #544), stored at
 * `metadata.diagnostics.sqlErrors`: what no other stored field keeps. That is
 * the first attempt's error when a repair replaced it, a dry-run failure
 * whose text is dropped (corroboration), and the driver's code.
 *
 * A message is classified the moment it is recorded and then dropped: an
 * entry holds a category, a code and names of the semantic model, never the
 * text. Recording never throws, never logs and changes nothing of the run.
 */

export const SQL_ERROR_KINDS = ['answer', 'simple_query', 'reconcile', 'corroboration', 'combine', 'exploration'] as const;
export type SqlErrorKind = (typeof SQL_ERROR_KINDS)[number];
export const SQL_ERROR_ATTEMPTS = ['first', 'final'] as const;
export const SQL_ERROR_STAGES = ['validate', 'execute'] as const;

/** Most entries one message stores. */
export const MAX_SQL_ERRORS = 100;

/** One failure as `runValidatedQuery` and the nodes report it. In memory only. */
export interface SqlFailure {
  /** `first`: a repair replaced the statement; `final`: the statement ended with this error. */
  attempt: (typeof SQL_ERROR_ATTEMPTS)[number];
  stage: (typeof SQL_ERROR_STAGES)[number];
  message: string;
  /** The code the driver set on its error. */
  code?: string | number;
}

export interface SqlErrorContext {
  kind: SqlErrorKind;
  /** Connection type or SQL dialect. */
  engine: string | null | undefined;
  stepId?: number | null;
  /** Absent: the sub-question of the async context, if any. */
  subQuestionId?: string | null;
  /** Id of the executed query, when the statement ran. */
  queryId?: string | null;
  /** Datasets whose names an error may quote (the context pack). */
  datasets?: ReadonlyArray<{ name: string; source?: string | null; yaml?: string | null }>;
}

export class SqlErrorLog {
  private readonly entries: DiagnosticSqlError[] = [];

  record(ctx: SqlErrorContext, failures: readonly SqlFailure[]): void {
    try {
      if (failures.length === 0) return;
      const engine = errorEngineOf(ctx.engine);
      const names: ModelNames = buildModelNames(
        (ctx.datasets ?? []).map((d) => ({ name: d.name, source: d.source, fields: yamlFieldNames(d.yaml) })),
      );
      for (const f of failures) {
        if (this.entries.length >= MAX_SQL_ERRORS) return;
        this.entries.push({
          kind: ctx.kind,
          stepId: ctx.stepId ?? null,
          subQuestionId: ctx.subQuestionId !== undefined ? ctx.subQuestionId : currentSubQuestionId(),
          queryId: ctx.queryId ?? null,
          attempt: f.attempt,
          stage: f.stage,
          engine,
          ...classifyError(engine, f.message, f.code, names),
        });
      }
    } catch {
      // Recording never changes the run
    }
  }

  list(): DiagnosticSqlError[] {
    return this.entries.map((e) => ({ ...e, identifiers: [...e.identifiers] }));
  }
}

/** Ids code writes: `q12`, `combine-sq2`, `sq1`. */
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;

/** The stored or bundled entries, field by field, known codes only. Anything else is left out. */
export function copySqlErrors(value: unknown): DiagnosticSqlError[] {
  const out: DiagnosticSqlError[] = [];
  for (const v of Array.isArray(value) ? value.slice(0, MAX_SQL_ERRORS) : []) {
    const info = copyErrorInfo(v);
    const kind = oneOf(SQL_ERROR_KINDS, v?.kind);
    const attempt = oneOf(SQL_ERROR_ATTEMPTS, v?.attempt);
    const stage = oneOf(SQL_ERROR_STAGES, v?.stage);
    if (!info || !kind || !attempt || !stage) continue;
    const id = (x: unknown) => (typeof x === 'string' && ID.test(x) ? x : null);
    out.push({
      kind,
      stepId: typeof v.stepId === 'number' && Number.isInteger(v.stepId) ? v.stepId : null,
      subQuestionId: id(v.subQuestionId),
      queryId: id(v.queryId),
      attempt,
      stage,
      engine: oneOf<ErrorEngine>(ERROR_ENGINES, v.engine),
      ...info,
    });
  }
  return out;
}
