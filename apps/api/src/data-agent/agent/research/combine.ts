import { Logger } from '@nestjs/common';
import {
  runLockedCombine,
  sqlFromReply,
  stripTrailingSemicolons,
  type CombineSession,
} from '../combine/locked-combine';
import type { EmitFn } from '../graph';
import { executedSqlByStep } from '../sql/sql-lineage';
import type { StepResultData, ResultColumn } from '../types';
import type { DataAgentTracer } from '../utils/data-agent-tracer';
import { extractTokenUsage } from '../utils/token-tracker';
import type { SqlErrorLog } from '../../diagnostics/sql-error-log';
import { ResearchBudgetStopError, type BudgetCounter, type ResearchBudget } from './budget';
import type {
  ResearchCombine,
  ResearchCombineInput,
  ResearchFindingRaw,
  ResearchStop,
  ResearchSubQuestion,
} from './types';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * Combine findings in SQL (DA4.12, #345; docs/specs/DATA_AGENT_RESEARCH.md
 * section 2, stage 3a). A sub-question that needs the results of earlier ones:
 *
 * 1. **Push down first.** The sub-run's prompts receive the SQL of the
 *    findings it depends on (`buildDependencyContext`) and are told to reuse
 *    them as CTEs named `finding_<id>`: one statement on the warehouse, which
 *    aggregates there. No DuckDB.
 * 2. **DuckDB when push-down does not apply**: a dependency was itself
 *    produced by DuckDB, or the push-down statement failed validation twice.
 *    `combineFindings` opens an in-memory DuckDB session with memory and
 *    thread limits, registers each dependency's complete rows as a typed
 *    table `finding_<id>`, locks the session down (no local files, no
 *    extension loading, configuration locked) and runs one model-written
 *    statement over those tables only, through `validateReadOnly`, the table
 *    check and a dry run, with one repair.
 * 3. **Complete inputs or refuse.** A dependency cut at its row cap
 *    (`intermediateRowCap`) is never combined: `input_truncated`.
 *
 * Python is never used to combine. Logs hold ids, counts, outcomes and
 * timings, never a question, SQL or a value.
 */

const logger = new Logger('ResearchCombine');

export const FINDING_TABLE_PREFIX = 'finding_';

/** `finding_<subQuestionId>`: the CTE name of a push-down and the table name of a DuckDB combine. */
export function findingTableName(subQuestionId: string): string {
  return `${FINDING_TABLE_PREFIX}${subQuestionId.replace(/[^A-Za-z0-9_]/g, '_')}`;
}

// ─── Dependencies ───

/** A dependency's result, as the combine step and the push-down prompt read it. */
export interface CombineDependency {
  subQuestionId: string;
  findingId: string;
  text: string;
  /** The statement that produced the rows (repaired when repaired; the combine statement for a DuckDB finding). */
  sql: string;
  engine: 'warehouse' | 'duckdb';
  data: StepResultData;
  /** The columns of that result with their number formats (NF.1). */
  columns?: ResultColumn[];
}

/**
 * The result a finding feeds forward: the last step that returned rows, the
 * statement that produced it and its engine. Null when the finding has no
 * result rows or no statement.
 */
export function dependencyOf(raw: ResearchFindingRaw): CombineDependency | null {
  if (raw.outcome !== 'answered') return null;
  const last = raw.stepResults.filter((s) => raw.resultData[s.stepId]).pop();
  if (!last) return null;
  const engine = raw.engine ?? 'warehouse';
  const sql =
    engine === 'duckdb'
      ? raw.combine?.query?.sql ?? ''
      : executedSqlByStep([last], raw.querySpecs).find((s) => s.stepId === last.stepId)?.sql ?? '';
  if (!sql.trim()) return null;
  return {
    subQuestionId: raw.subQuestionId,
    findingId: raw.findingId,
    text: raw.subQuestion.text,
    sql,
    engine,
    data: raw.resultData[last.stepId],
    ...(last.columns ? { columns: last.columns } : {}),
  };
}

