import type { DiscoveryService } from '../../../../discovery/discovery.service';
import { validateReadOnly } from '../../../../connections/drivers/read-only-sql';
import { thrownStatementErrorPlace } from '../../../../connections/drivers/query-helpers';
import type { ContextPack } from '../../../../ontologies/grounding/grounding.types';
import type { AnswerSources } from '../../../../ontologies/sources/answer-sources';
import { sqlDialectForDatabaseType } from '../../../../ontologies/verified-queries/verified-query-match';
import {
  isDatasetStatementRefused,
  QUERY_DATASET_FAILS,
  QUERY_DATASET_OTHER_CONNECTION,
  type StatementRefusalCode,
} from '../../../../semantic-models/sources/dataset-statement';
import { reducedFailure, statementGuardOf, WrappedStatementError } from '../../../../semantic-models/sources/dataset-statement-discovery';
import { datasetOfTable, datasetsIn, readStatement, analyzeSql, sqlDialectOf, tableRef, type SqlDialect } from '../../../../common/sql/sql-analysis';
import type { GroundedStep, QuerySpec } from '../../types';
import { checkQueryJoinsDetailed } from '../../utils/join-check';
import { runValidatedQuery, type QueryExecutionRecord, type RunValidatedQueryOptions, type ValidatedQueryOutcome } from '../../utils/validated-query';
import { ResearchBudgetStopError } from '../budget';

/**
 * The checks and the execution of one statement of the investigation loop
 * (#858; DATA_AGENT_RESEARCH.md section 11, "Checks at submit"). `probe_sql`
 * uses them, and so does `submit`.
 *
 * `checkStatement` sends nothing. In order, stopping at the first failure:
 * read-only, datasets only, one connection, declared joins. `runStatement`
 * sends a checked statement through `runValidatedQuery`, with no repair and no
 * longer than the run has left. What a rejection says holds names, codes and
 * places only, never a message of a database, a value or a dataset's query.
 */

export type StatementRejectionCode =
  | 'not_read_only'
  | 'not_a_dataset'
  | 'cross_connection'
  | 'join_not_declared'
  | 'join_not_checked'
  | 'dry_run_failed'
  | 'execution_failed';

/** `off`: the guard's switch is off. `not_run`: an earlier check failed. */
export type StatementCheckOutcome = 'passed' | 'failed' | 'inconclusive' | 'off' | 'not_run';

export interface StatementChecks {
  readOnly: StatementCheckOutcome;
  datasetsOnly: StatementCheckOutcome;
  joins: StatementCheckOutcome;
}

/** Where the statements of a sub-question run: the connection of its located datasets. */
export interface InvestigationConnection {
  connectionId: string;
  databaseName: string;
  /** Connection type (`DatabaseType`): picks the SQL dialect. */
  databaseType: string;
  /** Its source key, when the model has several connections. */
  sourceKey?: string;
}

export interface StatementRejection {
  code: StatementRejectionCode;
  /** Relations, datasets or the two datasets of a join: names only. */
  relations: string[];
  message: string;
}

export interface CheckStatementInput {
  sql: string;
  /** Wrapped by `withQueryDatasets`; one that is not checks nothing, and every statement is refused. */
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>;
  connection: InvestigationConnection;
  /** The connections of the model, when it has several. */
  sources?: AnswerSources | null;
  /** The working pack: its relationships are the joins a statement may use. */
  pack: ContextPack;
}

export type StatementCheckResult =
  | {
      ok: true;
      checks: StatementChecks;
      /** Working-pack datasets the statement reads. */
      datasets: string[];
      /** Declared relationships it joins through, read from the parsed SQL. */
      relationships: string[];
    }
  | { ok: false; checks: StatementChecks; rejection: StatementRejection };

const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');

/** The rejection code of a refusal of the wrapped service, decided before the statement was sent. */
function codeOfRefusal(code: StatementRefusalCode): StatementRejectionCode {
  switch (code) {
    case 'TABLE_NOT_A_DATASET':
    case 'STATEMENT_NOT_READ':
    case 'DATASET_NAME_REDEFINED':
    case 'DATASET_REFERENCE_NOT_SUPPORTED':
      return 'not_a_dataset';
    case QUERY_DATASET_OTHER_CONNECTION:
      return 'cross_connection';
    default:
      // The dataset itself cannot be read: no other way to write the statement helps
      return 'dry_run_failed';
  }
}

