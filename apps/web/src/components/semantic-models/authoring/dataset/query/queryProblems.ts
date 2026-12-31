/**
 * Sentences for what the API says about a dataset query (#672): the problems
 * of a test or a draft, the four checks and the three read-only layers.
 * The API answers codes, places and names; the words are here.
 */
import type {
  QueryCheckName,
  QueryCheckOutcome,
  QueryProblem,
  QueryTestCheck,
  QueryTestResult,
  QueryTestStatus,
} from '../../../../../services/semanticModelDatasetQueries';
import { sqlTokenAt } from '../../../../../ui/sql/sqlTokens';

/** Problems of the rules: such a query is never sent to the database. */
const RULE_CODES = new Set(['not_a_select', 'multiple_statements', 'writes_data', 'locks_rows', 'not_parsed', 'query_too_long', 'write_requested', 'write_refused']);

export const isRuleProblem = (p: QueryProblem): boolean => RULE_CODES.has(p.code);

/** One problem in a sentence. `sql` gives the word at its place ("DELETE changes data"); `inputRowCap` is the row limit the test answered (#676). */
export function problemSentence(p: QueryProblem, sql: string, inputRowCap?: number): string {
  const word = p.line !== undefined && p.column !== undefined ? sqlTokenAt(sql, p.line, p.column)?.text : undefined;
  const keyword = word && /^[A-Za-z_]+$/.test(word) ? word.toUpperCase() : null;
  switch (p.code) {
    case 'writes_data':
      return `${keyword ?? 'This statement'} changes data. A table from a query can only read: one SELECT.`;
    case 'multiple_statements':
      return 'A second statement. Only one statement is allowed.';
    case 'not_a_select':
      return `${keyword ? `${keyword} is not a SELECT` : 'This is not a SELECT'}. A table from a query is one SELECT, or WITH followed by one.`;
    case 'locks_rows':
      return 'FOR UPDATE and FOR SHARE lock rows. The query of a table only reads.';
    case 'not_parsed':
      return 'The query could not be read as SQL here. Check the text around this place.';
    case 'query_too_long':
      return 'The query is longer than an administrator allows.';
    case 'write_requested':
      return 'The request asks to change data. A table from a query can only read.';
    case 'write_refused':
      return 'The database refused the query in its read-only session: it tried to change data.';
    case 'unknown_table':
      return unknownTableSentence(p);
    case 'input_too_large':
      return inputTooLargeSentence(p.table, inputRowCap);
    case 'input_type_not_supported':
      return inputTypeNotSupportedSentence(p.table, p.columnName);
    case 'permission_denied':
      return permissionDeniedSentence(p.table, p.columnName);
    case 'unknown_column':
      return `The column ${p.columnName ?? 'named here'} was not found${p.suggestion ? `. Did you mean ${p.suggestion}?` : '.'}`;
    case 'duplicate_column':
      return `Two columns of the result are named ${p.columnName ?? 'the same'}. Each column becomes a field, so give one another name with AS.`;
    case 'unnamed_column':
      return 'A column of the result has no name. Give it one with AS.';
    case 'query_failed':
      return `The database could not run the query${p.engineCode ? ` (code ${p.engineCode})` : ''}.`;
    default:
      return `The query has a problem (${p.code}).`;
  }
}

/**
 * A name that is no table of the model. In a query over several connections
 * (#676) the API says why (`reason`): which table, and what to write instead.
 */
