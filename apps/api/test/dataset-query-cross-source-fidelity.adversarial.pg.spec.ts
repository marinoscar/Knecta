/**
 * #676 adversarial: a query over two connections, on real PostgreSQL through
 * the real driver, compared with PostgreSQL's own answer for the same join.
 * Two databases, each its own connection; a third holds both schemas and is
 * the oracle. Opt-in: QUERY_CROSS_ADV_PG_PORT=<port of a throwaway server on
 * 127.0.0.1>; QUERY_CROSS_ADV_PG_PASSWORD is the password of `postgres` where
 * the server asks for one (default `postgres`).
 */
import { Client } from 'pg';
import { PostgreSQLDriver } from '../src/connections/drivers/postgresql.driver';
import { prepareCrossSourceQuery, withCrossSourceRelation } from '../src/semantic-models/sources/cross-source-relation';
import { prepareDatasetRelation, withDatasetRelation } from '../src/semantic-models/sources/dataset-relation-session';
import { setDatasetQuery, sourceNames } from '../src/semantic-models/sources/dataset-source';

const port = Number(process.env.QUERY_CROSS_ADV_PG_PORT ?? 0);
/** Of `postgres`; a server with trust authentication ignores it. */
const password = process.env.QUERY_CROSS_ADV_PG_PASSWORD ?? 'postgres';
const describePg = port ? describe : describe.skip;
const DBS = ['adv676_a', 'adv676_b', 'adv676_oracle'];
const SOURCES = [
  { key: 'ops-eu', connectionId: 'adv676_a', databaseName: 'adv676_a', dbType: 'postgresql' },
  { key: 'public', connectionId: 'adv676_b', databaseName: 'adv676_b', dbType: 'postgresql' },
];
const KEYS = SOURCES.map((s) => s.key);
const NOBODY_PASSWORD = 'x';
const params = (database: string, user = 'postgres') => ({ host: '127.0.0.1', port, username: user, password: user === 'postgres' ? password : NOBODY_PASSWORD, databaseName: database, useSsl: false, options: {} });

const A_SETUP = `
  CREATE SCHEMA s1;
  CREATE TABLE s1.t (id int PRIMARY KEY, big bigint, num numeric(40,20), ts timestamp, tstz timestamptz, d date, flag boolean,
    bin bytea, doc jsonb, uid uuid, arr int[], span interval, f double precision, fixed char(5), txt text, "order" int, "select" text, "Mixed Case" text);
  INSERT INTO s1.t VALUES
    (1, 9007199254740993, 12345678901234567890.12345678901234567890, '2024-03-10 02:30:00.123456', '2024-03-10 02:30:00.123456+05', '2024-02-29', true,
     '\\x00ff10', '{"a":[1,2]}', '11111111-2222-3333-4444-555555555555', '{1,2,3}', '1 day 2 hours', 'NaN', 'ab', 'O''Brien; -- $$', 5, 'x', 'm'),
    (2, -9223372036854775808, -0.00000000000000000001, '1969-12-31 23:59:59.999999', '1969-12-31 23:59:59+00', '0001-01-01', false,
     '\\x', '"scalar"', NULL, '{}', '00:00:01', 'Infinity', 'abcde', '', NULL, NULL, NULL),
    (3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
  CREATE TABLE s1.wide (id int, num numeric(38,20));
  INSERT INTO s1.wide VALUES (1, '123456789012345678.12345678901234567890'), (2, '-999999999999999999.99999999999999999999'), (3, '0.00000000000000000001');
  CREATE TABLE s1."sec-ret" (id int); INSERT INTO s1."sec-ret" VALUES (7);
  CREATE TABLE s1."Orders" (id int, who text); INSERT INTO s1."Orders" VALUES (1, 'quoted');
  CREATE TABLE s1.orders (id int, who text); INSERT INTO s1.orders VALUES (1, 'bare');
  CREATE TABLE s1."we""ird. name;--" ("co""l" int, "a.b" text); INSERT INTO s1."we""ird. name;--" VALUES (1, 'weird');
  CREATE TABLE s1."Überschrift ü" (id int); INSERT INTO s1."Überschrift ü" VALUES (1);
  CREATE TABLE s1.n (id int, v numeric); INSERT INTO s1.n VALUES (1, 'NaN'), (2, 10), (3, 9);
  CREATE TABLE s1.huge (id int); INSERT INTO s1.huge SELECT generate_series(1, 1500000);
  CREATE TABLE s1.exact (id int); INSERT INTO s1.exact SELECT generate_series(1, 100);
  CREATE TABLE s1.empty (id int, v numeric, w text);
  CREATE VIEW s1.slow AS SELECT g AS id, pg_sleep(1) IS NULL AS z FROM generate_series(1, 6) g;
  CREATE TABLE s1.secret (id int); INSERT INTO s1.secret VALUES (42);
  CREATE TABLE s1.code (id int, k char(6)); INSERT INTO s1.code VALUES (1, 'ab'), (2, 'cd');
  CREATE TABLE s1.event (id int, at timestamp); INSERT INTO s1.event VALUES (1, '2024-01-01 00:00:00.000001');
`;
const B_SETUP = `
  CREATE TABLE public.public (id int PRIMARY KEY, label text); INSERT INTO public.public VALUES (1, 'one'), (2, 'two'), (3, 'three');
  CREATE TABLE public.orders (id int, who text); INSERT INTO public.orders VALUES (1, 'from-b');
  CREATE TABLE public.ref (k varchar(6)); INSERT INTO public.ref VALUES ('ab'), ('cd');
  CREATE TABLE public.log (at timestamp); INSERT INTO public.log VALUES ('2024-01-01 00:00:00.000999');
`;