/** Checks one statement without sending it. */
export function checkStatement(input: CheckStatementInput): StatementCheckResult {
  const { sql, connection, sources, pack } = input;
  const checks: StatementChecks = { readOnly: 'not_run', datasetsOnly: 'not_run', joins: 'not_run' };
  const reject = (code: StatementRejectionCode, relations: string[], message: string): StatementCheckResult => ({ ok: false, checks, rejection: { code, relations, message } });

  // 1. Read-only: the validator's message is a reason from a fixed list
  try {
    validateReadOnly(sql, { dialect: sqlDialectForDatabaseType(connection.databaseType) });
    checks.readOnly = 'passed';
  } catch (error) {
    checks.readOnly = 'failed';
    return reject('not_read_only', [], error instanceof Error ? error.message : 'The statement is not one read-only query.');
  }

  // 2. Datasets only, and 3. one connection
  const guard = statementGuardOf(input.discoveryService);
  if (!guard) {
    checks.datasetsOnly = 'inconclusive';
    return reject('not_a_dataset', [], 'Which datasets the statement reads could not be checked, so it was not sent.');
  }
  const target = { connectionId: connection.connectionId, databaseName: connection.databaseName };
  const read = guard.check(sql, target);
  const place = sources?.forSql(sql, connection.sourceKey);
  // The wrapped service knows one connection: a dataset of another one is no dataset to it
  const elsewhere = !!place && place.status !== 'source' && place.status !== 'ambiguous';
  const crossing = (): StatementCheckResult =>
    reject(
      'cross_connection',
      [],
      'The statement reads a dataset of another connection. A statement runs on one connection, here ' + `${connection.sourceKey ? `"${connection.sourceKey}"` : 'the one of the starting datasets'}.`,
    );
  if (read.status === 'refused') {
    if (elsewhere && guard.namesOnlyDatasets(sql, target)) {
      checks.datasetsOnly = 'passed';
      return crossing();
    }
    checks.datasetsOnly = 'failed';
    return reject(codeOfRefusal(read.code), read.relations, read.message);
  }
  checks.datasetsOnly = read.status;
  if (elsewhere) return crossing();

  // 4. Declared joins
  return checkJoins(input, checks, reject);
}

function checkJoins(
  { sql, connection, pack }: CheckStatementInput,
  checks: StatementChecks,
  reject: (code: StatementRejectionCode, relations: string[], message: string) => StatementCheckResult,
): StatementCheckResult {
  const dialect = sqlDialectOf(connection.databaseType);
  const refs = datasetsIn(pack.datasets.map(tableRef), connection.sourceKey);
  const step: GroundedStep = {
    stepId: 1,
    strategy: 'sql',
    datasets: refs.map((d) => d.name),
    bridgeDatasets: [],
    status: 'ok',
    tree: { datasets: refs.map((d) => d.name), bridgeDatasets: [], edges: pack.relationships },
    alternatives: [],
    droppedDatasets: [],
    warnings: [],
  };
  const spec: QuerySpec = { stepId: 1, description: '', fullSql: sql, expectedColumns: [], notes: '', measureDatasets: [], groupByColumns: [] };
  const joins = checkQueryJoinsDetailed(spec, step, { dialect, datasets: refs, noDeclaration: true });
  const pairs = joins.joined?.undeclared ?? [];
  if (joins.violations.length > 0) {
    checks.joins = 'failed';
    const relations = pairs[0] ? [...pairs[0]] : [];
    const between = relations.length > 0 ? `The statement joins ${quoted(relations)} in a way that is` : 'The statement has a join that is';
    return reject(
      'join_not_declared',
      relations,
      `${between} not a declared relationship. Join only along a join path shown to you, on exactly its columns.${declaredBetween(pack, relations)}`,
    );
  }

  const read = datasetsRead(sql, dialect, refs);
  const several = read === null || read.unknown.length + read.names.length > 1;
  const connected = read !== null && read.unknown.length === 0 && joinsConnect(read.names, joins.joined?.declared ?? []);
  if (several && (joins.source !== 'parsed_sql' || !connected)) {
    checks.joins = 'failed';
    const relations = read ? [...read.names, ...read.unknown] : [];
    const missing = read && read.unknown.length > 0 ? ` ${quoted(read.unknown)} ${read.unknown.length > 1 ? 'are' : 'is'} not among the datasets shown to you: search for ${read.unknown.length > 1 ? 'them' : 'it'} first.` : '';
    return reject(
      'join_not_checked',
      relations,
      `The statement reads more than one dataset, and how it joins them could not be read from it.${missing} ` +
        'Join each dataset directly after JOIN, with ON and the columns of its join path, or read one dataset per statement.',
    );
  }
  checks.joins = joins.source === 'parsed_sql' ? 'passed' : 'inconclusive';
  return {
    ok: true,
    checks,
    datasets: read?.names ?? [],
    relationships: [...new Set((joins.joined?.declared ?? []).flatMap((j) => j.relationships))],
  };
}

