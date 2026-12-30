/**
 * #669, adversarial cases of the pure parts and of the service: the status
 * rule over every combination of check outcomes, masking by column name, what
 * a database message may smuggle into the answer, positions, and the ways the
 * row count can fail.
 */
import { Logger } from '@nestjs/common';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';
import {
  maskRows,
  problemOfSqlError,
  statusOf,
  type DatasetQueryCheckOutcome,
  type DatasetQueryTestCheck,
  type DatasetQueryTestStatus,
  type SentStatement,
} from '../dataset-query-test';
import { DatasetQueryTestService } from '../dataset-query-test.service';
import { asAdmin } from '../../../../test/helpers/people';

const NAMES = ['read_only', 'tables_exist', 'runs', 'column_names'] as const;
const OUTCOMES: DatasetQueryCheckOutcome[] = ['passed', 'failed', 'not_run', 'inconclusive'];

describe('statusOf over all 256 combinations of the four checks', () => {
  const combinations = OUTCOMES.flatMap((a) =>
    OUTCOMES.flatMap((b) => OUTCOMES.flatMap((c) => OUTCOMES.map((d) => [a, b, c, d] as DatasetQueryCheckOutcome[]))),
  );
  /** The rule of the design record, stated independently of the code under test. */
  const expected = (outcomes: DatasetQueryCheckOutcome[]): DatasetQueryTestStatus => {
    if (outcomes[0] === 'failed') return 'blocked';
    if (outcomes.includes('failed')) return 'failed';
    return outcomes.every((o) => o === 'passed') ? 'passed' : 'inconclusive';
  };

  it('covers every combination', () => {
    expect(combinations).toHaveLength(256);
  });

  it.each(combinations.map((c) => [c.join(', '), c] as const))('(%s)', (_label, outcomes) => {
    const checks: DatasetQueryTestCheck[] = NAMES.map((name, i) => ({ name, outcome: outcomes[i] }));
    expect(statusOf(checks)).toBe(expected(outcomes));
    // The order of the list does not matter
    expect(statusOf([...checks].reverse())).toBe(expected(outcomes));
  });
});

describe('masking by the default deny patterns', () => {
  const deny = compileDenyPatterns(DEFAULT_VALUE_INDEX_DENY_PATTERNS);
  const hidden = (name: string) => maskRows([{ name }], [['value']], deny).hidden[0];

  it.each(['email', 'EMAIL', 'Email', 'E_Mail', 'Customer Email', 'customerEMail2', 'PHONE_NUMBER', 'SSN', 'Password_Hash', 'API_KEY', 'DOB', 'FULL_NAME', 'IbAn', 'E-Mail', 'Full Name', 'full.name', 'Credit\u00a0Card'])(
    'hides %s whatever its letter case',
    (name) => expect(hidden(name)).toBe(true),
  );

  it.each(['customer_id', 'segment', 'name', 'total', 'Order Status', 'Product Name', 'net.sales'])('leaves %s', (name) => expect(hidden(name)).toBe(false));

  it('hides a null as much as a value, so a hidden column does not tell which rows are empty', () => {
    const out = maskRows([{ name: 'EMAIL' }, { name: 'n' }], [[null, null], [undefined, undefined], ['a@x.example', 1]], deny);
    expect(out.rows).toEqual([['[hidden]', null], ['[hidden]', null], ['[hidden]', 1]]);
  });

  it('hides both of two columns of the same name', () => {
    const out = maskRows([{ name: 'email' }, { name: 'Email' }], [['a@x.example', 'b@x.example']], deny);
    expect(out.rows).toEqual([['[hidden]', '[hidden]']]);
  });

  it('drops a cell for which no column was described, so it cannot pass unmasked', () => {
    expect(maskRows([{ name: 'n' }], [[1, 'a@x.example']], deny).rows).toEqual([[1]]);
  });
});

describe('what a database message may put into a problem', () => {
  const PREFIX = 'SELECT * FROM (\n';
  const statement = (sql: string): SentStatement => ({
    text: `${PREFIX}${sql}\n) AS q LIMIT 0`,
    prefixLength: PREFIX.length,
    bodyStart: 0,
    bodyLength: sql.length,
  });

  it('gives no column name, suggestion or text of a value quoted in a cast failure', () => {
    const sql = 'SELECT c.segment::int AS n FROM public.customers c';
    const error = Object.assign(new Error('invalid input syntax for type integer: "Ana Pérez, ana@x.example"'), { code: '22P02' });
    const problem = problemOfSqlError(error, { class: 'sql', engineCode: '22P02' }, sql, statement(sql));
    expect(problem).toEqual({ code: 'query_failed', engineCode: '22P02' });
  });

  it('a cast failure on a value that reads like "column x does not exist" stays query_failed', () => {
    const sql = 'SELECT c.note::int AS n, c.email FROM public.customers c';
    // The quoted text is a row value of the column `note`, not the database speaking
    const error = Object.assign(new Error('invalid input syntax for type integer: "column email does not exist"'), { code: '22P02' });
    const problem = problemOfSqlError(error, { class: 'sql', engineCode: '22P02' }, sql, statement(sql));
    expect(problem).toEqual({ code: 'query_failed', engineCode: '22P02' });
  });

  it('counts the column as the editor does when an emoji stands before the error', () => {
    const sql = "SELECT '😀' AS mood, c.emial FROM public.customers c";
    const sent = statement(sql);
    // PostgreSQL counts characters (code points) from 1; JavaScript counts UTF-16 units
    const position = [...sent.text.slice(0, sent.text.indexOf('c.emial'))].length + 1;
    const error = Object.assign(new Error('column c.emial does not exist'), { code: '42703', position: String(position) });

    const problem = problemOfSqlError(error, { class: 'sql', engineCode: '42703' }, sql, sent);

    expect(problem).toMatchObject({ line: 1, column: sql.indexOf('c.emial') + 1 });
  });
});

