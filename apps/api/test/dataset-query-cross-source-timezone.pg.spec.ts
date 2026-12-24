/**
 * #676: a date and a timestamp read from a connection do not depend on the
 * time zone of the API process. This file runs in `Asia/Tokyo` (UTC+9): the
 * default parser of `pg` read `2024-02-29` there as the local midnight, which
 * is `2024-02-28T15:00Z`, and the copy into DuckDB then held the day before.
 *
 * Opt-in: QUERY_CROSS_ADV_PG_PORT=<port of a throwaway server on 127.0.0.1>
 * (QUERY_CROSS_ADV_PG_PASSWORD: the password of `postgres` where the server asks
 * for one, default `postgres`), in a process started with `TZ=Asia/Tokyo` (jest
 * gives a spec its own `process.env`, so the zone cannot be set from inside the
 * file):
 *
 *   TZ=Asia/Tokyo QUERY_CROSS_ADV_PG_PORT=54704 npx jest --config ./test/jest.config.js dataset-query-cross-source-timezone
 *
 * In a process in UTC the spec is skipped: it would pass without the fix.
 */

import { Client } from 'pg';
import { sqlLiteral } from '../src/connections/drivers/duckdb-tables';
import { PostgreSQLDriver } from '../src/connections/drivers/postgresql.driver';
import { prepareCrossSourceQuery, withCrossSourceRelation } from '../src/semantic-models/sources/cross-source-relation';

const port = Number(process.env.QUERY_CROSS_ADV_PG_PORT ?? 0);
/** Of `postgres`; a server with trust authentication ignores it. */
const password = process.env.QUERY_CROSS_ADV_PG_PASSWORD ?? 'postgres';
const describePg = port && new Date(2024, 1, 29).getTimezoneOffset() !== 0 ? describe : describe.skip;
const SOURCES = [
  { key: 'shop', connectionId: 'tz676_a', databaseName: 'tz676_a', dbType: 'postgresql' },
  { key: 'crm', connectionId: 'tz676_b', databaseName: 'tz676_b', dbType: 'postgresql' },
];
const params = (database: string) => ({ host: '127.0.0.1', port, username: 'postgres', password, databaseName: database, useSsl: false, options: {} });

describePg('#676: dates and timestamps in a process that is not in UTC', () => {
  jest.setTimeout(60_000);
  const driver = new PostgreSQLDriver();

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
    listColumns: async (_id: string, database: string, schema: string, table: string) => ({ data: await driver.listColumns(params(database), database, schema, table) }),
    openReadOnlySession: async (id: string, database: string | undefined, options: any) => {
      const s = await driver.openSession(params(database ?? id), options);
      return { readOnlySession: true, query: (q: string, n: number) => s.query(q, n), close: () => s.close() } as any;
    },
  };
  const run = async (sql: string) => {
    const prepared = prepareCrossSourceQuery(sql, SOURCES.map((s) => s.key), SOURCES);
    if (!prepared.ok) throw new Error(`refused: ${prepared.reasonCode}`);
    return (await withCrossSourceRelation(discovery as any, prepared, { statementTimeoutMs: 20_000 }, (s) => s.firstRows(50))).rows;
  };

  beforeAll(async () => {
    for (const db of SOURCES.map((s) => s.databaseName)) await admin('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`, `CREATE DATABASE ${db}`);
    await admin(
      'tz676_a',
      'CREATE TABLE public.days (id int, d date, ts timestamp, tstz timestamptz)',
      // The server's session zone is not UTC either: a timestamptz is still the same moment
      "INSERT INTO public.days VALUES (1, '2024-02-29', '2024-02-29 00:30:00.123456', '2024-02-29 00:30:00.123456+09'), (2, '0001-01-01', '1969-12-31 23:59:59.999999', '1970-01-01 00:00:00+00')",
      "ALTER DATABASE tz676_a SET timezone TO 'America/New_York'",
    );
    await admin('tz676_b', "CREATE TABLE public.calendar (id int, d date); INSERT INTO public.calendar VALUES (1, '2024-02-29'), (2, '0001-01-01')");
  });

  afterAll(async () => {
    for (const db of SOURCES.map((s) => s.databaseName)) await admin('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  });

  it('runs in a zone that is nine hours ahead of UTC', () => {
    expect(new Date(2024, 1, 29).getTimezoneOffset()).toBe(-540);
  });

  it('a date of a query over two connections is the same day, and joins the same day of the other connection', async () => {
    const rows = await run(
      'SELECT a.id, a.d::text AS d, a.ts::text AS ts, c.d::text AS other FROM shop.public.days a JOIN crm.public.calendar c ON c.d = a.d ORDER BY a.id',
    );
    expect(rows).toEqual([
      [1, '2024-02-29', '2024-02-29 00:30:00.123456', '2024-02-29'],
      [2, '0001-01-01', '1969-12-31 23:59:59.999999', '0001-01-01'],
    ]);
  });

  it('a timestamp with time zone is the same moment, whatever the zones of the process and of the session', async () => {
    const rows = await run("SELECT a.id, epoch_us(a.tstz)::text AS us FROM shop.public.days a JOIN crm.public.calendar c ON c.id = a.id ORDER BY a.id");
    // 2024-02-28 15:30:00.123456 UTC, and the epoch
    expect(rows).toEqual([
      [1, '1709134200123456'],
      [2, '0'],
    ]);
  });

  it('the driver itself reads a date and a timestamp as UTC, so a result loaded into DuckDB keeps its day (#649)', async () => {
    const session = await driver.openSession(params('tz676_a'), { statementTimeoutMs: 20_000 } as any);
    try {
      const { rows } = await session.query('SELECT d, ts FROM public.days ORDER BY id', 10);
      expect((rows[0][0] as Date).toISOString()).toBe('2024-02-29T00:00:00.000Z');
      expect((rows[1][0] as Date).toISOString()).toBe('0001-01-01T00:00:00.000Z');
      expect((rows[0][1] as Date).toISOString()).toBe('2024-02-29T00:30:00.123Z');
      expect(sqlLiteral(rows[0][0])).toContain('2024-02-29');
      expect(sqlLiteral(rows[1][0])).toContain('0001-01-01');
    } finally {
      await session.close();
    }
  });
});
