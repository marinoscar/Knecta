/**
 * #669 against a real PostgreSQL: the test of a dataset query end to end,
 * through the real discovery service and driver. It proves what a mock
 * cannot: the read-only session refuses a write that the rules let through
 * (a function that inserts), the column types and tables PostgreSQL reports,
 * the place of an error in the query, the time limit, and the read-only login.
 *
 * Opt-in: runs only when DATASET_QUERY_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The login must be allowed to create roles. The test
 * creates and drops its own schema and role.
 *   DATASET_QUERY_IT_DATABASE=qds669 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js dataset-query-test.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { asAdmin } from './helpers/people';

const database = process.env.DATASET_QUERY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const SCHEMA = 'qds669_fixture';
const ROLE = 'qds669_reader';
const ROLE_PASSWORD = randomUUID();
const MODEL = randomUUID();
const USER = randomUUID();
/** A value of a row and a literal of a query: neither may reach a log line or an audit row. */
const ROW_MARKER = 'row_marker_5d1e';
const QUERY_MARKER = 'query_marker_a2c4';

const DROP = `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
    EXECUTE 'DROP OWNED BY ${ROLE}'; EXECUTE 'DROP ROLE ${ROLE}';
  END IF;
END $$;`;

const SETUP = `
  CREATE SCHEMA ${SCHEMA};
  CREATE TABLE ${SCHEMA}.customers (customer_id int PRIMARY KEY, email varchar(200), segment text, joined date, spent numeric(12, 2));
  INSERT INTO ${SCHEMA}.customers
    SELECT i, 'person' || i || '@example.com', CASE WHEN i = 1 THEN '${ROW_MARKER}' ELSE 'retail' END, DATE '2026-01-01' + i, i * 1.5
    FROM generate_series(1, 120) AS i;
  CREATE TABLE ${SCHEMA}.orders (order_id int PRIMARY KEY, customer_id int, total numeric(12, 2));
  INSERT INTO ${SCHEMA}.orders SELECT i, (i % 120) + 1, i FROM generate_series(1, 300) AS i;
  CREATE TABLE ${SCHEMA}.secret (id int);
  CREATE TABLE ${SCHEMA}.audit_trail (note text);
  CREATE FUNCTION ${SCHEMA}.leave_a_trace() RETURNS int LANGUAGE plpgsql AS
    $f$ BEGIN INSERT INTO ${SCHEMA}.audit_trail VALUES ('written'); RETURN 1; END $f$;
  CREATE SEQUENCE ${SCHEMA}.ticket;
  CREATE FUNCTION ${SCHEMA}.take_a_ticket() RETURNS bigint LANGUAGE sql AS $f$ SELECT nextval('${SCHEMA}.ticket') $f$;
  CREATE FUNCTION ${SCHEMA}.make_a_table() RETURNS int LANGUAGE plpgsql AS
    $f$ BEGIN CREATE TABLE ${SCHEMA}.made (id int); RETURN 1; END $f$;
  CREATE FUNCTION ${SCHEMA}.unlock_and_write() RETURNS int LANGUAGE plpgsql AS
    $f$ BEGIN
      PERFORM set_config('transaction_read_only', 'off', true);
      INSERT INTO ${SCHEMA}.audit_trail VALUES ('written');
      RETURN 1;
    END $f$;
  CREATE FUNCTION ${SCHEMA}.unlock_the_session() RETURNS int LANGUAGE plpgsql AS
    $f$ BEGIN PERFORM set_config('default_transaction_read_only', 'off', false); RETURN 1; END $f$;
  CREATE TABLE ${SCHEMA}.notes (note_id int PRIMARY KEY, body text);
  INSERT INTO ${SCHEMA}.notes VALUES (1, 'column note_id does not exist');
  CREATE TABLE ${SCHEMA}.people (person_id int PRIMARY KEY, "E-Mail" text, "Full Name" text, "full.name" text, EMAIL text, "Order Status" text);
  INSERT INTO ${SCHEMA}.people VALUES (1, 'pii-1', 'pii-2', 'pii-3', 'pii-4', 'open');
  CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}';
  GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE};
  GRANT SELECT ON ${SCHEMA}.customers, ${SCHEMA}.orders, ${SCHEMA}.people TO ${ROLE};
`;

