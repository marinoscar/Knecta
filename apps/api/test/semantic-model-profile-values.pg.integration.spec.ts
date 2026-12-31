/**
 * #756 and #775 against a real PostgreSQL: the top values of many columns in
 * one statement, and the check of unique keys over the whole table. The real discovery service, pool and driver; only the connection
 * row is a stand-in. It checks what a mock cannot: the statement runs on text,
 * enum and uuid columns with odd names, gives the values that one statement
 * per column gives, leaves only its column out when one of them cannot be
 * read, and ends at a time limit without a second statement; and that a column
 * which repeats only after the sample is no unique key.
 *
 * Opt-in: runs only when SMQ_VALUES_IT_DATABASE names a throwaway UTF-8
 * database on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. The test creates and drops its own schema.
 * The command is in docs/TESTING.md.
 */
import { randomBytes } from 'crypto';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { WarehouseConnectionPool } from '../src/connections/pool/warehouse-connection-pool.service';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { profileTable } from '../src/semantic-models/agent/profile/table-profile';

const database = process.env.SMQ_VALUES_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};
const SCHEMA = 'smq756_values';
const COLUMNS = ['status', 'odd "na.me', 'MiXed from', 'state', 'ref', 'select'];
const wide = Array.from({ length: 60 }, (_, i) => `w${i}`);

const SETUP = `
  DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
  CREATE SCHEMA ${SCHEMA};
  CREATE TYPE ${SCHEMA}.state AS ENUM ('open', 'closed', 'late');
  CREATE TABLE ${SCHEMA}.orders AS SELECT i AS id,
    (ARRAY['A', 'b', 'C', '  '])[1 + i % 4] AS status,
    'v' || (i % 7) AS "odd ""na.me",
    CASE WHEN i % 3 = 0 THEN '' ELSE 'x' || (i % 12) END AS "MiXed from",
    (ARRAY['open', 'closed', 'late'])[1 + i % 3]::${SCHEMA}.state AS state,
    md5((i % 5)::text)::uuid AS ref,
    'It''s ' || (i % 2) AS "select",
    'person' || (i % 9) || '@example.com' AS email,
    CASE WHEN i > 900 THEN 'note ' || (i % 2) END AS sparse
    FROM generate_series(1, 1000) AS i;
  -- #1555: a column declared far longer than 500; two statuses differ only after character 500
  CREATE TABLE ${SCHEMA}.long_text (body varchar(10485760), day varchar(10485760));
  INSERT INTO ${SCHEMA}.long_text SELECT repeat('a', 500) || CASE WHEN i % 3 = 0 THEN 'y' ELSE 'x' END, '2024-01-0' || (1 + i % 3)
    FROM generate_series(1, 30) AS i;
  CREATE TABLE ${SCHEMA}.wide AS SELECT ${wide.map((c, i) => `'k' || ((n * ${i + 1}) % ${(i % 9) + 2}) AS ${c}`).join(', ')} FROM generate_series(1, 300) AS n;
  -- Two collations in one CASE have no common one: PostgreSQL refuses the combined statement
  CREATE TABLE ${SCHEMA}.collations AS SELECT ('a' || i % 3) COLLATE "C" AS plain, ('b' || i % 3) COLLATE "POSIX" AS other FROM generate_series(1, 30) AS i;
  -- #775: ticket repeats and serial_no is empty only after the first 1,000 rows; every amount differs
  CREATE TABLE ${SCHEMA}.tickets AS SELECT i AS line_no, 'T' || (i % 1990) AS ticket, 'D' || i AS "Doc ""ref",
    CASE WHEN i < 1990 THEN 'S' || i END AS serial_no, i * 7 AS cost_amount, 'k' || (i % 4) AS kind
    FROM generate_series(0, 1999) AS i;
  CREATE TABLE ${SCHEMA}.small AS SELECT * FROM ${SCHEMA}.tickets LIMIT 60;
  CREATE VIEW ${SCHEMA}.slow_after AS SELECT line_no, kind, CASE WHEN line_no = 1999 THEN (SELECT 'x' FROM pg_sleep(5)) ELSE ticket END AS ticket FROM ${SCHEMA}.tickets;
  CREATE VIEW ${SCHEMA}.fails_after AS SELECT line_no, kind, CASE WHEN line_no = 1999 THEN (1 / (line_no - 1999))::text ELSE ticket END AS ticket FROM ${SCHEMA}.tickets;
  CREATE VIEW ${SCHEMA}.slow AS SELECT status, "select", (SELECT 1 FROM pg_sleep(5))::text AS waited FROM ${SCHEMA}.orders;`;

