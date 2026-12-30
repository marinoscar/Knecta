import { Logger } from '@nestjs/common';
import { SourceChoiceService } from '../../sources/source-choice';
import { DATASET_QUERY_TEST_RATE_LIMIT, DatasetQueryTestService } from '../dataset-query-test.service';
import { asAdmin } from '../../../../test/helpers/people';

const MODEL = '7b0e9a34-3f5f-4f7e-9d4e-3a2f7d0c1a11';
const USER = 'user-1';
const CONNECTION = 'connection-1';
/** A literal of the query and a value of a row: neither may reach a log line or an audit row. */
const QUERY_MARKER = 'query_marker_7f3a';
const ROW_MARKER = 'row_marker_91c2';

const PREFIX = 'SELECT * FROM (\n';
const GOOD_SQL = `SELECT c.customer_id, c.email, c.segment\nFROM public.customers c\nWHERE c.note <> '${QUERY_MARKER}'`;

const source = { key: 'shop-warehouse', connectionId: CONNECTION, connectionName: 'Shop', dbType: 'postgresql', databaseName: 'shop' };

interface Options {
  queryDatasets?: Record<string, unknown>;
  sources?: (typeof source)[];
  dbType?: string;
}

function harness(options: Options = {}) {
  const auditRows: unknown[] = [];
  const prisma = {
    semanticModel: { findUnique: jest.fn(async () => ({ id: MODEL, model: { semantic_model: [{ name: 'shop', datasets: [] }] } })) },
    auditEvent: { create: jest.fn(async (args: { data: unknown }) => void auditRows.push(args.data)) },
  };
  const session = {
    readOnlySession: true as boolean | undefined,
    describe: jest.fn(async (_sql: string) => [
      { name: 'customer_id', dataType: 'integer', fromTable: { schema: 'public', table: 'customers' } },
      { name: 'email', dataType: 'character varying', fromTable: { schema: 'public', table: 'customers' } },
      { name: 'segment', dataType: 'text' },
    ]) as jest.Mock | undefined,
    query: jest.fn(async (sql: string, _maxRows: number) =>
      sql.startsWith('SELECT COUNT(*)')
        ? { columns: ['n'], rows: [['1284']], rowCount: 1, truncated: false }
        : {
            columns: ['customer_id', 'email', 'segment'],
            rows: [
              [1042, 'ana.perez@example.com', ROW_MARKER],
              [1043, 'luis.gomez@example.com', 'Luis Gómez'],
            ],
            rowCount: 2,
            truncated: true,
          },
    ),
    validate: jest.fn(),
    isAlive: jest.fn(),
    close: jest.fn(async () => undefined),
  };
  const discovery = {
    listTableAccess: jest.fn(async (_c: string, _d: string, tables: { schema: string; table: string }[]) =>
      tables.filter((t) => t.table === 'customers').map((t) => ({ schema: t.schema, table: t.table, readable: true, unreadableColumns: [] })),
    ) as jest.Mock,
    listTables: jest.fn(async () => ({ data: [{ name: 'customers' }, { name: 'orders' }] })),
    listColumns: jest.fn(async () => ({ data: [{ name: 'customer_id' }, { name: 'email' }, { name: 'segment' }] })),
    canWriteTables: jest.fn(async (): Promise<boolean | null> => false),
    openReadOnlySession: jest.fn(async (): Promise<typeof session> => session),
  };
  const sources = { sourcesOf: jest.fn(async () => options.sources ?? [{ ...source, dbType: options.dbType ?? 'postgresql' }]) };
  const settings = {
    getSettings: jest.fn(async () => ({ semanticModel: { queryDatasets: options.queryDatasets ?? {} }, dataAgent: {} })),
  };
  const service = new DatasetQueryTestService(prisma as any, discovery as any, sources as any, settings as any, new SourceChoiceService(prisma as any, {} as never));
  const driverCalls = () =>
    discovery.listTableAccess.mock.calls.length +
    discovery.listTables.mock.calls.length +
    discovery.listColumns.mock.calls.length +
    discovery.canWriteTables.mock.calls.length +
    discovery.openReadOnlySession.mock.calls.length;
  return { service, prisma, discovery, session, sources, settings, auditRows, driverCalls };
}

const outcomes = (response: { checks: { name: string; outcome: string }[] }) => Object.fromEntries(response.checks.map((c) => [c.name, c.outcome]));