/** How the two datasets may be joined, when the pack says so. */
function declaredBetween(pack: ContextPack, [a, b]: string[]): string {
  const edges = pack.relationships.filter((e) => !e.crossSource && ((e.fromDataset === a && e.toDataset === b) || (e.fromDataset === b && e.toDataset === a)));
  if (edges.length === 0) return '';
  return ` Declared: ${edges.map((e) => `"${e.relationshipName}" on ${e.fromDataset}(${e.fromColumns.join(', ')}) = ${e.toDataset}(${e.toColumns.join(', ')})`).join('; ')}.`;
}

/**
 * The datasets a statement reads: those of the working pack by name, and the
 * relations that are none of them. Null when its relations cannot be read.
 */
function datasetsRead(sql: string, dialect: SqlDialect | null, refs: ReturnType<typeof tableRef>[]): { names: string[]; unknown: string[] } | null {
  if (!dialect) return null;
  const analysis = analyzeSql(sql, dialect);
  let tables: Array<{ name: string; schema: string | null }>;
  if (analysis.parsed) tables = analysis.tables;
  else {
    const reading = readStatement(sql, dialect);
    if (reading.state === 'unreadable') return null;
    tables = reading.relations
      .filter((r) => !r.fn && !(r.parts.length === 1 && r.visibleCtes.some((c) => c.text.toLowerCase() === r.parts[0].text.toLowerCase())))
      .map((r) => ({ name: r.parts[r.parts.length - 1].text, schema: r.parts.length > 1 ? r.parts[r.parts.length - 2].text : null }));
  }
  const names = new Set<string>();
  const unknown = new Set<string>();
  for (const t of tables) {
    const dataset = datasetOfTable(t, refs);
    if (dataset) names.add(dataset);
    else unknown.add(t.schema ? `${t.schema}.${t.name}` : t.name);
  }
  return { names: [...names], unknown: [...unknown] };
}

function joinsConnect(names: readonly string[], joins: ReadonlyArray<{ left: string; right: string }>): boolean {
  if (names.length < 2) return true;
  const reached = new Set([names[0]]);
  for (let before = 0; before !== reached.size; ) {
    before = reached.size;
    for (const { left, right } of joins) if (reached.has(left) || reached.has(right)) reached.add(left).add(right);
  }
  return names.every((n) => reached.has(n));
}

// ─── Running it ───

/** What bounds one statement: the run's time and its "Answer now" or deadline signal. */
export interface StatementBounds {
  remainingMs(): number;
  signal?: AbortSignal;
}

/** The run has no time, no query or no wish left for the work: `limit_reached`, never an error of the statement. */
export class InvestigationStoppedError extends Error {
  constructor() {
    super('The run stopped before the database answered.');
    this.name = 'InvestigationStoppedError';
  }
}

export const isStopped = (error: unknown): boolean => error instanceof InvestigationStoppedError || error instanceof ResearchBudgetStopError;

/** `work`, given up when the run has no time left or its signal aborts. What it returns later is ignored. */
export function withinRun<T>(bounds: StatementBounds, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const left = bounds.remainingMs();
    const { signal } = bounds;
    if (signal?.aborted || left <= 0) {
      reject(new InvestigationStoppedError());
      return;
    }
    const stop = () => end(() => reject(new InvestigationStoppedError()));
    const timer = setTimeout(stop, Math.min(left, 2 ** 31 - 1));
    const end = (settle: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      settle();
    };
    signal?.addEventListener('abort', stop, { once: true });
    work().then(
      (value) => end(() => resolve(value)),
      (error) => end(() => reject(error)),
    );
  });
}

export interface RunStatementInput {
  /** A statement `checkStatement` passed. */
  sql: string;
  /** The wrapped service of the sub-run: `ResearchBudget.wrapDiscovery` over the one `withQueryDatasets` returned. */
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>;
  connection: InvestigationConnection;
  maxRows: number;
  bounds: StatementBounds;
  /** Called once when the statement was sent for execution, with its reduced error if it failed. */
  onExecuted?: (run: QueryExecutionRecord) => void;
  onFailure?: RunValidatedQueryOptions['onFailure'];
  /** The source changes guard, as in `runValidatedQuery`. */
  refuse?: RunValidatedQueryOptions['refuse'];
}