export function combineInputOf(dep: CombineDependency): ResearchCombineInput {
  return {
    subQuestionId: dep.subQuestionId,
    findingId: dep.findingId,
    tableName: findingTableName(dep.subQuestionId),
    sql: dep.sql,
    engine: dep.engine,
    rowCount: dep.data.rowCount,
  };
}

/**
 * The push-down section of a dependent sub-run's prompts: each dependency's
 * statement under its CTE name, its columns and row count, and the rule to
 * answer with one statement that reuses them. Never logged.
 */
export function buildDependencyContext(deps: CombineDependency[]): string {
  if (deps.length === 0) return '';
  const blocks = deps.map((d) => {
    const name = findingTableName(d.subQuestionId);
    return (
      `### ${name}: ${d.text}\n` +
      `Columns: ${d.data.columns.join(', ') || '(none)'} (${d.data.rowCount} row${d.data.rowCount === 1 ? '' : 's'})\n` +
      '```sql\n' +
      `${stripTrailingSemicolons(d.sql)}\n` +
      '```'
    );
  });
  return (
    '## Results this step builds on\n\n' +
    'Earlier steps of this research were answered by the statements below. Answer this step with ONE statement on the ' +
    'database: put each statement you need in a WITH clause under its name (for example `WITH finding_sq1 AS (...)`), ' +
    'unchanged, and build on it. Aggregate in the statement to the grain this step needs. Never type their numbers ' +
    'into the query.\n\n' +
    blocks.join('\n\n')
  );
}

/**
 * What a sub-question builds on when it, or a dependency, needs several
 * connections (#649): the earlier steps in words only. No statement and no
 * value of one connection goes into a query of another; the sub-question
 * reads each connection again and its results are joined in memory.
 */
export function buildDependencyTopics(deps: ReadonlyArray<{ subQuestionId: string; text: string }>): string {
  if (deps.length === 0) return '';
  return (
    '## Earlier steps this step builds on\n\n' +
    deps.map((d) => `- ${d.subQuestionId}: ${d.text}`).join('\n') +
    '\n\nTheir results are on several connections and are not available here. Read what this step needs from the datasets again, with the same filters, in one step.'
  );
}

// ─── Tables and statements (shared with Standard mode: `combine/locked-combine.ts`) ───

export { buildCombinePrompt, checkCombineTables, inferColumnType, sqlFromReply, uniqueColumnNames, type CombineSession } from '../combine/locked-combine';

/**
 * The combine statement as one warehouse statement: the dependencies' SQL as
 * CTEs named `finding_<id>`, then the combine statement (its own WITH list
 * joined to theirs). Null when it cannot be built (a recursive WITH).
 */
export function composeStandaloneSql(inputs: Array<{ tableName: string; sql: string }>, combineSql: string): string | null {
  const body = stripTrailingSemicolons(combineSql);
  if (/^\s*WITH\s+RECURSIVE\b/i.test(body)) return null;
  const ctes = inputs.map((i) => `${i.tableName} AS (\n${stripTrailingSemicolons(i.sql)}\n)`).join(',\n');
  const own = /^\s*WITH\s+/i.exec(body);
  return own ? `WITH ${ctes},\n${body.slice(own[0].length)}` : `WITH ${ctes}\n${body}`;
}

// ─── The combine step ───