describe('DatasetQueryTestService (#669)', () => {
  let logged: unknown[];

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });

  afterEach(() => jest.restoreAllMocks());

  describe('a query the rules refuse', () => {
    const refused: [string, string, string][] = [
      ['a DELETE', 'DELETE FROM public.customers', 'writes_data'],
      ['an UPDATE', "UPDATE public.customers SET segment = 'x'", 'writes_data'],
      ['two statements', 'SELECT 1 AS a FROM public.customers; SELECT 2 AS b FROM public.customers', 'multiple_statements'],
      ['a data-modifying CTE', 'WITH gone AS (DELETE FROM public.customers RETURNING customer_id) SELECT customer_id FROM gone', 'writes_data'],
    ];

    it.each(refused)('answers blocked for %s and makes no driver call', async (_name, sql, code) => {
      const h = harness();
      const response = await h.service.test(MODEL, { sql }, asAdmin(USER));

      expect(response.status).toBe('blocked');
      expect(response.checks[0]).toMatchObject({ name: 'read_only', outcome: 'failed' });
      expect(response.problems.map((p) => p.code)).toContain(code);
      expect(outcomes(response)).toMatchObject({ tables_exist: 'not_run', runs: 'not_run', column_names: 'not_run' });
      expect(response.rows).toEqual([]);
      expect(response.readOnlyLogin).toBe('unknown');
      expect(response.readOnlySession).toBe('not_checked');
      expect(h.driverCalls()).toBe(0);
      expect(h.session.query).not.toHaveBeenCalled();
      expect(h.session.describe).not.toHaveBeenCalled();
    });

    it('answers failed, not blocked, for a table without a schema, and still opens no connection', async () => {
      const h = harness();
      const response = await h.service.test(MODEL, { sql: 'SELECT customer_id FROM customers' }, asAdmin(USER));

      expect(response.status).toBe('failed');
      expect(outcomes(response)).toEqual({ read_only: 'passed', tables_exist: 'failed', runs: 'not_run', column_names: 'not_run' });
      expect(response.problems).toEqual([expect.objectContaining({ code: 'unknown_table', table: 'customers' })]);
      expect(h.driverCalls()).toBe(0);
    });
  });

  describe('a query that passes', () => {
    it('returns columns with data types, the first rows, the row count and the duration', async () => {
      const h = harness();
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.status).toBe('passed');
      expect(response.checks).toEqual([
        { name: 'read_only', outcome: 'passed' },
        { name: 'tables_exist', outcome: 'passed' },
        { name: 'runs', outcome: 'passed' },
        { name: 'column_names', outcome: 'passed' },
      ]);
      expect(response.problems).toEqual([]);
      expect(response.columns).toEqual([
        { name: 'customer_id', dataType: 'integer', fromTable: 'shop.public.customers' },
        { name: 'email', dataType: 'character varying', fromTable: 'shop.public.customers', hidden: true },
        { name: 'segment', dataType: 'text' },
      ]);
      expect(response.reads).toEqual([{ sourceKey: 'shop-warehouse', database: 'shop', schema: 'public', table: 'customers' }]);
      expect(response.rowCount).toBe(1284);
      expect(response.rowCountReason).toBeNull();
      expect(response.truncated).toBe(true);
      expect(typeof response.durationMs).toBe('number');
      expect(response.readOnlyLogin).toBe(true);
      expect(response.readOnlySession).toBe('in_place');
    });

    it('hides every value of a column that matches a deny pattern, email included', async () => {
      const h = harness();
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.rows).toEqual([
        [1042, '[hidden]', ROW_MARKER],
        [1043, '[hidden]', 'Luis Gómez'],
      ]);
      expect(JSON.stringify(response)).not.toContain('example.com');
    });

    it('runs every statement in one session of its own, with the limits of the settings, and closes it', async () => {
      const h = harness({ queryDatasets: { testRowLimit: 7, testTimeoutSeconds: 45 } });
      await h.service.test(MODEL, { sql: `${GOOD_SQL} ;` }, asAdmin(USER));

      expect(h.discovery.openReadOnlySession).toHaveBeenCalledTimes(1);
      expect(h.discovery.openReadOnlySession).toHaveBeenCalledWith(CONNECTION, 'shop', { statementTimeoutMs: 45_000 });
      expect(h.session.describe).toHaveBeenCalledWith(`${PREFIX}${GOOD_SQL}\n) AS q LIMIT 0`);
      expect(h.session.query).toHaveBeenNthCalledWith(1, `${PREFIX}${GOOD_SQL}\n) AS q LIMIT 8`, 7);
      expect(h.session.query).toHaveBeenNthCalledWith(2, `SELECT COUNT(*) AS n FROM (\n${GOOD_SQL}\n) AS q`, 1);
      expect(h.session.close).toHaveBeenCalledTimes(1);
    });

    it('says a login that may write the tables is not read-only, and unknown where the engine cannot tell', async () => {
      const writes = harness();
      writes.discovery.canWriteTables.mockResolvedValue(true);
      expect((await writes.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).readOnlyLogin).toBe(false);

      const silent = harness();
      silent.discovery.canWriteTables.mockResolvedValue(null);
      expect((await silent.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).readOnlyLogin).toBe('unknown');

      const down = harness();
      down.discovery.canWriteTables.mockRejectedValue(new Error('connection terminated'));
      expect((await down.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).readOnlyLogin).toBe('unknown');
    });

    it('keeps the answer and gives no count when the count does not finish', async () => {
      const h = harness();
      const rows = h.session.query.getMockImplementation()!;
      h.session.query.mockImplementation(async (sql: string, maxRows: number) => {
        if (sql.startsWith('SELECT COUNT(*)')) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        return rows(sql, maxRows);
      });
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.status).toBe('passed');
      expect(response.rowCount).toBeNull();
      expect(response.rowCountReason).toBe('timeout');
      expect(response.rows).toHaveLength(2);
    });

    it('passes on an engine without a read-only session and reports that layer as it is (Snowflake)', async () => {
      const h = harness({ dbType: 'snowflake' });
      h.session.readOnlySession = undefined;
      h.discovery.listTableAccess.mockResolvedValue(null);
      h.discovery.canWriteTables.mockResolvedValue(null);
      const response = await h.service.test(MODEL, { sql: 'SELECT c.customer_id FROM PUBLIC.CUSTOMERS c' }, asAdmin(USER));

      expect(response.status).toBe('passed');
      expect(response.readOnlySession).toBe('not_offered');
      expect(response.readOnlyLogin).toBe('unknown');
      // The listing decides whether the tables exist, without letter case
      expect(h.discovery.listTables).toHaveBeenCalledWith(CONNECTION, 'shop', 'PUBLIC');
    });
  });

  describe('a query that fails', () => {
    it('answers failed for a table the catalog lacks, with the nearest name, and runs nothing', async () => {
      const h = harness();
      const response = await h.service.test(MODEL, { sql: 'SELECT c.customer_id FROM public.custmers c' }, asAdmin(USER));

      expect(response.status).toBe('failed');
      expect(outcomes(response)).toEqual({ read_only: 'passed', tables_exist: 'failed', runs: 'not_run', column_names: 'not_run' });
      expect(response.problems).toEqual([{ code: 'unknown_table', table: 'public.custmers', suggestion: 'public.customers' }]);
      expect(h.discovery.openReadOnlySession).not.toHaveBeenCalled();
    });

    it('answers failed for an unknown column, with the line and a name suggestion', async () => {
      const h = harness();
      const sql = 'SELECT c.customer_id,\n       c.emial\nFROM public.customers c';
      h.session.describe!.mockImplementation(async (sent: string) => {
        throw Object.assign(new Error('column c.emial does not exist'), { code: '42703', position: String(sent.indexOf('c.emial') + 1) });
      });
      const response = await h.service.test(MODEL, { sql }, asAdmin(USER));

      expect(response.status).toBe('failed');
      expect(outcomes(response)).toEqual({ read_only: 'passed', tables_exist: 'passed', runs: 'failed', column_names: 'not_run' });
      expect(response.checks[2].code).toBe('unknown_column');
      expect(response.problems).toEqual([{ code: 'unknown_column', line: 2, column: 8, columnName: 'emial', suggestion: 'email' }]);
      expect(response.rows).toEqual([]);
      expect(h.session.query).not.toHaveBeenCalled();
      expect(h.session.close).toHaveBeenCalledTimes(1);
    });

    it('answers failed for a column name used twice, and reads no row', async () => {
      const h = harness();
      h.session.describe!.mockResolvedValue([
        { name: 'customer_id', dataType: 'integer' },
        { name: 'customer_id', dataType: 'integer' },
      ]);
      const response = await h.service.test(MODEL, { sql: 'SELECT c.customer_id, c.customer_id FROM public.customers c' }, asAdmin(USER));

      expect(response.status).toBe('failed');
      expect(outcomes(response)).toMatchObject({ runs: 'passed', column_names: 'failed' });
      expect(response.problems).toEqual([{ code: 'duplicate_column', columnName: 'customer_id' }]);
      expect(response.columns).toHaveLength(2);
      expect(h.session.query).not.toHaveBeenCalled();
    });

    it('answers blocked when the read-only session of the database refuses a write', async () => {
      const h = harness();
      h.session.query.mockRejectedValue(Object.assign(new Error('cannot execute nextval() in a read-only transaction'), { code: '25006' }));
      const response = await h.service.test(MODEL, { sql: 'SELECT c.customer_id FROM public.customers c' }, asAdmin(USER));

      expect(response.status).toBe('blocked');
      expect(response.checks[0]).toEqual({ name: 'read_only', outcome: 'failed', code: 'write_refused' });
      expect(response.problems).toEqual([{ code: 'write_refused' }]);
      expect(response.rows).toEqual([]);
    });

    it('returns a code for any other error of the database, never its text', async () => {
      const h = harness();
      h.session.query.mockRejectedValue(Object.assign(new Error(`invalid input syntax for type integer: "${ROW_MARKER}"`), { code: '22P02' }));
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.status).toBe('failed');
      expect(response.problems).toEqual([{ code: 'query_failed', engineCode: '22P02' }]);
      expect(JSON.stringify(response)).not.toContain(ROW_MARKER);
    });
  });

  describe('a check that cannot run', () => {
    it('answers inconclusive, not failed and not passed, when the connection is down', async () => {
      const h = harness();
      h.discovery.listTableAccess.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' }));
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.status).toBe('inconclusive');
      expect(response.checks).toEqual([
        { name: 'read_only', outcome: 'passed' },
        { name: 'tables_exist', outcome: 'inconclusive', code: 'connection_unavailable' },
        { name: 'runs', outcome: 'not_run' },
        { name: 'column_names', outcome: 'not_run' },
      ]);
      expect(response.problems).toEqual([]);
      expect(response.readOnlyLogin).toBe('unknown');
      expect(response.readOnlySession).toBe('not_checked');
    });

    it('answers inconclusive when no session opens, whatever the error says', async () => {
      const h = harness();
      h.discovery.openReadOnlySession.mockRejectedValue(new Error('something nobody expected'));
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.status).toBe('inconclusive');
      expect(outcomes(response)).toEqual({ read_only: 'passed', tables_exist: 'passed', runs: 'inconclusive', column_names: 'not_run' });
    });

    it.each([
      ['the time limit', { code: '57014', message: 'canceling statement due to statement timeout' }, 'timeout'],
      ['a missing permission', { code: '42501', message: 'permission denied for table customers' }, 'permission_denied'],
      ['a lost connection', { code: 'ECONNRESET', message: 'read ECONNRESET' }, 'connection_unavailable'],
    ])('answers inconclusive for %s during the run', async (_name, error, code) => {
      const h = harness();
      h.session.query.mockRejectedValue(Object.assign(new Error(error.message), { code: error.code }));
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.status).toBe('inconclusive');
      expect(response.checks[2]).toEqual({ name: 'runs', outcome: 'inconclusive', code });
      expect(response.rows).toEqual([]);
      expect(h.session.close).toHaveBeenCalledTimes(1);
    });

    it('never passes the column names on an engine that gives no column metadata and no row', async () => {
      const h = harness();
      h.session.describe = undefined;
      h.session.query.mockResolvedValue({ columns: [], rows: [], rowCount: 0, truncated: false });
      const response = await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER));

      expect(response.status).toBe('inconclusive');
      expect(response.checks[3]).toEqual({ name: 'column_names', outcome: 'inconclusive', code: 'columns_unknown' });
    });
  });

  describe('privacy', () => {
    const scenarios: [string, (h: ReturnType<typeof harness>) => void, string][] = [
      ['a passing query', () => undefined, GOOD_SQL],
      ['a blocked query', () => undefined, `DELETE FROM public.customers WHERE note = '${QUERY_MARKER}'`],
      [
        'a failing query',
        (h) => h.session.query.mockRejectedValue(Object.assign(new Error(`invalid input: "${ROW_MARKER}" in ${QUERY_MARKER}`), { code: '22P02' })),
        GOOD_SQL,
      ],
      ['a connection that is down', (h) => h.discovery.openReadOnlySession.mockRejectedValue(new Error(`connect failed ${QUERY_MARKER} ${ROW_MARKER}`)), GOOD_SQL],
    ];

    it.each(scenarios)('keeps the query text and the row values out of the log and the audit row for %s', async (_name, arrange, sql) => {
      const h = harness();
      arrange(h);
      const response = await h.service.test(MODEL, { sql }, asAdmin(USER));

      const written = JSON.stringify({ logged, audit: h.auditRows });
      for (const secret of [QUERY_MARKER, ROW_MARKER, 'example.com', 'customer_id', 'SELECT', 'DELETE']) expect(written).not.toContain(secret);
      expect(logged.length).toBeGreaterThan(0);
      expect(h.auditRows).toEqual([
        {
          actorUserId: USER,
          action: 'semantic_model.dataset_query_tested',
          targetType: 'semantic_model',
          targetId: MODEL,
          meta: {
            sourceKeys: ['shop-warehouse'],
            status: response.status,
            columnCount: response.columns.length,
            rowCount: response.rowCount,
            durationMs: response.durationMs,
          },
        },
      ]);
    });

    it('still answers when the audit row cannot be written', async () => {
      const h = harness();
      h.prisma.auditEvent.create.mockRejectedValue(new Error('database is down'));
      expect((await h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).status).toBe('passed');
    });
  });

  describe('refusals before any work', () => {
    it('answers 403 QUERY_DATASETS_DISABLED when the setting is off', async () => {
      const h = harness({ queryDatasets: { enabled: false } });
      await expect(h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).rejects.toMatchObject({
        status: 403,
        response: { code: 'QUERY_DATASETS_DISABLED' },
      });
      expect(h.prisma.semanticModel.findUnique).not.toHaveBeenCalled();
      expect(h.driverCalls()).toBe(0);
      expect(h.auditRows).toEqual([]);
    });

    it('answers 422 QUERY_TOO_LONG over the setting, without the text', async () => {
      const h = harness({ queryDatasets: { maxQueryLength: 1000 } });
      const sql = `SELECT c.customer_id FROM public.customers c WHERE c.note = '${QUERY_MARKER.repeat(80)}'`;
      const error = await h.service.test(MODEL, { sql }, asAdmin(USER)).catch((e) => e);
      expect(error).toMatchObject({ status: 422, response: { code: 'QUERY_TOO_LONG' } });
      expect(JSON.stringify(error.response)).not.toContain(QUERY_MARKER);
      expect(h.driverCalls()).toBe(0);
    });

    it('answers 404 for a model that does not exist', async () => {
      const h = harness();
      h.prisma.semanticModel.findUnique.mockResolvedValue(null as any);
      await expect(h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).rejects.toMatchObject({ status: 404 });
    });

    it('a query written for one source does not pass the rules of a query over several (#676), and nothing is sent', async () => {
      const h = harness({ sources: [source, { ...source, key: 'crm' }] });
      const res = await h.service.test(MODEL, { sql: GOOD_SQL, sourceKeys: ['shop-warehouse', 'crm'] }, asAdmin(USER));
      // Each table of such a query is written with its source in front; the run is in dataset-query-test.cross-source.spec.ts
      expect(res.status).toBe('failed');
      expect(res.problems[0]).toMatchObject({ code: 'unknown_table', reason: 'source_missing' });
      expect(h.driverCalls()).toBe(0);
    });

    it('answers 422 SOURCE_REQUIRED when the model has several sources and none is named', async () => {
      const h = harness({ sources: [source, { ...source, key: 'crm' }] });
      await expect(h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).rejects.toMatchObject({ status: 422, response: { code: 'SOURCE_REQUIRED' } });
      const named = await h.service.test(MODEL, { sql: GOOD_SQL, sourceKeys: ['shop-warehouse'] }, asAdmin(USER));
      expect(named.status).toBe('passed');
    });

    it('answers 422 SOURCE_NOT_FOUND for a key the model lacks', async () => {
      const h = harness();
      await expect(h.service.test(MODEL, { sql: GOOD_SQL, sourceKeys: ['nope'] }, asAdmin(USER))).rejects.toMatchObject({
        status: 422,
        response: { code: 'SOURCE_NOT_FOUND' },
      });
    });

    it('answers 422 SOURCE_NOT_DISCOVERABLE for an engine without a catalog', async () => {
      const h = harness({ dbType: 'mysql' });
      await expect(h.service.test(MODEL, { sql: GOOD_SQL }, asAdmin(USER))).rejects.toMatchObject({ status: 422, response: { code: 'SOURCE_NOT_DISCOVERABLE' } });
      expect(h.driverCalls()).toBe(0);
    });
  });

  describe('rate limit', () => {
    it('answers 429 RATE_LIMITED over 20 tests per user and minute', async () => {
      const { service } = harness();
      for (let i = 0; i < DATASET_QUERY_TEST_RATE_LIMIT; i += 1) await service.checkRateLimit(USER);

      let error: any;
      try {
        await service.checkRateLimit(USER);
      } catch (e) {
        error = e;
      }
      expect(DATASET_QUERY_TEST_RATE_LIMIT).toBe(20);
      expect(error.getStatus()).toBe(429);
      expect(error.getResponse()).toMatchObject({ code: 'RATE_LIMITED', details: { retryAfterSeconds: expect.any(Number) } });
      await expect(service.checkRateLimit('someone-else')).resolves.toBeUndefined();
    });
  });
});