export type RunStatementResult =
  | { ok: true; outcome: Extract<ValidatedQueryOutcome, { ok: true }> }
  | { ok: false; code: StatementRejectionCode | 'limit_reached'; relations: string[]; message: string; outcome: Extract<ValidatedQueryOutcome, { ok: false }> };

const NO_MESSAGE = 'The message of the database is not shown';

/** An error of the database as a sentence of ours, for a model whose service does not reduce it itself. */
function reduced(sql: string, failure: { message: string; code?: string | number }, place: { position?: number; line?: number }): WrappedStatementError {
  const said = reducedFailure(failure, place, { ok: true, sql, datasets: [] }, sql, NO_MESSAGE);
  return new WrappedStatementError(said.kind === 'statement' ? said.message : said.refusal.message, failure.code);
}

/** Dry run and execution through `runValidatedQuery`: no repair, bounded by the run, every error reduced. */
export async function runStatement(input: RunStatementInput): Promise<RunStatementResult> {
  const { sql, discoveryService, connection, bounds } = input;
  const reducesErrors = statementGuardOf(discoveryService)?.reducesErrors === true;
  let stopped = false;
  let executing = false;
  /** The execution was refused before it was sent. */
  let unsent = false;
  let refusal: StatementRefusalCode | null = null;
  let relations: string[] = [];
  let readOnly = false;

  const send = async <T>(work: () => Promise<T>): Promise<T> => {
    const before = bounds.signal?.aborted || bounds.remainingMs() <= 0;
    try {
      return await withinRun(bounds, work);
    } catch (error) {
      if (isStopped(error)) {
        stopped = true;
        unsent = before || error instanceof ResearchBudgetStopError;
        throw new InvestigationStoppedError();
      }
      if (isDatasetStatementRefused(error)) {
        refusal = error.code;
        relations = [...error.datasets];
        throw error;
      }
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'READ_ONLY_VIOLATION') {
        readOnly = true;
        throw error;
      }
      // Reduced by the wrapped service already
      if (error instanceof WrappedStatementError) throw error;
      // An error of the application (no such connection, no access): the statement was not judged
      const ofApplication = typeof (error as { getStatus?: unknown } | null)?.getStatus === 'function';
      // A dry run returns what is wrong with a statement and throws when there was no session to ask
      const message = ofApplication ? 'connection failed' : error instanceof Error ? error.message : String(error);
      const known = typeof code === 'string' || typeof code === 'number' ? { code } : {};
      throw reduced(sql, { message, ...(ofApplication ? {} : known) }, thrownStatementErrorPlace(error));
    }
  };

  const client = {
    validateQuery: async (...args: Parameters<DiscoveryService['validateQuery']>) => {
      const answer = await send(() => discoveryService.validateQuery(...args));
      const data = answer.data;
      if (data.ok || reducesErrors) return answer;
      const failure = reduced(sql, { message: data.error, ...(data.code !== undefined ? { code: data.code } : {}) }, { position: data.position, line: data.line });
      return { ...answer, data: { ok: false as const, error: failure.message, ...(data.code !== undefined ? { code: data.code } : {}) } };
    },
    executeQuery: (...args: Parameters<DiscoveryService['executeQuery']>) => {
      executing = true;
      return send(() => discoveryService.executeQuery(...args));
    },
  };

  const outcome = await runValidatedQuery({
    discoveryService: client,
    connectionId: connection.connectionId,
    databaseName: connection.databaseName,
    sql,
    maxRows: input.maxRows,
    // The model repairs by calling the tool again
    repair: async () => null,
    onExecuted: (run) => {
      if (!unsent) input.onExecuted?.(run);
    },
    ...(input.onFailure ? { onFailure: input.onFailure } : {}),
    ...(input.refuse ? { refuse: input.refuse } : {}),
  });
  if (outcome.ok) return { ok: true, outcome };
  if (stopped) return { ok: false, code: 'limit_reached', relations: [], message: outcome.error, outcome };
  const failedAt: StatementRejectionCode = executing ? 'execution_failed' : 'dry_run_failed';
  const code = readOnly ? 'not_read_only' : refusal && refusal !== QUERY_DATASET_FAILS ? codeOfRefusal(refusal) : failedAt;
  return { ok: false, code, relations, message: outcome.error, outcome };
}