export interface CombineDeps {
  /** Writes the statement (plain text call): the sql phase's model (`resolveGraphModels(deps).executorCode`). */
  writeLlm: any;
  /** The one repair (`resolveGraphModels(deps).repair`). */
  repairLlm: any;
  /** The budget-wrapped tracer of the sub-question: each call is checked and counted. */
  tracer: DataAgentTracer;
  /** The run's emit, tagged with the sub-question id. */
  emit: EmitFn;
  budget: ResearchBudget;
  counter: BudgetCounter;
  /** Opens the in-memory session with its limits (`DuckDBSession.createInMemory`); tests pass a stub. */
  openSession?: () => Promise<CombineSession>;
  /** Time limit of each statement; default `COMBINE_STATEMENT_TIMEOUT_MS`. */
  statementTimeoutMs?: number;
  /** DIAG2.2: categories of the combine statement's errors; never changes the combine. */
  sqlErrors?: SqlErrorLog | null;
  /**
   * Dry run of `standaloneSql` on the warehouse (the budget-wrapped discovery
   * service; a dry run is not counted). Absent: no `standaloneSql`.
   */
  warehouse?: {
    discoveryService: { validateQuery: (connectionId: string, sql: string, databaseName?: string) => Promise<any> };
    connectionId: string;
    databaseName?: string;
  };
}

export interface CombineRequest {
  subQuestion: ResearchSubQuestion;
  dependencies: CombineDependency[];
  /** Rows the combined result may keep (`intermediateRowCap` when another sub-question depends on it). */
  rowCap: number;
  reason: NonNullable<ResearchCombine['reason']>;
}

export interface CombineOutcome {
  combine: ResearchCombine;
  /** The combined rows (up to `rowCap`); null when nothing ran or it failed. */
  data: StepResultData | null;
  /** `input_truncated` when a dependency was cut at its row cap: nothing ran. */
  refused?: { reason: 'input_truncated'; detail: string };
  /** The model said the tables cannot answer the step. */
  cannotCombine?: string;
  /** Why the statement did not run or failed (validation, execution, session). */
  error?: string;
  stoppedBy?: ResearchStop;
  tokensUsed: { prompt: number; completion: number; total: number };
}

/**
 * Runs one DuckDB combine for a dependent sub-question. Never throws: a
 * failure is returned in `error`, a budget stop in `stoppedBy`.
 */