// ─── The service ─────────────────────────────────────────────────────────────

const source = { key: 'shop', connectionId: 'c1', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'shop' };

function harness(options: { denyPatterns?: string[] } = {}) {
  const auditRows: unknown[] = [];
  const session = {
    readOnlySession: true,
    describe: jest.fn(async () => [{ name: 'customer_id', dataType: 'integer' }, { name: 'email', dataType: 'text' }]),
    query: jest.fn(async (sql: string, _max: number) =>
      sql.startsWith('SELECT COUNT(*)')
        ? { columns: ['n'], rows: [['9']], rowCount: 1, truncated: false }
        : { columns: ['customer_id', 'email'], rows: [[1, 'a@x.example']], rowCount: 1, truncated: false },
    ),
    close: jest.fn(async () => undefined),
  };
  const discovery = {
    listTableAccess: jest.fn(async (_c: string, _d: string, tables: unknown[]) => tables),
    listTables: jest.fn(async () => ({ data: [{ name: 'customers' }] })),
    listColumns: jest.fn(async () => ({ data: [{ name: 'customer_id' }, { name: 'email' }] })),
    canWriteTables: jest.fn(async () => false),
    openReadOnlySession: jest.fn(async () => session),
  };
  const service = new DatasetQueryTestService(
    {
      semanticModel: { findUnique: async () => ({ id: 'm1', model: { semantic_model: [{ name: 'shop', datasets: [] }] } }) },
      auditEvent: { create: async (args: { data: unknown }) => void auditRows.push(args.data) },
    } as any,
    discovery as any,
    { sourcesOf: async () => [source] } as any,
    {
      getSettings: async () => ({
        semanticModel: { queryDatasets: {} },
        dataAgent: options.denyPatterns ? { valueIndex: { denyPatterns: options.denyPatterns } } : {},
      }),
    } as any,
    {} as any,
  );
  return { service, session, discovery, auditRows };
}

const SQL = 'SELECT c.customer_id, c.email FROM public.customers c';

describe('DatasetQueryTestService, adversarial (#669)', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('takes the deny patterns from dataAgent.valueIndex.denyPatterns', async () => {
    const custom = await harness({ denyPatterns: ['^customer_id$'] }).service.test('m1', { sql: SQL }, asAdmin('u1'));
    expect(custom.rows).toEqual([['[hidden]', 'a@x.example']]);
    expect(custom.columns.map((c) => c.hidden)).toEqual([true, undefined]);

    const none = await harness({ denyPatterns: [] }).service.test('m1', { sql: SQL }, asAdmin('u1'));
    expect(none.rows).toEqual([[1, 'a@x.example']]);
  });

  it.each([
    ['the server time limit', Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), 'timeout'],
    ['the PostgreSQL client time limit', new Error('Query read timeout'), 'timeout'],
    ['the DuckDB time limit', new Error('statement timeout'), 'timeout'],
    [
      'the Snowflake time limit',
      Object.assign(new Error('Statement reached its statement or warehouse timeout of 30 second(s) and was canceled.'), { code: '000630' }),
      'timeout',
    ],
    ['a lost connection', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), 'unavailable'],
    ['a division by zero', Object.assign(new Error('division by zero'), { code: '22012' }), 'unavailable'],
    ['a read-only refusal', Object.assign(new Error('cannot execute in a read-only transaction'), { code: '25006' }), 'unavailable'],
  ])('passes with no row count after %s in the count', async (_name, error, reason) => {
    const h = harness();
    const rows = h.session.query.getMockImplementation()!;
    h.session.query.mockImplementation(async (sql: string, max: number) => {
      if (sql.startsWith('SELECT COUNT(*)')) throw error;
      return rows(sql, max);
    });
    const response = await h.service.test('m1', { sql: SQL }, asAdmin('u1'));

    expect(response).toMatchObject({ status: 'passed', rowCount: null, rowCountReason: reason });
    expect(response.rows).toHaveLength(1);
    expect(h.session.close).toHaveBeenCalledTimes(1);
  });

  it('answers inconclusive, with no rows, when the zero-row run does not finish', async () => {
    const h = harness();
    h.session.describe.mockRejectedValue(new Error('Query read timeout'));
    const response = await h.service.test('m1', { sql: SQL }, asAdmin('u1'));

    expect(response.status).toBe('inconclusive');
    expect(response.checks[2]).toEqual({ name: 'runs', outcome: 'inconclusive', code: 'timeout' });
    expect(h.session.query).not.toHaveBeenCalled();
    expect(h.session.close).toHaveBeenCalledTimes(1);
  });

  it('suggests only a name of the catalog, whatever the database message hints at', async () => {
    const h = harness();
    h.session.describe.mockRejectedValue(
      Object.assign(new Error('column c.emial does not exist. Perhaps you meant "row_value_9f".'), {
        code: '42703',
        hint: 'row_value_9f',
        detail: 'row_value_9f',
      }),
    );
    const response = await h.service.test('m1', { sql: 'SELECT c.emial FROM public.customers c' }, asAdmin('u1'));

    expect(response.problems).toEqual([{ code: 'unknown_column', columnName: 'emial', suggestion: 'email' }]);
    expect(JSON.stringify(response)).not.toContain('row_value_9f');
  });
});
