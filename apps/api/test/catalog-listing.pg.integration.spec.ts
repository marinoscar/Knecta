/**
 * #640 against a real PostgreSQL: the column count and comment of the table
 * listing (the same columns `listColumns` gives, for a full and for a
 * restricted login), and the catalog over a schema of 1,000 tables with the
 * number of discovery calls it makes. The timings it prints are evidence, not
 * a limit. And #892: a connection with a saved database browses the others its
 * login can read, and what reads a table afterwards opens the one chosen.
 *
 * Opt-in: runs only when CATALOG_IT_DATABASE names a throwaway database on the
 * server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The login must be allowed to create roles and databases.
 * The test creates and drops its own schemas, roles and databases.
 *   CATALOG_IT_DATABASE=smc640 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js catalog-listing.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { type CatalogDatabases, CatalogService } from '../src/catalog/catalog.service';
import { catalogTablesQuerySchema } from '../src/catalog/dto/catalog.dto';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { CatalogListingCache } from '../src/connections/catalog-cache/catalog-listing-cache.service';
import { PostgreSQLDriver } from '../src/connections/drivers/postgresql.driver';
import { WarehouseConnectionPool } from '../src/connections/pool/warehouse-connection-pool.service';
import { runValidatedQuery } from '../src/data-agent/agent/utils/validated-query';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { createValidatedMetricDryRunner } from '../src/semantic-models/agent/metrics/metric-checks';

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
const ROLE_PASSWORD = randomUUID();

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

async function sql(text: string, at = database): Promise<void> {
  const client = new Client({ ...pg, database: at });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

/** A service over one stored connection, and the prisma stand-in that holds it. */
function catalogOver(databaseName: string, username = pg.user, password = pg.password) {
  if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const connection = {
    id: randomUUID(),
    name: 'it',
    dbType: 'postgresql',
    host: pg.host,
    port: pg.port,
    databaseName,
    username,
    encryptedCredential: encrypt(password, getEncryptionKey()),
    useSsl: false,
    options: null,
    updatedAt: new Date(),
  };
  const prisma = { dataConnection: { findUnique: async () => connection, findMany: async () => [connection] } };
  const discovery = new DiscoveryService(prisma as any);
  return { connection, discovery, service: new CatalogService(prisma as any, discovery, new CatalogListingCache()) };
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
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const { connection, discovery, service } = catalogOver(database!);
    const reads = [
      jest.spyOn(discovery, 'listDatabases'),
      jest.spyOn(discovery, 'listSchemas'),
      jest.spyOn(discovery, 'listTables'),
    ];
    const calls = () => reads.map((r) => r.mock.calls.length);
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

/**
 * #892. Three databases on one server: the connection is saved on the first,
 * the second has a table of the same name with other rows, and the login may
 * not connect to the third.
 */
describeIfDb('A database other than the saved one (PostgreSQL integration, #892)', () => {
  jest.setTimeout(180_000);

  const suffix = randomBytes(4).toString('hex');
  const SAVED = `knecta_it892_almacen_${suffix}`;
  const OTHER = `knecta_it892_ventas_${suffix}`;
  const CLOSED = `knecta_it892_nomina_${suffix}`;
  const LOGIN = `knecta_it892_lector_${suffix}`;
  const PASSWORD = randomUUID();
  let id: string;
  let service: CatalogService;
  let discovery: DiscoveryService;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    await sql(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${PASSWORD}'`);
    for (const name of [SAVED, OTHER, CLOSED]) await sql(`CREATE DATABASE ${name}`);
    await sql(`REVOKE CONNECT ON DATABASE ${CLOSED} FROM PUBLIC`);
    const fill = (origin: string, rows: number, more = '') => `
      CREATE SCHEMA tienda;
      CREATE TABLE tienda.facturas (id int PRIMARY KEY, origen text NOT NULL ${more});
      INSERT INTO tienda.facturas (id, origen) SELECT i, '${origin}' FROM generate_series(1, ${rows}) i;
      CREATE TABLE tienda.lineas (id int PRIMARY KEY, factura_id int NOT NULL);
      INSERT INTO tienda.lineas SELECT i, 1 + i % ${rows} FROM generate_series(1, 30) i;
      GRANT USAGE ON SCHEMA tienda TO ${LOGIN};
      GRANT SELECT ON ALL TABLES IN SCHEMA tienda TO ${LOGIN};`;
    await sql(fill('almacen', 3), SAVED);
    await sql(fill('ventas', 7, ', moneda text'), OTHER);
    const over = catalogOver(SAVED, LOGIN, PASSWORD);
    ({ service, discovery } = over);
    id = over.connection.id;
  });

  afterAll(async () => {
    for (const name of [SAVED, OTHER, CLOSED]) await sql(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await sql(`DROP ROLE IF EXISTS ${LOGIN}`);
    jest.restoreAllMocks();
  });

  const code = (promise: Promise<unknown>) => promise.then(() => 'no error', (e) => e.getResponse().code);

  it('lists every database the login can read, the saved one as the default', async () => {
    const { databases, listing } = (await service.tree(id, { refresh: false })) as CatalogDatabases;

    expect(listing).toEqual({ status: 'complete' });
    expect(databases.filter((d) => d.name.endsWith(suffix))).toEqual([{ name: SAVED, default: true }, { name: OTHER }]);
    expect(databases.filter((d) => d.default)).toHaveLength(1);
  });

  it('reads the schemas, tables and columns of the other one', async () => {
    await expect(service.tree(id, { database: OTHER, refresh: false })).resolves.toEqual({
      database: OTHER,
      schemas: expect.arrayContaining([{ name: 'tienda', tableCount: 2 }]),
    });
    const filter = { connectionIds: [id], database: OTHER, schema: 'tienda' };
    expect((await service.listTables(catalogTablesQuerySchema.parse(filter))).items.map((t) => [t.database, t.name, t.columnCount])).toEqual([
      [OTHER, 'facturas', 3],
      [OTHER, 'lineas', 2],
    ]);
    expect((await service.resolveTables(filter)).items.map((t) => [t.database, t.table])).toEqual([[OTHER, 'facturas'], [OTHER, 'lineas']]);
    const columns = await service.listColumns({ connectionId: id, database: OTHER, schema: 'tienda', table: 'facturas' });
    expect(columns.map((c) => c.name)).toEqual(['id', 'origen', 'moneda']);
  });

  it('searches the saved one only when no database is named', async () => {
    const page = await service.listTables(catalogTablesQuerySchema.parse({ connectionIds: [id], q: 'factura' }));

    expect(page.items.map((t) => [t.database, t.name])).toEqual([[SAVED, 'facturas']]);
  });

  it('is DATABASE_NOT_FOUND for a database the login may not connect to, or that does not exist', async () => {
    for (const database of [CLOSED, `${OTHER}_x`]) {
      const answers = await Promise.all([
        code(service.tree(id, { database, refresh: false })),
        code(service.listTables(catalogTablesQuerySchema.parse({ connectionIds: [id], database }))),
        code(service.resolveTables({ connectionIds: [id], database })),
        code(service.listColumns({ connectionId: id, database, schema: 'tienda', table: 'facturas' })),
      ]);
      expect(answers).toEqual(Array(4).fill('DATABASE_NOT_FOUND'));
    }
  });

  it('is read there by profiling, proofs, metric dry runs, the value index and the Data Agent', async () => {
    const at = [id, OTHER, 'tienda', 'facturas'] as const;
    const pool = new WarehouseConnectionPool();
    try {
      for (const pooled of [false, true]) {
        Object.assign(discovery, { warehousePool: pooled ? pool : undefined });
        // Profiling
        expect((await discovery.profileColumnStats(...at, [{ name: 'id', kind: 'numeric' }], 100)).data.sampledRows).toBe(7);
        expect((await discovery.getTopValuesOfColumns(...at, ['origen'], 100, 5)).data).toEqual([['ventas']]);
        // Value index
        expect((await discovery.getColumnStats(...at, 'origen')).data).toMatchObject({ totalCount: 7 });
        expect(await discovery.getDistinctColumnValues(...at, 'origen', undefined, 5, null)).toEqual(['ventas']);
        // Relationship proof
        const unique = await discovery.runRelationshipProof(id, OTHER, { kind: 'uniqueness', schema: 'tienda', table: 'facturas', columns: ['id'] });
        expect(unique.data).toMatchObject({ rows: 7, distinct: 7 });
        // Metric dry run, with a column only the other database has, named with its database as a dataset source is
        const metric = `SELECT COUNT(moneda) FROM ${OTHER}.tienda.facturas`;
        await expect(createValidatedMetricDryRunner(discovery, id, OTHER)(metric)).resolves.toMatchObject({ ok: true });
        expect((await discovery.validateQuery(id, metric)).data).toMatchObject({ ok: false });
        // The query of a Data Agent step, and a session of its own (datasets from a query, the Doctor)
        const answer = await runValidatedQuery({
          discoveryService: discovery,
          connectionId: id,
          databaseName: OTHER,
          databaseType: 'postgresql',
          sql: `SELECT origen, COUNT(*)::int FROM ${OTHER}.tienda.facturas GROUP BY origen`,
          maxRows: 10,
        } as any);
        expect(answer).toMatchObject({ result: { rows: [['ventas', 7]] } });
        const session = await discovery.openReadOnlySession(id, OTHER, {});
        expect((await session.query('SELECT current_database()::text', 1)).rows).toEqual([[OTHER]]);
        await session.close();
        // The saved one is still what a statement without a database opens
        expect((await discovery.executeQuery(id, 'SELECT DISTINCT origen FROM tienda.facturas')).data.rows).toEqual([['almacen']]);
      }
    } finally {
      await pool.onModuleDestroy();
    }
  });
});