export async function combineFindings(req: CombineRequest, deps: CombineDeps): Promise<CombineOutcome> {
  const started = Date.now();
  const id = req.subQuestion.id;
  const inputs = req.dependencies.map(combineInputOf);
  const combine: ResearchCombine = { mode: 'duckdb', reason: req.reason, inputs };
  const tokens = { prompt: 0, completion: 0, total: 0 };
  const done = (out: Omit<CombineOutcome, 'combine' | 'tokensUsed'>): CombineOutcome => {
    logger.log(
      `Combine ${id}: inputs=${inputs.length} reason=${req.reason} ` +
        `${out.refused ? `refused=${out.refused.reason}` : out.data ? `rows=${out.data.rowCount}` : out.cannotCombine !== undefined ? 'cannot_combine' : out.stoppedBy ? `stopped=${out.stoppedBy.cap}` : 'failed'}` +
        `${combine.query?.standaloneSql ? ' standalone' : ''} in ${Date.now() - started} ms`,
    );
    return { combine, tokensUsed: tokens, ...out };
  };

  // Rule 3: complete inputs or refuse
  const truncated = req.dependencies.filter((d) => d.data.truncated);
  if (truncated.length > 0) {
    return done({
      data: null,
      refused: {
        reason: 'input_truncated',
        detail: `The result of ${truncated.map((d) => d.subQuestionId).join(', ')} was cut at its row cap, so it cannot be combined.`,
      },
    });
  }
  if (req.dependencies.length === 0) return done({ data: null, error: 'there is no result to combine' });

  const emit = deps.emit;
  emit({ type: 'phase_start', phase: 'research_combine', description: 'Combining earlier results' });
  const finish = (out: Omit<CombineOutcome, 'combine' | 'tokensUsed'>) => {
    emit({ type: 'token_update', phase: 'research_combine', tokensUsed: tokens });
    emit({ type: 'phase_complete', phase: 'research_combine' });
    return done(out);
  };

  try {
    const out = await runLockedCombine(
      {
        tables: req.dependencies.map((d) => ({ name: findingTableName(d.subQuestionId), text: d.text, data: d.data })),
        rowCap: req.rowCap,
        question: `Step: ${req.subQuestion.text}\nPurpose: ${req.subQuestion.purpose}`,
        queryId: `combine-${id}`,
      },
      {
        phase: 'research_combine',
        emit,
        subQuestionId: id,
        sqlErrors: deps.sqlErrors ?? null,
        ...(deps.openSession ? { openSession: deps.openSession } : {}),
        ...(deps.statementTimeoutMs ? { statementTimeoutMs: deps.statementTimeoutMs } : {}),
        budget: {
          check: () => deps.budget.check('query'),
          take: () => {
            deps.budget.require('query');
            deps.budget.recordQuery(deps.counter);
          },
          remainingMs: () => deps.budget.remainingMs(),
          signal: deps.budget.deadlineSignal(),
        },
        onQuery: (query) => {
          combine.query = query;
        },
        call: async (kind, messages) => {
          const llm = kind === 'write' ? deps.writeLlm : deps.repairLlm;
          const purpose = kind === 'write' ? 'research_combine' : 'research_combine_repair';
          const { response } = await deps.tracer.trace<any>({ phase: 'research_combine', purpose, structuredOutput: false }, messages, (options) =>
            llm.invoke(messages, options),
          );
          const usage = extractTokenUsage(response);
          tokens.prompt += usage.prompt;
          tokens.completion += usage.completion;
          tokens.total += usage.total;
          return typeof response?.content === 'string' ? response.content : sqlFromReply(response?.content);
        },
      },
    );
    const { data, query } = out;
    if (!data || !query) {
      return finish({
        data: null,
        ...(out.stoppedBy ? { stoppedBy: out.stoppedBy } : {}),
        ...(out.cannotCombine !== undefined ? { cannotCombine: out.cannotCombine } : {}),
        ...(out.error !== undefined ? { error: out.error } : {}),
      });
    }

    // The same computation as one warehouse statement, when every input came from the warehouse
    if (inputs.some((i) => i.engine !== 'warehouse')) {
      query.note = 'This step ran on the combined results of earlier steps, one of which was itself combined; it cannot run on the database as one statement.';
    } else if (deps.warehouse) {
      const standalone = composeStandaloneSql(inputs, query.sql);
      let ok = false;
      if (standalone) {
        try {
          const { data } = await deps.warehouse.discoveryService.validateQuery(deps.warehouse.connectionId, standalone, deps.warehouse.databaseName);
          ok = data?.ok === true && data?.skipped !== true;
        } catch {
          ok = false;
        }
      }
      if (ok) query.standaloneSql = standalone!;
      else query.note = 'This step ran on the combined results of earlier steps; the database did not accept it as one statement.';
    } else {
      query.note = 'This step ran on the combined results of earlier steps; it was not checked as one database statement.';
    }

    return finish({ data });
  } catch (err) {
    if (err instanceof ResearchBudgetStopError) return finish({ data: null, stoppedBy: err.stop });
    return finish({ data: null, error: `the combine step failed: ${traceErrorText(err)}` });
  }
}

/**
 * Whether a push-down sub-run failed validation twice (rule 2): no result,
 * not stopped by the budget, and either the executor's dry run failed after
 * its one repair, or the simple tier's statement failed its checks and its
 * repair and the analytical tier then produced no statement either.
 */
export function pushDownFailedValidation(r: {
  stepResults: Array<{ sqlResult?: unknown; failedStage?: 'validate' | 'execute' }>;
  routing: { escalated?: boolean; violations?: string[] } | null;
  stoppedBy: ResearchStop | null;
}): boolean {
  if (r.stoppedBy) return false;
  if (r.stepResults.some((s) => !!s.sqlResult)) return false;
  if (r.stepResults.some((s) => s.failedStage === 'validate')) return true;
  return r.routing?.escalated === true && (r.routing.violations?.length ?? 0) > 0 && r.stepResults.length === 0;
}