function unknownTableSentence(p: QueryProblem): string {
  const table = p.table ?? 'named here';
  const meant = p.suggestion ? ` Did you mean ${p.suggestion}?` : '';
  switch (p.reason) {
    case 'source_missing':
      return `The table ${table} does not start with a connection of this query. With several connections, write each table as source.schema.table, the source as it is in "Insert a table".${meant}`;
    case 'source_not_chosen':
      return `The table ${table} is on a connection this query does not read. Add that connection with "+ Connection", or take the table out of the query.`;
    case 'not_a_table':
      return `${p.table ?? 'What is named here'} is not a table of a connection of this query. A query over several connections reads tables only: write source.schema.table, not a file, an address or a function.`;
    case 'table_as_column':
      return `The table ${table} stands where a column is read. Name the columns you need, such as alias.column, not the whole table.`;
    case 'system_catalog':
      return `${p.table ? `${p.table} is a system table of the database` : 'What is named here is a system table of the database'}. A table from a query cannot read the database's system tables: read the tables that hold your data.`;
    case 'not_read_for_certain':
      return `Knecta could not read the table list of this query one way only${p.table ? `, at ${p.table}` : ''}, so the query is not sent. Write the tables after FROM and JOIN in the plain form: schema.table, with an alias if you need one.`;
    default:
      return `The table ${table} was not found. Write it with its schema${p.suggestion ? `. Did you mean ${p.suggestion}?` : '.'}`;
  }
}

/** The row limit a test answered (`inputRowCap`), as "10,000"; null when the answer has none. */
export const rowCapWords = (cap: number | null | undefined): string | null => (typeof cap === 'number' && Number.isFinite(cap) && cap > 0 ? cap.toLocaleString('en-US') : null);

/**
 * #676: a table of a query over several connections has more rows than
 * Knecta reads from one table. Nothing ran, so this says nothing about the
 * query itself. `inputRowCap` is the limit in force, as the test answered it
 * (`dataAgent.research.intermediateRowCap`); without it no number is said.
 */
export function inputTooLargeSentence(table: string | undefined, inputRowCap?: number): string {
  const cap = rowCapWords(inputRowCap);
  return `${table ? `The table ${table}` : 'A table of the query'} has more rows than Knecta reads from one table for a query over several connections${cap ? ` (${cap})` : ''}. Nothing ran, so nothing says your query is wrong. Read fewer or smaller tables in the query, or filter the rows upstream, in a view on the connection.`;
}

/**
 * #676: a column of a table of a query over several connections has a type
 * (an interval, an enum, a number with more digits than fit) or a value that
 * cannot be carried into the join so that it compares and adds up as in its
 * own database. Nothing was joined. A cast in the query does not help: the
 * table is read before the query runs.
 */
export function inputTypeNotSupportedSentence(table: string | undefined, column: string | undefined): string {
  const where = column ? `The column ${column}${table ? ` of the table ${table}` : ''}` : table ? `A column of the table ${table}` : 'A column of a table of the query';
  return `${where} has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Nothing was joined, so nothing says your query is wrong. Leave the column out of the query, or create a view in that database that casts it, and read the view.`;
}

/** #676: the login of a connection may not read a table (or a column) of a query over several connections, or cannot tell whether it exists. */
export function permissionDeniedSentence(table: string | undefined, column: string | undefined): string {
  const what = column ? `the column ${column}${table ? ` of the table ${table}` : ''}` : table ? `the table ${table}` : 'a table of the query';
  return `The login of the connection can no longer read ${what}, or cannot tell whether it exists. Nothing ran, so nothing says your query is wrong. Ask the owner of the connection for read access, then test again.`;
}

/**
 * The row limit in the note of a query over several connections: the number
 * once a test answered it, else that an administrator sets one.
 */
export function inputRowCapNote(inputRowCap?: number): string {
  const cap = rowCapWords(inputRowCap);
  return cap
    ? `A table with more than ${cap} rows is not read, and the query then does not run.`
    : 'A table with more rows than the limit an administrator sets is not read, and the query then does not run.';
}

/** "Line 4", or nothing when the problem has no place. */
export const problemPlace = (p: QueryProblem): string | null => (p.line !== undefined ? `Line ${p.line}` : null);

export const CHECK_LABEL: Record<QueryCheckName, string> = {
  read_only: 'Only reads',
  tables_exist: 'Tables exist',
  runs: 'Runs on the database',
  column_names: 'Column names',
};

