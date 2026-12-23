/**
 * #640 against a real PostgreSQL: the column count and comment of the table
 * listing (the same columns `listColumns` gives, for a full and for a
 * restricted login), and the catalog over a schema of 1,000 tables with the
 * number of discovery calls it makes. The timings it prints are evidence, not
 * a limit.
 *
 * Opt-in: runs only when CATALOG_IT_DATABASE names a throwaway database on the
 * server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The login must be allowed to create roles. The test
 * creates and drops its own schemas and role.
 *   CATALOG_IT_DATABASE=smc640 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js catalog-listing.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { CatalogService } from '../src/catalog/catalog.service';
import { catalogTablesQuerySchema } from '../src/catalog/dto/catalog.dto';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { CatalogListingCache } from '../src/connections/catalog-cache/catalog-listing-cache.service';
import { PostgreSQLDriver } from '../src/connections/drivers/postgresql.driver';
import { DiscoveryService } from '../src/discovery/discovery.service';

const database = process.env.CATALOG_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const SCHEMA = 'smc640_fixture';
const BIG_SCHEMA = 'smc640_big';
const BIG_TABLES = 1000;
const ROLE = 'smc640_reader';
const ROLE_PASSWORD = 'smc640_reader_pw';

const DROP_SCHEMAS = `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; DROP SCHEMA IF EXISTS ${BIG_SCHEMA} CASCADE;`;
const DROP_ROLE = `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
    EXECUTE 'DROP OWNED BY ${ROLE}'; EXECUTE 'DROP ROLE ${ROLE}';
  END IF;
END $$;`;

const SETUP = `
  CREATE SCHEMA ${SCHEMA};
  CREATE TABLE ${SCHEMA}.full_access (id int PRIMARY KEY, a text, gone text, b text);
  ALTER TABLE ${SCHEMA}.full_access DROP COLUMN gone;
  COMMENT ON TABLE ${SCHEMA}.full_access IS 'Orders of the shop';
  COMMENT ON COLUMN ${SCHEMA}.full_access.a IS 'A column comment is not the comment of the table';
  CREATE TABLE ${SCHEMA}.some_columns (id int, a text, secret text, other_secret text);
  CREATE TABLE ${SCHEMA}.delete_only (id int, a text);
  CREATE TABLE ${SCHEMA}.hidden (id int);
  CREATE TABLE ${SCHEMA}.no_columns ();
  CREATE VIEW ${SCHEMA}.a_view AS SELECT id, a FROM ${SCHEMA}.full_access;
  COMMENT ON VIEW ${SCHEMA}.a_view IS 'A view of the orders';
  CREATE TABLE ${SCHEMA}.partitioned (id int, day date) PARTITION BY RANGE (day);
  CREATE TABLE ${SCHEMA}.partitioned_1 PARTITION OF ${SCHEMA}.partitioned FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
  CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}';
  GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE};
  GRANT SELECT ON ${SCHEMA}.full_access, ${SCHEMA}.a_view, ${SCHEMA}.partitioned TO ${ROLE};
  GRANT SELECT (id, a) ON ${SCHEMA}.some_columns TO ${ROLE};
  GRANT DELETE ON ${SCHEMA}.delete_only TO ${ROLE};
  CREATE SCHEMA ${BIG_SCHEMA};
`;

async function sql(text: string): Promise<void> {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

describeIfDb('Catalog listings (PostgreSQL integration, #640)', () => {
  jest.setTimeout(180_000);

  const driver = new PostgreSQLDriver();
  const params = (username: string, password: string) => ({
    host: pg.host,
    port: pg.port,
    username,
    password,
    databaseName: database!,
    useSsl: false,
  });
  const owner = () => params(pg.user, pg.password);
  const reader = () => params(ROLE, ROLE_PASSWORD);

  beforeAll(async () => {
    await sql(`${DROP_SCHEMAS} ${DROP_ROLE}`);
    await sql(SETUP);
    // In batches: one statement that creates them all would hold too many locks
    for (let from = 1; from <= BIG_TABLES; from += 200) {
      await sql(
        `DO $$ BEGIN FOR i IN ${from}..${from + 199} LOOP
           EXECUTE format('CREATE TABLE ${BIG_SCHEMA}.table_%s (id int, name text, placed date)', lpad(i::text, 4, '0'));
         END LOOP; END $$;`,
      );
    }
  });

  afterAll(async () => {
    for (let from = 1; from <= BIG_TABLES; from += 200) {
      const names = Array.from({ length: 200 }, (_, i) => `${BIG_SCHEMA}.table_${String(from + i).padStart(4, '0')}`);
      await sql(`DROP TABLE IF EXISTS ${names.join(', ')}`);
    }
    await sql(`${DROP_SCHEMAS} ${DROP_ROLE}`);
  });

  const columnCounts = async (login: ReturnType<typeof owner>) => {
    const tables = await driver.listTables(login, database!, SCHEMA);
    const counts: Record<string, [number | undefined, number]> = {};
    for (const t of tables) {
      counts[t.name] = [t.columnCount, (await driver.listColumns(login, database!, SCHEMA, t.name)).length];
    }
    return { tables, counts };
  };

  it('counts the columns listColumns gives, without dropped columns, and reads the table comment', async () => {
    const { tables, counts } = await columnCounts(owner());

    expect(counts).toEqual({
      a_view: [2, 2],
      delete_only: [2, 2],
      full_access: [3, 3],
      hidden: [1, 1],
      no_columns: [0, 0],
      partitioned: [2, 2],
      partitioned_1: [2, 2],
      some_columns: [4, 4],
    });
    const comments = Object.fromEntries(tables.filter((t) => 'comment' in t).map((t) => [t.name, t.comment]));
    expect(comments).toEqual({ a_view: 'A view of the orders', full_access: 'Orders of the shop' });
  });

  it('counts only the columns a restricted login may see, as listColumns does', async () => {
    const { counts } = await columnCounts(reader());

    expect(counts).toEqual({
      a_view: [2, 2],
      // A table privilege that gives no column: listed, with no column
      delete_only: [0, 0],
      full_access: [3, 3],
      partitioned: [2, 2],
      some_columns: [2, 2],
    });
  });

  it('serves a tree and a search over 1,000 tables with one read per listing', async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const connection = {
      id: randomUUID(),
      name: 'it',
      dbType: 'postgresql',
      host: pg.host,
      port: pg.port,
      databaseName: database,
      username: pg.user,
      encryptedCredential: encrypt(pg.password, getEncryptionKey()),
      useSsl: false,
      options: null,
      updatedAt: new Date(),
    };
    const prisma = { dataConnection: { findUnique: async () => connection, findMany: async () => [connection] } };
    const discovery = new DiscoveryService(prisma as any);
    const reads = [
      jest.spyOn(discovery, 'listDatabases'),
      jest.spyOn(discovery, 'listSchemas'),
      jest.spyOn(discovery, 'listTables'),
    ];
    const calls = () => reads.map((r) => r.mock.calls.length);
    const service = new CatalogService(prisma as any, discovery, new CatalogListingCache());
    const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      const before = calls();
      const started = performance.now();
      const result = await fn();
      const ms = Math.round(performance.now() - started);
      const [databases, schemas, tables] = calls().map((n, i) => n - before[i]);
      process.stdout.write(`[#640] ${label}: ${ms} ms, discovery calls: databases ${databases}, schemas ${schemas}, tables ${tables}\n`);
      return result;
    };

    const tree = await timed('tree of the database, cold', () =>
      service.tree(connection.id, { database: database!, refresh: false }),
    );
    const schemas = (tree as { schemas: { name: string; tableCount: number | null }[] }).schemas;
    expect(schemas.find((s) => s.name === BIG_SCHEMA)?.tableCount).toBe(BIG_TABLES);
    expect(calls()).toEqual([0, 1, schemas.length]);
    await timed('tree of the database, warm', () => service.tree(connection.id, { database: database!, refresh: false }));
    expect(calls()).toEqual([0, 1, schemas.length]);

    const query = (input: Record<string, unknown>) => catalogTablesQuerySchema.parse({ connectionIds: [connection.id], ...input });
    const cold = await timed('search in 1,000 tables, refreshed', () =>
      service.listTables(query({ schema: BIG_SCHEMA, q: 'table_', refresh: 'true' })),
    );
    expect(cold).toMatchObject({ total: BIG_TABLES, partial: [] });
    expect(cold.items).toHaveLength(50);
    expect(cold.items[0]).toMatchObject({ name: 'table_0001', type: 'table', columnCount: 3 });
    const after = calls();
    const last = await timed('page 20 of the same search, warm', () =>
      service.listTables(query({ schema: BIG_SCHEMA, q: 'table_', page: 20 })),
    );
    expect(last.items[49].name).toBe('table_1000');
    expect(calls()).toEqual(after);
    jest.restoreAllMocks();
  });
});