describeIfDb('top values of many columns on PostgreSQL (#756)', () => {
  const pool = new WarehouseConnectionPool();
  let discovery: DiscoveryService;
  let statements: string[] = [];
  let limitMs: number | undefined;
  // The session each statement ran on, by identity
  let sessions: unknown[] = [];
  const at = (table: string) => ['conn-it', database!, SCHEMA, table] as const;

  const admin = async (sql: string) => {
    const client = new Client({ ...pg, database });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
    await admin(SETUP);
    const connection = {
      id: 'conn-it', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database,
      username: pg.user, encryptedCredential: encrypt(pg.password, getEncryptionKey()), useSsl: false, options: null,
    };
    discovery = new DiscoveryService({ dataConnection: { findUnique: async () => connection } } as never, pool);
    // Counts the statements, and shortens the time limit of the lane where a test asks for it
    const withSession = pool.withSession.bind(pool);
    jest.spyOn(pool, 'withSession').mockImplementation((target, fn) =>
      withSession(limitMs ? { ...target, lane: { ...target.lane!, session: { statementTimeoutMs: limitMs } } } : target, (session) =>
        fn({ ...session, query: (sql: string, max: number) => (statements.push(sql), sessions.push(session), session.query(sql, max)) } as never),
      ),
    );
  });
  beforeEach(() => {
    statements = [];
    sessions = [];
    limitMs = undefined;
  });
  afterAll(async () => {
    await pool.onModuleDestroy();
    await admin(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  });

  const profile = (table: string) =>
    profileTable(discovery, {
      connectionId: 'conn-it', databaseName: database!, tableFQN: `${SCHEMA}.${table}`, foreignKeys: [], rowCountEstimate: null,
      settings: { sampleRows: 1000, maxSampleValues: 5, denyPatterns: ['e_?mail'] },
    });

  it('gives what one statement per column gives', async () => {
    const { data } = await discovery.getTopValuesOfColumns(...at('orders'), COLUMNS, 1000, 5);
    expect(statements).toHaveLength(1);
    const alone: string[][] = [];
    for (const column of COLUMNS) alone.push((await discovery.getTopColumnValues(...at('orders'), column, 1000, 5)).data);
    expect(data).toEqual(alone);
    expect(data.map((v) => v.length)).toEqual([3, 5, 5, 3, 5, 2]);
  });

  it('returns at most 500 characters of a value; values that differ later stay apart (#1555)', async () => {
    const cut = 'a'.repeat(500);
    expect((await discovery.getTopValuesOfColumns(...at('long_text'), ['body'], 1000, 5)).data).toEqual([[cut, cut]]);
    expect((await discovery.getTopColumnValues(...at('long_text'), 'body', 1000, 5)).data).toEqual([cut, cut]);
    const p = await profile('long_text');
    const by = Object.fromEntries(p.columns.map((c) => [c.name, c]));
    expect(by.body.distinctCount).toBe(2);
    expect(by.body.sampleValues.length).toBeGreaterThan(0);
    expect(by.body.sampleValues.every((v) => v.length <= 25)).toBe(true);
    expect(by.day.dateFormat).toBe('YYYY-MM-DD');
  });

  it('takes one sample for all columns: one that is empty in it has no values', async () => {
    const { data } = await discovery.getTopValuesOfColumns(...at('orders'), ['sparse', 'status'], 100, 5);
    expect(data[0]).toEqual([]);
    expect(data[1]).toHaveLength(3);
    expect((await discovery.getTopColumnValues(...at('orders'), 'sparse', 100, 5)).data).toHaveLength(2);
  });

  it('profiles a table with one statement for statistics and one for values, and names no denied column in the second', async () => {
    const p = await profile('orders');
    expect(p.status).toBe('profiled');
    // The third is the check of `id`: the table is as long as the sample, so there could be more rows (#775)
    expect(statements).toHaveLength(3);
    expect(statements[2]).toMatch(/^SELECT COUNT\(\*\) AS "n", COUNT\(DISTINCT "id"\) AS "d0", COUNT\("id"\) AS "k0" FROM \S+$/);
    expect(statements[1]).not.toContain('email');
    expect(p.columns.find((c) => c.name === 'email')).toMatchObject({ sampleValues: [], sampleValuesReason: 'deny_pattern' });
    expect(p.columns.find((c) => c.name === 'status')!.sampleValues).toHaveLength(3);
  });

  it('reads 60 columns in two statements for statistics and two for values, on one session', async () => {
    const p = await profile('wide');
    expect(statements).toHaveLength(4);
    expect(p.columns.every((c) => c.sampleValues.length > 0)).toBe(true);
    expect(new Set(sessions).size).toBe(1);
    // One idle session of the profiling lane, and one of the catalog lane (#1342) that listed the columns
    expect(pool.stats('conn-it')).toEqual({ idle: 2, inUse: 0, keys: 2 });
  });

  it('reads the columns one by one when the combined statement is refused', async () => {
    const p = await profile('collations');
    expect(statements).toHaveLength(1 + 1 + 2);
    expect(p.columns.map((c) => c.sampleValues)).toEqual([['a0', 'a1', 'a2'], ['b0', 'b1', 'b2']]);
  });

  describe('unique keys (#775)', () => {
    it('one more statement over the whole table: a column that repeats or is empty after the sample is no key', async () => {
      const p = await profile('tickets');
      expect(statements).toHaveLength(3);
      expect(statements[2]).not.toMatch(/LIMIT|cost_amount/);
      expect(p.sampledRows).toBe(1000);
      expect(p.uniqueKeyBasis).toBe('full');
      expect(p.uniqueKeyCandidates).toEqual(['line_no', 'Doc "ref']);
      expect(p.uniqueKeysLeftOut).toEqual([{ column: 'ticket', reason: 'not_unique' }, { column: 'serial_no', reason: 'has_nulls' }]);
      expect(p.columns.find((c) => c.name === 'ticket')).toMatchObject({ status: 'profiled', isUnique: false });
    });

    it('no statement more when the sample held the whole table', async () => {
      const p = await profile('small');
      expect(statements).toHaveLength(2);
      expect(p).toMatchObject({ uniqueKeyBasis: 'sample', uniqueKeyCandidates: ['line_no', 'ticket', 'Doc "ref', 'serial_no'] });
    });

    it.each([
      ['timeout', 'slow_after', 1000],
      ['check_failed', 'fails_after', undefined],
    ])('%s: the columns are left out, and the table stays profiled', async (reason, view, limit) => {
      limitMs = limit;
      const p = await profile(view);
      expect(statements).toHaveLength(3);
      expect(p.status).toBe('profiled');
      expect(p.uniqueKeyCandidates).toEqual([]);
      expect(p.uniqueKeysLeftOut).toEqual(['line_no', 'ticket'].map((column) => ({ column, reason })));
    });
  });

  it('stops at the time limit: one statement, every column inconclusive', async () => {
    limitMs = 500;
    const p = await profile('slow');
    expect(statements).toHaveLength(1);
    expect(p.columns.map((c) => [c.status, c.reasonCode, c.sampleValuesReason])).toEqual(Array(3).fill(['inconclusive', 'timeout', 'timeout']));
  });
});