const CHECK_PASSED: Record<QueryCheckName, string> = {
  read_only: 'One SELECT, and nothing in it changes data.',
  tables_exist: 'Every table the query names is on the connection.',
  runs: 'The database ran it in a read-only session.',
  column_names: 'Every column of the result has a name of its own.',
};

/** #676: the same checks, said for a query that Knecta runs itself over several connections. */
const CHECK_PASSED_SEVERAL: Partial<Record<QueryCheckName, string>> = {
  tables_exist: 'Every table the query names is on its connection.',
  runs: 'Knecta read each table on its own connection, read-only, and ran the query itself.',
};

const INCONCLUSIVE: Record<string, string> = {
  connection_unavailable: 'The connection could not be reached.',
  timeout: 'The database did not answer in time.',
  permission_denied: 'The login of the connection may not read this.',
  not_supported: 'This kind of connection cannot do this check.',
  columns_unknown: 'The database did not say which columns the result has.',
  database_unknown: 'The query names a database that is not the one it may read.',
};

/** The table of the `input_too_large` problem of a result, when it names one. */
const tooLargeTable = (result: Pick<QueryTestResult, 'problems'> | undefined): string | undefined => result?.problems.find((p) => p.code === 'input_too_large')?.table;

/**
 * Why a query over several connections did not run, when the answer names the
 * table (and the column) it stopped at: a sentence with what to do. Null for
 * every other reason.
 */
function inputSentence(code: string | undefined, result: Pick<QueryTestResult, 'problems' | 'inputRowCap'> | undefined): string | null {
  const problem = (c: string) => result?.problems.find((p) => p.code === c);
  if (code === 'input_too_large' || (code === undefined && tooLargeTable(result) !== undefined)) return inputTooLargeSentence(tooLargeTable(result), result?.inputRowCap);
  if (code === 'input_type_not_supported') return inputTypeNotSupportedSentence(problem(code)?.table, problem(code)?.columnName);
  // A check of a query on one connection has the code and no problem: the short sentence then
  if (code === 'permission_denied' && problem(code)) return permissionDeniedSentence(problem(code)?.table, problem(code)?.columnName);
  return null;
}

/** What one check found, in a sentence. `result` gives the table an inconclusive check is about, and whether Knecta ran the query itself. */
export function checkSentence(c: QueryTestCheck, result?: Pick<QueryTestResult, 'problems' | 'inputs' | 'inputRowCap'>): string {
  if (c.outcome === 'passed') return result?.inputs ? (CHECK_PASSED_SEVERAL[c.name] ?? CHECK_PASSED[c.name]) : CHECK_PASSED[c.name];
  if (c.outcome === 'not_run') return 'Not run, because a check before it did not pass.';
  const input = c.outcome === 'inconclusive' && c.code ? inputSentence(c.code, result) : null;
  if (input) return `Could not be checked. ${input}`;
  if (c.outcome === 'inconclusive') return `Could not be checked. ${INCONCLUSIVE[c.code ?? ''] ?? 'Try again.'}`;
  return c.name === 'read_only' ? 'The query was refused before it reached the database.' : 'Did not pass: see the problems.';
}

export const OUTCOME_LABEL: Record<QueryCheckOutcome, string> = { passed: 'Passed', failed: 'Failed', not_run: 'Not run', inconclusive: 'Could not be checked' };
/** The `StatusChip` status that draws each outcome. */
export const OUTCOME_STATUS: Record<QueryCheckOutcome, string> = { passed: 'completed', failed: 'failed', not_run: 'inconclusive', inconclusive: 'needs_attention' };

/** The chip of a whole test (#951); `error` is a test that got no answer. */
export const TEST_OUTCOME: Record<QueryTestStatus | 'error', { status: string; label: string }> = {
  passed: { status: OUTCOME_STATUS.passed, label: OUTCOME_LABEL.passed },
  failed: { status: OUTCOME_STATUS.failed, label: OUTCOME_LABEL.failed },
  blocked: { status: 'failed', label: 'Blocked' },
  inconclusive: { status: OUTCOME_STATUS.inconclusive, label: OUTCOME_LABEL.inconclusive },
  error: { status: 'failed', label: 'The test could not be run' },
};