async function admin<T = unknown>(text: string): Promise<T[]> {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    return (await client.query(text)).rows as T[];
  } finally {
    await client.end();
  }
}

describeIfDb('The test of a dataset query (PostgreSQL integration, #669)', () => {
  jest.setTimeout(120_000);

  let logged: unknown[];
  let auditRows: { meta: Record<string, unknown> }[];

  /** The service over the real discovery service and driver; only the Knecta database is stubbed. */
  function serviceFor(login: 'owner' | 'reader' | 'unreachable', queryDatasets: Record<string, unknown> = {}) {
    const connection = {
      id: randomUUID(),
      name: 'it',
      dbType: 'postgresql',
      host: pg.host,
      port: login === 'unreachable' ? 1 : pg.port,
      databaseName: database,
      username: login === 'reader' ? ROLE : pg.user,
      encryptedCredential: encrypt(login === 'reader' ? ROLE_PASSWORD : pg.password, getEncryptionKey()),
      useSsl: false,
      options: null,
      updatedAt: new Date(),
    };
    const prisma = {
      dataConnection: { findUnique: async () => connection },
      semanticModel: { findUnique: async () => ({ id: MODEL, model: { semantic_model: [{ name: 'shop', datasets: [] }] } }) },
      auditEvent: { create: async (args: { data: { meta: Record<string, unknown> } }) => void auditRows.push(args.data) },
    };
    const discovery = new DiscoveryService(prisma as any);
    const sources = {
      sourcesOf: async () => [{ key: 'shop', connectionId: connection.id, connectionName: 'it', dbType: 'postgresql', databaseName: database! }],
    };
    const settings = { getSettings: async () => ({ semanticModel: { queryDatasets }, dataAgent: {} }) };
    const service = new DatasetQueryTestService(prisma as any, discovery, sources as any, settings as any, new SourceChoiceService(prisma as any, {} as never));
    return { service, discovery };
  }

  const outcomes = (response: { checks: { name: string; outcome: string }[] }) => Object.fromEntries(response.checks.map((c) => [c.name, c.outcome]));
  const traces = async () => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.audit_trail`))[0].n);

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await admin(DROP);
    await admin(SETUP);
  });

  afterAll(async () => {
    await admin(DROP);
  });

  beforeEach(() => {
    logged = [];
    auditRows = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('returns the columns with data types and their table, at most testRowLimit rows, the row count and the duration', async () => {
    const { service } = serviceFor('reader', { testRowLimit: 10 });
    const sql = `SELECT c.customer_id, c.email, c.segment, c.joined, c.spent, c.spent * 2 AS doubled, o.total AS order_total
FROM ${SCHEMA}.customers c
JOIN ${SCHEMA}.orders o ON o.customer_id = c.customer_id
WHERE c.segment <> '${QUERY_MARKER}'
ORDER BY c.customer_id, o.order_id;`;
    const response = await service.test(MODEL, { sql }, asAdmin(USER));

    expect(response.status).toBe('passed');
    expect(outcomes(response)).toEqual({ read_only: 'passed', tables_exist: 'passed', runs: 'passed', column_names: 'passed' });
    const customers = `${database}.${SCHEMA}.customers`;
    expect(response.columns).toEqual([
      { name: 'customer_id', dataType: 'integer', fromTable: customers },
      { name: 'email', dataType: 'character varying', fromTable: customers, hidden: true },
      { name: 'segment', dataType: 'text', fromTable: customers },
      { name: 'joined', dataType: 'date', fromTable: customers },
      { name: 'spent', dataType: 'numeric', fromTable: customers },
      { name: 'doubled', dataType: 'numeric' },
      { name: 'order_total', dataType: 'numeric', fromTable: `${database}.${SCHEMA}.orders` },
    ]);
    expect(response.reads).toEqual([
      { sourceKey: 'shop', database, schema: SCHEMA, table: 'customers' },
      { sourceKey: 'shop', database, schema: SCHEMA, table: 'orders' },
    ]);
    expect(response.rows).toHaveLength(10);
    expect(response.rows.every((row) => row[1] === '[hidden]')).toBe(true);
    expect(response.rows[0][0]).toBe(1);
    expect(response.rowCount).toBe(300);
    expect(response.truncated).toBe(true);
    expect(response.durationMs).toBeGreaterThanOrEqual(0);
    expect(response.readOnlyLogin).toBe(true);
    expect(response.readOnlySession).toBe('in_place');
    expect(() => JSON.stringify(response)).not.toThrow();

    // The rows went to the caller only
    expect(JSON.stringify(response.rows)).toContain(ROW_MARKER);
    const written = JSON.stringify({ logged, auditRows });
    for (const secret of [ROW_MARKER, QUERY_MARKER, 'example.com', 'SELECT c.']) expect(written).not.toContain(secret);
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].meta).toEqual({ sourceKeys: ['shop'], status: 'passed', columnCount: 7, rowCount: 300, durationMs: response.durationMs });
  });

  it('hides columns named with a hyphen, a space or a dot, also renamed or computed (#738)', async () => {
    const { service } = serviceFor('reader');
    const sql = `SELECT person_id, "E-Mail", "Full Name", "full.name", EMAIL AS "EMAIL", "E-Mail" AS a, upper(p."Full Name") AS b, "Order Status" FROM ${SCHEMA}.people p`;
    const response = await service.test(MODEL, { sql }, asAdmin(USER));

    expect(response.status).toBe('passed');
    expect(response.columns.filter((c) => c.hidden).map((c) => c.name)).toEqual(['E-Mail', 'Full Name', 'full.name', 'EMAIL', 'a', 'b']);
    expect(response.rows).toEqual([[1, '[hidden]', '[hidden]', '[hidden]', '[hidden]', '[hidden]', '[hidden]', 'open']]);
    expect(JSON.stringify({ response, logged, auditRows })).not.toMatch(/pii-/i);
  });

  it('says a login that may change the tables is not read-only', async () => {
    const { service } = serviceFor('owner');
    const response = await service.test(MODEL, { sql: `SELECT customer_id FROM ${SCHEMA}.customers` }, asAdmin(USER));
    expect(response.status).toBe('passed');
    expect(response.readOnlyLogin).toBe(false);
    expect(response.truncated).toBe(true);
    expect(response.rows).toHaveLength(50);
    expect(response.rowCount).toBe(120);
  });

  it('refuses in the read-only session a query that passes the rules but writes through a function', async () => {
    // The owner may insert: only the read-only transaction stands in the way
    const { service } = serviceFor('owner');
    const before = await traces();
    const response = await service.test(MODEL, { sql: `SELECT ${SCHEMA}.leave_a_trace() AS written, customer_id FROM ${SCHEMA}.customers` }, asAdmin(USER));

    expect(response.status).toBe('blocked');
    expect(response.checks[0]).toEqual({ name: 'read_only', outcome: 'failed', code: 'write_refused' });
    expect(response.checks[2]).toEqual({ name: 'runs', outcome: 'failed', code: 'write_refused' });
    expect(response.problems.map((p) => p.code)).toEqual(['write_refused']);
    expect(response.rows).toEqual([]);
    expect(response.readOnlySession).toBe('in_place');
    expect(await traces()).toBe(before);
  });

  it.each([
    ['a DELETE', `DELETE FROM ${SCHEMA}.customers`],
    ['an UPDATE', `UPDATE ${SCHEMA}.customers SET segment = 'x'`],
    ['two statements', `SELECT customer_id FROM ${SCHEMA}.customers; DELETE FROM ${SCHEMA}.customers`],
    ['a data-modifying CTE', `WITH gone AS (DELETE FROM ${SCHEMA}.customers RETURNING customer_id) SELECT customer_id FROM gone`],
  ])('answers blocked for %s without opening a connection', async (_name, sql) => {
    const { service, discovery } = serviceFor('owner');
    const opened = [
      jest.spyOn(discovery, 'openReadOnlySession'),
      jest.spyOn(discovery, 'listTableAccess'),
      jest.spyOn(discovery, 'listTables'),
      jest.spyOn(discovery, 'canWriteTables'),
    ];
    const response = await service.test(MODEL, { sql }, asAdmin(USER));

    expect(response.status).toBe('blocked');
    expect(response.checks[0].outcome).toBe('failed');
    for (const spy of opened) expect(spy).not.toHaveBeenCalled();
    expect(Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.customers`))[0].n)).toBe(120);
  });

  it('answers failed for an unknown column, with its line and a name suggestion', async () => {
    const { service } = serviceFor('reader');
    const sql = `SELECT c.customer_id,\n       c.emial\nFROM ${SCHEMA}.customers c`;
    const response = await service.test(MODEL, { sql }, asAdmin(USER));

    expect(response.status).toBe('failed');
    expect(outcomes(response)).toEqual({ read_only: 'passed', tables_exist: 'passed', runs: 'failed', column_names: 'not_run' });
    expect(response.problems).toEqual([{ code: 'unknown_column', line: 2, column: 8, columnName: 'emial', suggestion: 'email' }]);
    expect(response.rows).toEqual([]);
  });

  it('answers failed for a table the catalog lacks, with the nearest name', async () => {
    const { service } = serviceFor('reader');
    const response = await service.test(MODEL, { sql: `SELECT customer_id FROM ${SCHEMA}.custmers` }, asAdmin(USER));

    expect(response.status).toBe('failed');
    expect(outcomes(response)).toEqual({ read_only: 'passed', tables_exist: 'failed', runs: 'not_run', column_names: 'not_run' });
    expect(response.problems).toEqual([{ code: 'unknown_table', table: `${SCHEMA}.custmers`, suggestion: `${SCHEMA}.customers` }]);
  });

  it('answers failed for a column name used twice and for a column without a name', async () => {
    const { service } = serviceFor('reader');
    const twice = await service.test(MODEL, { sql: `SELECT c.customer_id, o.customer_id FROM ${SCHEMA}.customers c JOIN ${SCHEMA}.orders o ON o.customer_id = c.customer_id` }, asAdmin(USER));
    expect(twice.status).toBe('failed');
    expect(twice.problems).toEqual([{ code: 'duplicate_column', columnName: 'customer_id' }]);
    expect(twice.rows).toEqual([]);

    const unnamed = await service.test(MODEL, { sql: `SELECT customer_id, spent * 2 FROM ${SCHEMA}.customers` }, asAdmin(USER));
    expect(unnamed.status).toBe('failed');
    expect(unnamed.problems).toEqual([{ code: 'unnamed_column' }]);
  });

  it('returns a code for an error in the data, never the text of the database', async () => {
    const { service } = serviceFor('reader');
    const response = await service.test(MODEL, { sql: `SELECT customer_id, segment::int AS n FROM ${SCHEMA}.customers ORDER BY customer_id` }, asAdmin(USER));

    expect(response.status).toBe('failed');
    expect(response.problems).toEqual([{ code: 'query_failed', engineCode: '22P02' }]);
    const everything = JSON.stringify({ response, logged, auditRows });
    expect(everything).not.toContain(ROW_MARKER);
    expect(everything).not.toContain('invalid input syntax');
  });

  it('answers inconclusive, not failed and not passed, when the connection is down', async () => {
    const { service } = serviceFor('unreachable');
    const response = await service.test(MODEL, { sql: `SELECT customer_id FROM ${SCHEMA}.customers` }, asAdmin(USER));

    expect(response.status).toBe('inconclusive');
    expect(response.checks[0]).toEqual({ name: 'read_only', outcome: 'passed' });
    expect(response.checks[1]).toEqual({ name: 'tables_exist', outcome: 'inconclusive', code: 'connection_unavailable' });
    expect(response.readOnlyLogin).toBe('unknown');
    expect(response.readOnlySession).toBe('not_checked');
  });

  it('answers inconclusive for a table the login may not read', async () => {
    const { service } = serviceFor('reader');
    const response = await service.test(MODEL, { sql: `SELECT id FROM ${SCHEMA}.secret` }, asAdmin(USER));

    expect(response.status).toBe('inconclusive');
    expect(outcomes(response)).toMatchObject({ tables_exist: 'passed', runs: 'inconclusive' });
    expect(response.checks[2].code).toBe('permission_denied');
  });

  it('answers inconclusive when the query does not finish within testTimeoutSeconds', async () => {
    const { service } = serviceFor('reader', { testTimeoutSeconds: 5 });
    const started = Date.now();
    const response = await service.test(
      MODEL,
      { sql: `SELECT c.customer_id FROM ${SCHEMA}.customers c, generate_series(1, 2000000000) AS g WHERE g < 0` },
      asAdmin(USER),
    );

    expect(response.status).toBe('inconclusive');
    expect(response.checks[2]).toEqual({ name: 'runs', outcome: 'inconclusive', code: 'timeout' });
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  describe('the read-only session, past what the rules can see', () => {
    const ticket = async () => (await admin<{ is_called: boolean }>(`SELECT is_called FROM ${SCHEMA}.ticket`))[0].is_called;

    it.each([
      ['takes a number from a sequence', 'take_a_ticket'],
      ['creates a table', 'make_a_table'],
    ])('refuses a function that %s', async (_name, fn) => {
      const { service } = serviceFor('owner');
      const response = await service.test(MODEL, { sql: `SELECT ${SCHEMA}.${fn}() AS n` + ` FROM ${SCHEMA}.customers` }, asAdmin(USER));

      expect(response.status).toBe('blocked');
      expect(response.problems.map((p) => p.code)).toEqual(['write_refused']);
      expect(response.rows).toEqual([]);
      expect(await ticket()).toBe(false);
      expect((await admin<{ t: string | null }>(`SELECT to_regclass('${SCHEMA}.made')::text AS t`))[0].t).toBeNull();
    });

    it.each(['nextval', 'setval'])('blocks a direct %s by rule, with no connection', async (fn) => {
      const { service, discovery } = serviceFor('owner');
      const opened = jest.spyOn(discovery, 'openReadOnlySession');
      const catalog = jest.spyOn(discovery, 'listTableAccess');
      const call = fn === 'nextval' ? `nextval('${SCHEMA}.ticket')` : `setval('${SCHEMA}.ticket', 5)`;
      const response = await service.test(MODEL, { sql: `SELECT ${call} AS n FROM ${SCHEMA}.customers` }, asAdmin(USER));

      expect(response.status).toBe('blocked');
      expect(opened).not.toHaveBeenCalled();
      expect(catalog).not.toHaveBeenCalled();
      expect(await ticket()).toBe(false);
    });

    it('writes nothing through a function that switches its transaction back to read-write', async () => {
      const { service } = serviceFor('owner');
      const before = await traces();
      const response = await service.test(MODEL, { sql: `SELECT ${SCHEMA}.unlock_and_write() AS n FROM ${SCHEMA}.customers` }, asAdmin(USER));

      expect(response.status).not.toBe('passed');
      expect(response.rows).toEqual([]);
      expect(await traces()).toBe(before);
    });

    it('stays read-only in the count after a function switched the session default off', async () => {
      const { service } = serviceFor('owner');
      const before = await traces();
      // The function runs with the rows and again with the count, each in a READ ONLY transaction of its own
      const response = await service.test(
        MODEL,
        { sql: `SELECT ${SCHEMA}.unlock_the_session() AS a, ${SCHEMA}.leave_a_trace() AS b FROM ${SCHEMA}.customers` },
        asAdmin(USER),
      );

      expect(response.status).toBe('blocked');
      expect(await traces()).toBe(before);
    });
  });

  it('returns the rows without a count when only the count passes the time limit', async () => {
    const { service } = serviceFor('reader', { testTimeoutSeconds: 5, testRowLimit: 5 });
    const c = `${SCHEMA}.customers`;
    const response = await service.test(
      MODEL,
      { sql: `SELECT a.customer_id FROM ${c} a, ${c} b, ${c} c, ${c} d, ${c} e` },
      asAdmin(USER),
    );

    expect(response.status).toBe('passed');
    expect(response.rows).toHaveLength(5);
    expect(response.rowCount).toBeNull();
    expect(response.rowCountReason).toBe('timeout');
    expect(response.truncated).toBe(true);
  });

  it('a cast failure on a stored value that reads like "column x does not exist" stays query_failed', async () => {
    const { service } = serviceFor('owner');
    const response = await service.test(MODEL, { sql: `SELECT note_id, body::int AS n FROM ${SCHEMA}.notes` }, asAdmin(USER));

    expect(response.problems).toEqual([{ code: 'query_failed', engineCode: '22P02' }]);
  });

  it('places an unknown column as the editor counts it after an emoji', async () => {
    const { service } = serviceFor('reader');
    const sql = `SELECT '\u{1F600}' AS mood, c.emial FROM ${SCHEMA}.customers c`;
    const response = await service.test(MODEL, { sql }, asAdmin(USER));

    expect(response.problems[0]).toMatchObject({ code: 'unknown_column', line: 1, column: sql.indexOf('c.emial') + 1 });
  });
});