describePg('#676 adversarial on PostgreSQL', () => {
  jest.setTimeout(120_000);
  const driver = new PostgreSQLDriver();
  let oracle: Client;
  let opened = 0;
  let closed = 0;
  let user: Record<string, string> = {};

  const admin = async (database: string, ...sql: string[]) => {
    const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password, database });
    await c.connect();
    try {
      for (const s of sql) await c.query(s);
    } finally {
      await c.end();
    }
  };

  const discovery = {
    listColumns: async (id: string, database: string, schema: string, table: string) => ({ data: await driver.listColumns(params(database, user[id]), database, schema, table) }),
    openReadOnlySession: async (id: string, database: string | undefined, options: any) => {
      const s = await driver.openSession(params(database ?? id, user[id]), options);
      opened++;
      return { readOnlySession: true, query: (q: string, n: number) => s.query(q, n), close: async () => (closed++, s.close()) } as any;
    },
  };

  const prepare = (sql: string) => {
    const p = prepareCrossSourceQuery(sql, KEYS, SOURCES);
    if (!p.ok) throw new Error(`refused: ${p.reasonCode} ${p.problemCodes.join()}`);
    return p;
  };
  const run = (sql: string, options: Record<string, unknown> = {}) =>
    withCrossSourceRelation(discovery, prepare(sql), { statementTimeoutMs: 20_000, ...options }, (s) => s.firstRows(200));
  const failure = async (sql: string, options: Record<string, unknown> = {}) => {
    try {
      await run(sql, options);
    } catch (e: any) {
      return { code: e.reasonCode, input: e.input, message: e.message };
    }
    throw new Error('did not fail');
  };
  /** The same question to DuckDB over two connections and to PostgreSQL, both rendered by the server as text. */
  const both = async (select: string, from = 'ops_eu.s1.t x JOIN public.public.public p ON p.id = x.id ORDER BY x.id') => {
    const ours = (await run(`SELECT ${select} FROM ${from}`)).rows;
    const theirs = (await oracle.query({ text: `SELECT ${select} FROM ${from.replace(/ops_eu\./g, '').replace(/public\.public\.public/g, 'public.public')}`, rowMode: 'array' })).rows;
    const norm = (rows: unknown[][]) => JSON.parse(JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    return { ours: norm(ours), theirs: norm(theirs) };
  };

  beforeAll(async () => {
    for (const db of DBS) await admin('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`, `CREATE DATABASE ${db}`);
    await admin('adv676_a', A_SETUP);
    await admin('adv676_b', B_SETUP);
    await admin('adv676_oracle', A_SETUP, B_SETUP.replace("CREATE TABLE public.orders (id int, who text); INSERT INTO public.orders VALUES (1, 'from-b');", ''));
    await admin('postgres', 'DROP ROLE IF EXISTS adv676_nobody', `CREATE ROLE adv676_nobody LOGIN PASSWORD '${NOBODY_PASSWORD}'`);
    await admin('adv676_a', 'GRANT USAGE ON SCHEMA s1 TO adv676_nobody');
    oracle = new Client({ host: '127.0.0.1', port, user: 'postgres', password, database: 'adv676_oracle' });
    await oracle.connect();
  });
  afterAll(async () => {
    await oracle?.end();
    for (const db of DBS) await admin('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin('postgres', 'DROP ROLE IF EXISTS adv676_nobody');
  });
  beforeEach(() => {
    user = {};
  });
  afterEach(() => expect({ openSessions: opened - closed }).toEqual({ openSessions: 0 }));

  describe('rows come from the table that is named', () => {
    it('same schema.table on both sources: each from its own connection', async () => {
      const r = await run('SELECT x.who, y.who FROM ops_eu.s1.orders x JOIN public.public.orders y ON x.id = y.id');
      expect(r.rows).toEqual([['bare', 'from-b']]);
    });
    it('a quoted name and a bare one are different tables', async () => {
      const r = await run('SELECT x.who, y.who FROM ops_eu.s1."Orders" x JOIN ops_eu.s1.Orders y ON x.id = y.id');
      expect(r.rows).toEqual([['quoted', 'bare']]);
    });
    it('names with quotes, dots, semicolons, comment marks and non-ASCII letters', async () => {
      const r = await run('SELECT w."co""l", w."a.b", u.id, p.label FROM ops_eu.s1."we""ird. name;--" w JOIN ops_eu.s1."Überschrift ü" u ON u.id = w."co""l" JOIN public.public.public p ON p.id = u.id');
      expect(r.rows).toEqual([[1, 'weird', 1, 'one']]);
    });
    it('columns named like reserved words or with a space', async () => {
      const r = await run('SELECT x."order", x."select", x."Mixed Case" FROM ops_eu.s1.t x JOIN public.public.public p ON p.id = x.id WHERE x.id = 1');
      expect(r.rows).toEqual([[5, 'x', 'm']]);
    });
    it('a column that does not exist is named as such', async () => {
      expect((await failure('SELECT x.nope FROM ops_eu.s1.t x JOIN public.public.public p ON p.id = x.id')).code).toBe('query_column_missing');
    });
  });

  describe('type fidelity against PostgreSQL', () => {
    it.each([
      ['bigint beyond 2^53', 'x.big::text'],
      ['timestamp with microseconds', 'x.ts::text'],
      ['date', 'x.d::text'],
      ['boolean', 'x.flag'],
      ['uuid', 'x.uid::text'],
      ['text with quotes and comment marks', 'x.txt'],
      ['the length of a char(5)', 'length(x.fixed)'],
      ['the length of a bytea', 'octet_length(x.bin)'],
      ['an array element', 'x.arr[1]'],
      ['a NULL count', 'x.id, x.big IS NULL, x.doc IS NULL'],
    ])('%s reads as in PostgreSQL', async (_n, select) => {
      const { ours, theirs } = await both(select);
      expect(ours).toEqual(theirs);
    });
    // DuckDB's widest decimal has 38 digits: more are refused, never rounded
    it('a numeric(40,20) is refused with the source, table and column: nothing is joined, no row is returned', async () => {
      const joined = jest.fn();
      const error: any = await withCrossSourceRelation(
        discovery,
        prepare('SELECT x.num::text FROM ops_eu.s1.t x JOIN public.public.public p ON p.id = x.id'),
        { statementTimeoutMs: 20_000 },
        joined,
      ).then(
        () => undefined,
        (e) => e,
      );
      expect(error).toMatchObject({ reasonCode: 'input_type_not_supported', input: { sourceKey: 'ops-eu', table: 's1.t', column: 'num' } });
      expect(joined).not.toHaveBeenCalled();
    });
    it('a numeric of exactly 38 digits is carried exactly', async () => {
      const { ours, theirs } = await both('x.id, x.num::text', 'ops_eu.s1.wide x JOIN public.public.public p ON p.id = x.id ORDER BY x.id');
      expect(ours).toEqual(theirs);
      expect(ours).toEqual([
        [1, '123456789012345678.12345678901234567890'],
        [2, '-999999999999999999.99999999999999999999'],
        [3, '0.00000000000000000001'],
      ]);
    });
    it('NaN in a numeric column keeps the column a number', async () => {
      const { ours, theirs } = await both('n.id', 'ops_eu.s1.n n JOIN public.public.public p ON p.id = n.id ORDER BY n.v');
      expect(ours).toEqual(theirs);
    });
  });

  describe('joins give the rows PostgreSQL gives', () => {
    it('a char(n) key of one source matches the varchar key of the other', async () => {
      const r = await run('SELECT x.id FROM ops_eu.s1.code x JOIN public.public.ref r ON r.k = x.k ORDER BY x.id');
      expect(r.rows).toEqual([[1], [2]]);
    });
    it('two timestamps a fraction of a millisecond apart are not equal', async () => {
      const r = await run('SELECT x.id FROM ops_eu.s1.event x JOIN public.public.log l ON l.at = x.at');
      expect(r.rows).toEqual([]);
    });
  });

  describe('the row cap', () => {
    const join = (t: string) => `SELECT x.id FROM ops_eu.s1.${t} x LEFT JOIN public.public.public p ON p.id = x.id`;
    it('exactly the cap is read, one more is refused, also with a LIMIT', async () => {
      expect((await run(join('exact'), { rowCap: 100 })).rows).toHaveLength(100);
      for (const sql of [join('exact'), `${join('exact')} LIMIT 1`, `${join('exact')} WHERE x.id = 1`]) {
        expect(await failure(sql, { rowCap: 99 })).toMatchObject({ code: 'input_too_large', input: { sourceKey: 'ops-eu', table: 's1.exact' } });
      }
    });
    it('the cap is per table, not for the sum', async () => {
      expect((await run(join('exact'), { rowCap: 100 })).rows.length).toBe(100);
    });
    it('a huge table stops after cap + 1 rows', async () => {
      const started = Date.now();
      expect((await failure(join('huge'), { rowCap: 100 })).code).toBe('input_too_large');
      expect(Date.now() - started).toBeLessThan(3000);
    });
    it('no rows', async () => {
      const r = await run('SELECT e.id, sum(e.v) AS s FROM ops_eu.s1.empty e JOIN public.public.public p ON p.id = e.id GROUP BY e.id', { rowCap: 3 });
      expect(r.rows).toEqual([]);
    });
  });

  describe('failures', () => {
    const J = 'SELECT x.id FROM ops_eu.s1.exact x JOIN public.public.public p ON p.id = x.id';
    it('a login that may not read one table is told so, not that the table is gone', async () => {
      user = { adv676_a: 'adv676_nobody' };
      expect(await failure(J)).toMatchObject({ code: 'permission_denied', input: { sourceKey: 'ops-eu', table: 's1.exact' } });
    });
    it('a connection that cannot open names its source, without the server message', async () => {
      user = { adv676_b: 'no_such_role_zz' };
      const f = await failure(J);
      expect(f).toMatchObject({ code: 'connection_unavailable', input: { sourceKey: 'public' } });
      expect(f.message).not.toContain('zz');
    });
    it('the second table dropped', async () => {
      expect(await failure('SELECT x.id FROM ops_eu.s1.exact x JOIN public.public.gone p ON p.id = x.id')).toMatchObject({ code: 'query_table_missing', input: { sourceKey: 'public', table: 'public.gone' } });
    });
    it('a table that hangs ends with a timeout', async () => {
      expect((await failure('SELECT x.id FROM ops_eu.s1.slow x JOIN public.public.public p ON p.id = x.id', { statementTimeoutMs: 1500 })).code).toBe('timeout');
    });
    it('a cancel during a slow read ends the run without waiting for the read', async () => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 300);
      const started = Date.now();
      await expect(run('SELECT x.id FROM ops_eu.s1.slow x JOIN public.public.public p ON p.id = x.id', { signal: controller.signal, statementTimeoutMs: 20_000 })).rejects.toBeDefined();
      // The view needs 6 s: the cancel came after 300 ms
      expect(Date.now() - started).toBeLessThan(3000);
    });
  });

  describe('the rules of the query on one connection (the walker shared with #668)', () => {
    const source = [{ key: 'ops', connectionId: 'adv676_a', databaseName: 'adv676_a', dbType: 'postgresql' }];
    const readOf = async (sql: string) => {
      const d: any = { name: 'q', source: 'x', fields: [] };
      setDatasetQuery(d, sql, ['ops']);
      const p = prepareDatasetRelation(d, source);
      if (!p.ok) return 'refused';
      return withDatasetRelation(discovery, p, { statementTimeoutMs: 10_000 }, async (s) => (await s.query(`SELECT * FROM ${s.relation()}`, 3)).columns);
    };
    it.each([
      ['a catalog view without a schema', 'SELECT usename FROM s1.exact a JOIN s1.exact b ON a.id = b.id, pg_user'],
      ['activity of other sessions', 'SELECT query FROM s1.exact a JOIN s1.exact b ON a.id = b.id, pg_stat_activity'],
      ['a table found by the search path', 'SELECT * FROM s1.exact a JOIN s1.exact b ON a.id = b.id, public_unlisted'],
      ['a table of a database the source does not cover', 'SELECT * FROM s1.exact a JOIN s1.exact b ON a.id = b.id, adv676_b.public.public'],
    ])('refuses %s written after a comma behind JOIN ... ON', async (_n, sql) => {
      const p = prepareDatasetRelation((() => { const d: any = { name: 'q', source: 'x', fields: [] }; setDatasetQuery(d, sql, ['ops']); return d; })(), source);
      expect(p.ok).toBe(false);
    });
    it('such a query never reaches the server to read the unlisted relation', async () => {
      const columns = await readOf('SELECT usename FROM s1.exact a JOIN s1.exact b ON a.id = b.id, pg_user');
      expect(columns).toBe('refused');
    });
  });

  describe('a `source` that is not marked as a query is a name, never SQL', () => {
    const source = [{ key: 'ops', connectionId: 'adv676_a', databaseName: 'adv676_a', dbType: 'postgresql' }];
    it.each(['DELETE FROM s1.secret', 's1.secret; DROP TABLE s1.secret', 's1.secret WHERE 1=1; DELETE FROM s1.secret'])('%s reaches PostgreSQL as quoted names only', async (text) => {
      const names = sourceNames(text)!;
      const [schema, table] = names.slice(-2);
      for (const read of [
        () => driver.getSampleData(params('adv676_a'), 'adv676_a', schema, table),
        () => driver.getColumnStats(params('adv676_a'), 'adv676_a', schema, table, 'id'),
      ]) {
        await read().catch(() => undefined);
      }
      const d: any = { name: 'q', source: text, fields: [] };
      const p = prepareDatasetRelation(d, source);
      expect(p.ok).toBe(false);
      expect((await oracle.query('SELECT 1')).rowCount).toBe(1);
      const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password, database: 'adv676_a' });
      await c.connect();
      try {
        expect((await c.query('SELECT id FROM s1.secret')).rows).toEqual([{ id: 42 }]);
      } finally {
        await c.end();
      }
    });

    // Open, outside epic #666: issue #740 (PostgreSQLDriver.sanitizeIdentifier). `it.failing` keeps the suite
    // green while the defect stands; once #740 is fixed this test fails and becomes a plain `it`.
    it.failing('issue #740: sample rows of a table whose name has a hyphen are not those of another table', async () => {
      const sample = await driver.getSampleData(params('adv676_a'), 'adv676_a', 's1', 'sec-ret');
      // The one row of "sec-ret" is 7; 42 is the row of s1.secret
      expect(JSON.stringify(sample.rows)).toContain('7');
      expect(JSON.stringify(sample.rows)).not.toContain('42');
    });
  });
});