/** "1,204 rows · 3 columns" of a test that passed; the rows are left out when they were not counted. */
export function testCounts({ rowCount, columns }: Pick<QueryTestResult, 'rowCount' | 'columns'>): string {
  const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
  return [...(rowCount === null ? [] : [count(rowCount, 'row')]), count(columns.length, 'column')].join(' · ');
}

/** Why a test that did not pass could not be finished, in a sentence. */
export function inconclusiveSentence(result: QueryTestResult): string {
  const open = result.checks.find((c) => c.outcome === 'inconclusive');
  // Not a fault of the query, and testing again changes nothing: the table, the column or the access has to change
  const input = inputSentence(open?.code, result);
  if (input) return `The query could not be tested. ${input}`;
  return `The query could not be tested. ${INCONCLUSIVE[open?.code ?? ''] ?? 'A check could not run.'} Nothing says it is wrong: test it again.`;
}

export interface ReadOnlyLayer {
  title: string;
  text: string;
  /** In words: never a tick alone. */
  state: string;
  status: 'completed' | 'failed' | 'inconclusive' | 'needs_attention';
}

/**
 * The three layers that keep a query from writing, with the state each one
 * really has for this test: a layer that was not reached or not checked says
 * so, and a database without a read-only session is never "in place".
 */
export function readOnlyLayers(result: QueryTestResult, connectionName: string | null): ReadOnlyLayer[] {
  const rules = result.checks.find((c) => c.name === 'read_only')?.outcome ?? 'not_run';
  const refusedByRules = rules === 'failed' && !result.problems.some((p) => p.code === 'write_refused');
  const session: Pick<ReadOnlyLayer, 'state' | 'status'> =
    result.readOnlySession === 'in_place'
      ? result.problems.some((p) => p.code === 'write_refused')
        ? { state: 'Blocked', status: 'failed' }
        : { state: 'In place', status: 'completed' }
      : result.readOnlySession === 'not_offered'
        ? { state: 'Not offered by this database', status: 'needs_attention' }
        : { state: refusedByRules ? 'Not reached' : 'Not checked', status: 'inconclusive' };
  const login: Pick<ReadOnlyLayer, 'state' | 'status'> =
    result.readOnlyLogin === true
      ? { state: 'Read-only login', status: 'completed' }
      : result.readOnlyLogin === false
        ? { state: 'The login can write', status: 'needs_attention' }
        : { state: 'Not checked', status: 'inconclusive' };
  // After a connection name the finding goes on in lower case ("Warehouse: read-only login."); with no name
  // (not known, or a query over several connections) it is a sentence of its own.
  const finding = result.readOnlyLogin === true ? 'read-only login.' : result.readOnlyLogin === false ? 'the login can change data. Ask for a login that can only read.' : 'not checked for this query.';
  const loginFinding = connectionName ? `${connectionName}: ${finding}` : `${finding.charAt(0).toUpperCase()}${finding.slice(1)}`;
  return [
    {
      title: '1 · Knecta reads the query first',
      text: 'It must be one SELECT. INSERT, UPDATE, DELETE, MERGE, DDL, procedure calls and several statements are refused here, before any connection is opened.',
      ...(refusedByRules ? { state: 'Blocked', status: 'failed' as const } : rules === 'passed' || rules === 'failed' ? { state: 'Passed', status: 'completed' as const } : { state: 'Not checked', status: 'inconclusive' as const }),
    },
    {
      title: '2 · Read-only session',
      text:
        result.readOnlySession === 'not_offered'
          ? 'This database has no read-only session, so the first and the third layer are the protection. The query still runs with a time limit and a row limit.'
          : 'A query that passes still runs in a session the database itself holds read-only, with a time limit and a row limit.',
      ...session,
    },
    {
      title: '3 · Read-only login',
      text: `The connection's login should have read permission only. ${loginFinding}`,
      ...login,
    },
  ];
}
