/**
 * Grading when a suite or an answer reads several connections (#649;
 * docs/specs/BENCHMARKS.md). No database can run such a statement, so the
 * rows are read from each connection and joined in an in-memory DuckDB
 * session that is closed at once. No model is called, and no row is kept.
 */
import { sqlIdentifier } from '../../connections/drivers/duckdb.util';
import { TABLE_STATEMENT_TIMEOUT_MS, isStatementTimeout, withLockedTables, type TypedTable } from '../../connections/drivers/duckdb-tables';
import { checkPart, sidesOf } from '../../data-agent/agent/combine/check-part';
import { runLinkedCombine, type CombinePart } from '../../data-agent/agent/combine/linked-combine';
import type { ExecutedQuery } from '../../data-agent/agent/executed-queries/types';
import { datasetsIn, sqlDialectOf, tableRef } from '../../data-agent/agent/sql/sql-analysis';
import type { GroundedStep, JoinPlanArtifact, QuerySpec } from '../../data-agent/agent/types';
import type { ColumnTypeMap } from '../generated/semantic-model-score';
import type { PackSource } from '../suites/suite.types';
import type { ResultSet, TimedEvent } from './types';

/** Rows read of one input: the largest `dataAgent.research.intermediateRowCap`. */
export const INPUT_ROW_CAP = 50_000;

/** Runs a read-only statement on one connection of the model; throws when it cannot. */
export type ReadSource = (sourceKey: string, sql: string, maxRows: number) => Promise<ResultSet & { truncated: boolean }>;

export interface GradedResult {
  result: ResultSet | null;
  error: string | null;
}

const failed = (error: string): GradedResult => ({ result: null, error });
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Reference SQL over all schemas of a suite. Every table is read whole, as
 * text, and gets the column types of the suite's DDL. A statement past the
 * time limit gives no result, so the trial is an `error`.
 */
export async function runReferenceAcrossSources(
  sql: string,
  suite: { sources: readonly PackSource[]; types: ColumnTypeMap },
  read: ReadSource,
  rowCap: number,
  limitMs = TABLE_STATEMENT_TIMEOUT_MS,
): Promise<GradedResult> {
  try {
    const tables: Array<TypedTable & { schema: string }> = [];
    for (const source of suite.sources) {
      for (const name of source.tables) {
        const columns = [...suite.types].filter(([key]) => key.startsWith(`${name}.`)).map(([key, type]) => ({ name: key.slice(name.length + 1), type }));
        const select = columns.map((c) => `CAST(${c.name} AS VARCHAR) AS ${c.name}`).join(', ');
        const data = await read(source.key, `SELECT ${select} FROM ${source.schemaName}.${name}`, INPUT_ROW_CAP);
        if (data.truncated) return failed(`the table ${source.schemaName}.${name} has more than ${INPUT_ROW_CAP} rows`);
        tables.push({ schema: source.schemaName, name, columns, rows: data.rows });
      }
    }
    return await withLockedTables(tables, async (session) => {
      for (const { schema, name } of tables) {
        await session.exec(`CREATE SCHEMA IF NOT EXISTS ${sqlIdentifier(schema)};`);
        await session.exec(`CREATE VIEW ${sqlIdentifier(schema)}.${sqlIdentifier(name)} AS SELECT * FROM main.${sqlIdentifier(name)};`);
      }
      const { columns, rows } = await session.query(sql);
      return rows.length > rowCap ? failed(`the reference result has more than ${rowCap} rows`) : { result: { columns, rows }, error: null };
    }, undefined, limitMs);
  } catch (err) {
    return failed(isStatementTimeout(err) ? 'the reference statement passed its time limit' : messageOf(err));
  }
}

/** The statement behind the answer as it ran: the last successful one of the answer's steps. Null when the events do not record it. */
export function finalStatement(events: readonly TimedEvent[]): ExecutedQuery | null {
  let last: ExecutedQuery | null = null;
  for (const { event } of events) if (isAnswerRun(event)) last = event.executedQuery;
  return last;
}

const isAnswerRun = (event: TimedEvent['event']): boolean =>
  event.type === 'tool_end' &&
  event.name === 'query_database' &&
  /rows? returned/.test(String(event.result ?? '')) &&
  (event.executedQuery?.kind === 'answer' || event.executedQuery?.kind === 'combine');

/** The combine steps of an answer as query specs, for `declared_joins`: each joins what its relationships name. */
export function combineSpecsOf(events: readonly TimedEvent[], plan: JoinPlanArtifact | null): QuerySpec[] {
  const ran = new Map<number, string>();
  for (const { event } of events) {
    if (isAnswerRun(event) && event.executedQuery.kind === 'combine') ran.set(event.executedQuery.stepId, event.executedQuery.sql);
  }
  return (plan?.steps ?? []).flatMap((step) => {
    const sql = ran.get(step.stepId);
    if (!step.combine || sql === undefined) return [];
    return [
      {
        stepId: step.stepId,
        description: '',
        fullSql: sql,
        expectedColumns: [],
        notes: '',
        measureDatasets: [],
        groupByColumns: [],
        engine: 'duckdb' as const,
        relationshipsUsed: [...new Set(step.combine.links.map((l) => l.relationship))],
        datasetsUsed: [...new Set(step.combine.inputs.flatMap((i) => i.datasets))],
      },
    ];
  });
}

/**
 * Runs a combined answer again: the last successful query of each input on its
 * own connection, then the stored combine statement over them, through the
 * agent's own code, so keys are compared and joins are checked the same way.
 */
export async function rerunCombined(
  combine: ExecutedQuery,
  events: readonly TimedEvent[],
  plan: JoinPlanArtifact | null,
  read: ReadSource,
  rowCap: number,
): Promise<GradedResult> {
  const step: GroundedStep | undefined = plan?.steps?.find((s) => s.stepId === combine.stepId);
  if (!plan || !step?.combine) return failed('the combined answer records no inputs, so it cannot be run again');
  const { inputs, links } = step.combine;
  const tables = (plan.relevantDatasets ?? []).map(tableRef);
  try {
    const parts: CombinePart[] = [];
    for (const input of inputs) {
      const ran = finalStatement(events.filter((e) => e.event.executedQuery?.stepId === input.stepId && e.event.executedQuery.kind === 'answer'));
      if (!ran) return failed(`the query of step ${input.stepId} was not recorded, so the combined answer cannot be run again`);
      const check = checkPart(ran.sql, sqlDialectOf(ran.dialect), sidesOf(links, input.stepId), datasetsIn(tables, input.sourceKey));
      if (check.problems.length > 0) return failed(`step ${input.stepId}: ${check.problems.join('; ')}`);
      const { columns, rows, truncated } = await read(input.sourceKey, ran.sql, INPUT_ROW_CAP);
      parts.push({
        stepId: input.stepId,
        description: '',
        data: { columns, rows, rowCount: rows.length, truncated },
        kinds: check.kinds,
        filtered: check.filtered,
      });
    }
    const outcome = await runLinkedCombine(
      { combine: step.combine, parts, question: '', queryId: combine.id, rowCap },
      // No model: the statement is the one that ran
      { call: async () => `\`\`\`sql\n${combine.sql}\n\`\`\``, emit: () => undefined, phase: 'grading' },
    );
    if (outcome.data) return { result: { columns: outcome.data.columns, rows: outcome.data.rows }, error: null };
    return failed(outcome.incomplete ? `an input has more than ${INPUT_ROW_CAP} rows` : (outcome.error ?? 'the combined answer did not run again'));
  } catch (err) {
    return failed(messageOf(err));
  }
}
