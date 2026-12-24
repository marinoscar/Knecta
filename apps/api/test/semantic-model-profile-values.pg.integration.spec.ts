/**
 * #756 against a real PostgreSQL: the top values of many columns in one
 * statement. The real discovery service, pool and driver; only the connection
 * row is a stand-in. It checks what a mock cannot: the statement runs on text,
 * enum and uuid columns with odd names, gives the values that one statement
 * per column gives, leaves only its column out when one of them cannot be
 * read, and ends at a time limit without a second statement.
 *
 * Opt-in: runs only when SMQ_VALUES_IT_DATABASE names a throwaway UTF-8
 * database on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. The test creates and drops its own schema.
 *   SMQ_VALUES_IT_DATABASE=postgres POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-profile-values.pg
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
  CREATE TABLE ${SCHEMA}.wide AS SELECT ${wide.map((c, i) => `'k' || ((n * ${i + 1}) % ${(i % 9) + 2}) AS ${c}`).join(', ')} FROM generate_series(1, 300) AS n;
  -- Two collations in one CASE have no common one: PostgreSQL refuses the combined statement
  CREATE TABLE ${SCHEMA}.collations AS SELECT ('a' || i % 3) COLLATE "C" AS plain, ('b' || i % 3) COLLATE "POSIX" AS other FROM generate_series(1, 30) AS i;
  CREATE VIEW ${SCHEMA}.slow AS SELECT status, "select", (SELECT 1 FROM pg_sleep(5))::text AS waited FROM ${SCHEMA}.orders;`;

describeIfDb('top values of many columns on PostgreSQL (#756)', () => {
  const pool = new WarehouseConnectionPool();
  let discovery: DiscoveryService;
  let statements: string[] = [];
  let limitMs: number | undefined;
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
        fn({ ...session, query: (sql: string, max: number) => (statements.push(sql), session.query(sql, max)) } as never),
      ),
    );
  });
  beforeEach(() => {
    statements = [];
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

  it('takes one sample for all columns: one that is empty in it has no values', async () => {
    const { data } = await discovery.getTopValuesOfColumns(...at('orders'), ['sparse', 'status'], 100, 5);
    expect(data[0]).toEqual([]);
    expect(data[1]).toHaveLength(3);
    expect((await discovery.getTopColumnValues(...at('orders'), 'sparse', 100, 5)).data).toHaveLength(2);
  });

  it('profiles a table with one statement for statistics and one for values, and names no denied column in the second', async () => {
    const p = await profile('orders');
    expect(p.status).toBe('profiled');
    expect(statements).toHaveLength(2);
    expect(statements[1]).not.toContain('email');
    expect(p.columns.find((c) => c.name === 'email')).toMatchObject({ sampleValues: [], sampleValuesReason: 'deny_pattern' });
    expect(p.columns.find((c) => c.name === 'status')!.sampleValues).toHaveLength(3);
  });

  it('reads 60 columns in two statements for statistics and two for values, on one session', async () => {
    const p = await profile('wide');
    expect(statements).toHaveLength(4);
    expect(p.columns.every((c) => c.sampleValues.length > 0)).toBe(true);
    expect(pool.stats('conn-it')).toEqual({ idle: 1, inUse: 0, keys: 1 });
  });

  it('reads the columns one by one when the combined statement is refused', async () => {
    const p = await profile('collations');
    expect(statements).toHaveLength(1 + 1 + 2);
    expect(p.columns.map((c) => c.sampleValues)).toEqual([['a0', 'a1', 'a2'], ['b0', 'b1', 'b2']]);
  });

  it('stops at the time limit: one statement, every column inconclusive', async () => {
    limitMs = 500;
    const p = await profile('slow');
    expect(statements).toHaveLength(1);
    expect(p.columns.map((c) => [c.status, c.reasonCode, c.sampleValuesReason])).toEqual(Array(3).fill(['inconclusive', 'timeout', 'timeout']));
  });
});
