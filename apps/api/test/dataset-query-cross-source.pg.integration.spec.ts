/**
 * #676 on real engines: a dataset query over several connections, run in DuckDB.
 *
 * REAL: two PostgreSQL databases, each its own connection, read through the
 * real discovery service and driver (read-only sessions); the DuckDB session
 * the rows are loaded into and the query runs in; the test, create, check,
 * columns, drift and relationship recheck services.
 *
 * STAND-INS, and only these: Knecta's own database (in memory), and the engine
 * of the data lake source. A data lake connection reads files of a bucket,
 * which this test cannot reach, so its tables live in a second in-memory
 * DuckDB session that answers for that one connection id (`lake()`); the
 * statements it receives are the ones the module built for it.
 *
 * Opt-in: runs only when QUERY_CROSS_IT_DATABASE names a throwaway database on
 * the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD; a second one, `<name>_crm`, is created and dropped. The
 * login must be able to create databases.
 *   QUERY_CROSS_IT_DATABASE=qds676_shop POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=54699 \
 *     npx jest --config ./test/jest.config.js dataset-query-cross-source.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DuckDBSession } from '../src/connections/drivers/duckdb.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { DatasetQueryCheckService } from '../src/semantic-models/dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { checkElementSchema, datasetFromQuerySchema, replaceElementSchema } from '../src/semantic-models/dto/elements.dto';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { DatasetColumnsService } from '../src/semantic-models/elements/dataset-columns.service';
import { ElementAuthoringService } from '../src/semantic-models/elements/element-authoring.service';
import { ElementCheckService } from '../src/semantic-models/elements/element-check.service';
import { RelationshipRecheckService } from '../src/semantic-models/elements/relationship-recheck.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { readModelDrift } from '../src/semantic-models/regeneration/source-drift';
import { parseDatasetSource } from '../src/semantic-models/sources/dataset-source';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { CROSS_SOURCE_ENGINE_CONNECTION, CROSS_SOURCE_ENGINE_TYPE } from '../src/semantic-models/sources/dataset-relation';
import { QueryDatasets, queryDatasetView } from '../src/semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../src/semantic-models/sources/dataset-statement-discovery';
import { createExecutorNode } from '../src/data-agent/agent/nodes/executor.node';
import { buildDependencyIndex } from '../src/ontologies/doctor/dependency-index';
import { emptyAffects } from '../src/ontologies/doctor/doctor.types';
import { findingText } from '../src/ontologies/doctor/finding-text';
import { readQueryDatasets } from '../src/ontologies/doctor/query-dataset-reader';
import { runQueryDatasetChecks } from '../src/ontologies/doctor/checks/query-dataset-checks';
import { ExaminationGate, engineWarehouse } from '../src/ontologies/doctor/checks/full/examination';
import { runQueryDatasetProofs } from '../src/ontologies/doctor/checks/full/query-dataset-proofs';
import { asAdmin } from './helpers/people';

const shopDb = process.env.QUERY_CROSS_IT_DATABASE;
const crmDb = `${shopDb}_crm`;
const describeIfDb = shopDb ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const S = 'qds676';
const USER = '00000000-0000-4000-8000-000000000001';
/** A literal of every query and a value of a row: never in a log line or an audit row. */
const MARKER = 'query_marker_676i';
const ROW_MARKER = 'row_marker_676i';
const LAKE_CONNECTION = '00000000-0000-4000-8000-0000000000aa';

const SHOP_SETUP = `
  DROP SCHEMA IF EXISTS ${S} CASCADE;
  CREATE SCHEMA ${S};
  CREATE TABLE ${S}.orders (order_id int PRIMARY KEY, order_code text, customer_id int, total numeric(12, 2), note text);
  INSERT INTO ${S}.orders SELECT i, 'o-' || (i * 13), (i % 40) + 1, i * 1.5, 'n' FROM generate_series(1, 80) i;
  CREATE TABLE ${S}.payments (payment_id int PRIMARY KEY, order_code text, paid numeric(12, 2));
  INSERT INTO ${S}.payments SELECT i, 'o-' || ((((i - 1) % 80) + 1) * 13), 1 FROM generate_series(1, 120) i;
  CREATE TABLE ${S}.big (id int PRIMARY KEY, customer_id int);
  INSERT INTO ${S}.big SELECT i, (i % 40) + 1 FROM generate_series(1, 150) i;
`;
const CRM_SETUP = `
  DROP SCHEMA IF EXISTS ${S} CASCADE;
  CREATE SCHEMA ${S};
  CREATE TABLE ${S}.customers (customer_id int PRIMARY KEY, email text, segment text);
  INSERT INTO ${S}.customers SELECT i, 'p' || i || '@example.com', CASE WHEN i = 1 THEN '${ROW_MARKER}' ELSE 'retail' END FROM generate_series(1, 40) i;
`;

async function admin<T = unknown>(database: string, text: string): Promise<T[]> {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    return (await client.query(text)).rows as T[];
  } finally {
    await client.end();
  }
}

/** One row per order, with the customer of the other connection. */
const JOIN_SQL = `SELECT o.order_id, o.order_code, o.customer_id, o.total, c.email, c.segment
FROM shop.${S}.orders o
JOIN crm.${S}.customers c ON c.customer_id = o.customer_id
WHERE o.note <> '${MARKER}'`;
/** Three sources: the clicks of the lake per order. */
const THREE_SQL = `SELECT o.order_id, c.email, COUNT(k.click_id) AS clicks
FROM shop.${S}.orders o
JOIN crm.${S}.customers c ON c.customer_id = o.customer_id
LEFT JOIN lake.raw.events.clicks k ON k.order_id = o.order_id
WHERE o.note <> '${MARKER}'
GROUP BY o.order_id, c.email`;
const BIG_SQL = `SELECT b.id, c.email FROM shop.${S}.big b JOIN crm.${S}.customers c ON c.customer_id = b.customer_id WHERE c.segment <> '${MARKER}'`;

const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

describeIfDb('A dataset query over several connections, run in DuckDB (PostgreSQL and DuckDB integration, #676)', () => {
  jest.setTimeout(120_000);

  let logged: unknown[];
  let statements: string[];
  let lakeStatements: string[];
  let lakeEngine: DuckDBSession;
  let audits: () => string = () => '';

  /** The engine of the data lake source: its tables in a DuckDB session, answering for one connection id. */
  function lake() {
    return {
      listTableAccess: async () => null,
      canWriteTables: async () => null,
      listTables: async (_c: string, database: string, schema: string) => ({
        data: database === 'raw' && schema === 'events' ? [{ name: 'clicks', schema, database, type: 'TABLE' as const }] : [],
      }),
      listColumns: async () => ({
        data: [
          { name: 'click_id', dataType: 'bigint', nativeType: 'BIGINT', isNullable: true, isPrimaryKey: false },
          { name: 'order_id', dataType: 'bigint', nativeType: 'BIGINT', isNullable: true, isPrimaryKey: false },
          { name: 'page', dataType: 'text', nativeType: 'VARCHAR', isNullable: true, isPrimaryKey: false },
        ],
      }),
      openReadOnlySession: async () => ({
        readOnlySession: true,
        query: async (sql: string, maxRows: number) => {
          lakeStatements.push(sql);
          const result = await lakeEngine.queryCapped(sql, maxRows + 1);
          const rows = result.rows.slice(0, maxRows);
          return { columns: result.columns, rows, rowCount: rows.length, truncated: result.rows.length > maxRows };
        },
        close: async () => undefined,
      }),
    } as Record<string, (...args: any[]) => unknown>;
  }

  async function setup(options: { rowCap?: number } = {}) {
    const connection = (databaseName: string) => ({
      id: randomUUID(),
      name: databaseName,
      dbType: 'postgresql',
      host: pg.host,
      port: pg.port,
      databaseName,
      // The owner of the tables: only the rules and the read-only session stand between a query and a write
      username: pg.user,
      encryptedCredential: encrypt(pg.password, getEncryptionKey()),
      useSsl: false,
      options: null,
      updatedAt: new Date(),
    });
    const shop = connection(shopDb!);
    const crm = connection(crmDb);
    const prisma: any = createFakePrisma();
    prisma.dataConnection = { findUnique: async ({ where }: any) => [shop, crm].find((c) => c.id === where.id) ?? null };
    prisma.ontology = { findMany: async () => [] };

    const real = new DiscoveryService(prisma);
    const stand = lake();
    const opened: string[] = [];
    const discovery: DiscoveryService = new Proxy(real, {
      get(target, name, receiver) {
        const own = Reflect.get(target, name, receiver);
        if (typeof name !== 'string' || typeof own !== 'function') return own;
        return (...args: any[]) => {
          if (name === 'openReadOnlySession') opened.push(String(args[0]));
          return name in stand && args[0] === LAKE_CONNECTION ? stand[name](...args) : own.apply(target, args);
        };
      },
    });

    const modelSources = [
      { key: 'shop', connectionId: shop.id, connectionName: 'shop', dbType: 'postgresql', databaseName: shopDb! },
      { key: 'crm', connectionId: crm.id, connectionName: 'crm', dbType: 'postgresql', databaseName: crmDb },
      { key: 'lake', connectionId: LAKE_CONNECTION, connectionName: 'lake', dbType: 's3', databaseName: null as unknown as string },
    ];
    const keyed = (key: string) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: key } }) }];
    const document = {
      version: '0.1.1',
      semantic_model: [
        {
          name: 'shop',
          description: 'Shop',
          datasets: [
            {
              name: 'payments',
              source: `${shopDb}.${S}.payments`,
              primary_key: ['payment_id'],
              fields: ['payment_id', 'order_code', 'paid'].map((name) => ({ name, expression: expression(name) })),
              custom_extensions: keyed('shop'),
            },
          ],
          relationships: [],
          metrics: [],
        },
      ],
    };
    const model = await prisma.semanticModel.create({
      data: {
        name: 'shop',
        model: document,
        modelVersion: 1,
        connectionId: shop.id,
        databaseName: shopDb,
        connection: { dbType: 'postgresql' },
        sources: modelSources.map((s) => ({ key: s.key, connectionId: s.connectionId, databaseName: s.databaseName, connection: { name: s.connectionName, dbType: s.dbType } })),
      },
    });
    const elements = new SemanticModelElementsService(prisma);
    await elements.ensureRows(model.id);
    const sources: any = { sourcesOf: async () => modelSources };
    const settings: any = {
      getSettings: async () => ({
        semanticModel: { queryDatasets: {} },
        dataAgent: options.rowCap ? { research: { intermediateRowCap: options.rowCap } } : {},
      }),
    };
    const tester = new DatasetQueryTestService(prisma, discovery, sources, settings, new SourceChoiceService(prisma as any, {} as never));
    const queryChecks = new DatasetQueryCheckService(tester);
    const events: any = { emit: jest.fn() };
    const sourceChoice = new SourceChoiceService(prisma, {} as never);
    const authoring = new ElementAuthoringService(prisma, elements, sources, sourceChoice, events, queryChecks);
    const checks = new ElementCheckService(prisma, discovery, settings, sourceChoice, queryChecks);
    const rechecks = new RelationshipRecheckService(prisma, discovery, settings, events);
    const columns = new DatasetColumnsService(prisma, discovery, queryChecks);

    const id = model.id as string;
    const stored = () => prisma.models.find((m: any) => m.id === id);
    const version = () => stored().modelVersion as number;
    const row = (kind: string, name: string) => prisma.elements.find((e: any) => e.kind === kind && (e.key === name || e.key.endsWith(`:${name}`)));
    const dataset = (name: string) => JSON.parse(JSON.stringify(stored().model.semantic_model[0].datasets.find((d: any) => d.name === name)));
    audits = () => JSON.stringify(prisma.audits);
    return {
      prisma,
      discovery,
      opened,
      modelSources,
      stored,
      row,
      dataset,
      columns,
      test: (sql: string, sourceKeys: string[]) => tester.test(id, { sql, sourceKeys }, asAdmin(USER)),
      fromQuery: (body: unknown) => authoring.createFromQuery(id, datasetFromQuerySchema.parse(body), version(), asAdmin(USER)),
      check: (fragment: unknown, elementId?: string) =>
        checks.check(id, checkElementSchema.parse({ kind: 'dataset', fragment, ...(elementId ? { elementId } : {}) }), undefined, asAdmin(USER)),
      put: (name: string, fragment: unknown, dryRun = false) =>
        authoring.replace(id, row('dataset', name).id, replaceElementSchema.parse({ fragment, dryRun }), version(), asAdmin(USER)),
      addRelationship: (fragment: unknown) => authoring.create(id, { kind: 'relationship', fragment } as never, version(), asAdmin(USER)),
      async proof(name: string) {
        await rechecks.recheck(id, row('relationship', name).id, version(), asAdmin(USER));
        const r = row('relationship', name);
        return { checkStatus: r.checkStatus, reasonCode: r.reasonCode, evidence: r.evidence as any };
      },
      drift: () => {
        const run = modelSources.map((s) => ({ key: s.key, connectionId: s.connectionId, databaseName: s.databaseName, dbType: s.dbType }));
        return readModelDrift(discovery as never, stored().model, run as never, [], [], {
          queryDatasets: { discovery, sources: run, statementTimeoutMs: 30_000 },
        } as never);
      },
    };
  }

  const count = async (database: string, table: string) => Number((await admin<{ n: string }>(database, `SELECT count(*) AS n FROM ${S}.${table}`))[0].n);
  /** Statements sent to PostgreSQL that name the schema of the fixture. */
  const overFixture = () => statements.filter((s) => s.includes(`${S}"`) || s.includes(`${S}.`));

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await admin(shopDb!, `DROP DATABASE IF EXISTS ${crmDb}`);
    await admin(shopDb!, `CREATE DATABASE ${crmDb}`);
    await admin(shopDb!, SHOP_SETUP);
    await admin(crmDb, CRM_SETUP);
    lakeEngine = await DuckDBSession.createInMemory();
    await lakeEngine.exec(`ATTACH ':memory:' AS raw; CREATE SCHEMA raw.events; CREATE TABLE raw.events.clicks (click_id BIGINT, order_id BIGINT, page VARCHAR)`);
    await lakeEngine.exec(`INSERT INTO raw.events.clicks SELECT i, (i % 20) + 1, 'home' FROM range(1, 61) t(i)`);
    // A data lake table is read by its name: the driver registers each one as a view of the session
    await lakeEngine.exec(`CREATE VIEW clicks AS SELECT * FROM raw.events.clicks`);
  });

  afterAll(async () => {
    await lakeEngine?.close();
    await admin(shopDb!, `DROP SCHEMA IF EXISTS ${S} CASCADE`);
    await admin(shopDb!, `DROP DATABASE IF EXISTS ${crmDb}`);
  });

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    statements = [];
    lakeStatements = [];
    const original = Client.prototype.query;
    jest.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: any[]) {
      statements.push(typeof args[0] === 'string' ? args[0] : String(args[0]?.text));
      return (original as any).apply(this, args);
    } as any);
  });

  afterEach(() => {
    const text = JSON.stringify(logged) + audits();
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain(ROW_MARKER);
    jest.restoreAllMocks();
  });

  it('test: a join of two PostgreSQL connections runs in DuckDB, with the inputs and the join time', async () => {
    const t = await setup();
    const res: any = await t.test(JOIN_SQL, ['shop', 'crm']);

    expect(res.status).toBe('passed');
    expect(res.reads).toEqual([
      { sourceKey: 'shop', database: shopDb, schema: S, table: 'orders' },
      { sourceKey: 'crm', database: crmDb, schema: S, table: 'customers' },
    ]);
    expect(res.columns.map((c: any) => c.name)).toEqual(['order_id', 'order_code', 'customer_id', 'total', 'email', 'segment']);
    expect(res.rowCount).toBe(80);
    expect(res.inputs).toEqual([
      { sourceKey: 'shop', table: `${S}.orders`, rows: 80, durationMs: expect.any(Number) },
      { sourceKey: 'crm', table: `${S}.customers`, rows: 40, durationMs: expect.any(Number) },
    ]);
    expect(res.joinMs).toEqual(expect.any(Number));
    // The row cap in force comes with the answer (`dataAgent.research.intermediateRowCap`)
    expect(res.inputRowCap).toBe(10_000);
    // Both connections read in a read-only session
    expect(res.readOnlySession).toBe('in_place');
    // The email column is hidden, as for a query over one source
    const email = res.columns.findIndex((c: any) => c.name === 'email');
    expect(res.columns[email].hidden).toBe(true);
    expect(res.rows.every((r: unknown[]) => r[email] === '[hidden]')).toBe(true);
    // An exact decimal stays exact
    const total = res.columns.findIndex((c: any) => c.name === 'total');
    expect(res.columns[total].dataType).toBe('numeric');

    // PostgreSQL saw one statement per table, built in code: never the query, a join or the other source
    const sent = overFixture().filter((s) => /^SELECT t\./m.test(s));
    expect(sent).toHaveLength(2);
    for (const s of sent) {
      expect(s).not.toContain(MARKER);
      expect(s).not.toMatch(/\bJOIN\b/i);
    }
    expect(sent.some((s) => s.includes('"orders"') && !s.includes('customers'))).toBe(true);
    expect(sent.some((s) => s.includes('"customers"') && !s.includes('orders'))).toBe(true);
    expect(statements.some((s) => /ATTACH/i.test(s))).toBe(false);
  });

  it('test: three sources, one of them a data lake', async () => {
    const t = await setup();
    const res: any = await t.test(THREE_SQL, ['shop', 'crm', 'lake']);
    expect(res.status).toBe('passed');
    expect(res.inputs.map((i: any) => [i.sourceKey, i.table, i.rows])).toEqual([
      ['shop', `${S}.orders`, 80],
      ['crm', `${S}.customers`, 40],
      ['lake', 'raw.events.clicks', 60],
    ]);
    expect(res.rowCount).toBe(80);
    // The lake received one statement over its table, of the columns the query uses
    expect(lakeStatements).toHaveLength(1);
    expect(lakeStatements[0]).toContain('"clicks"');
    expect(lakeStatements[0]).not.toContain('"page"');
    expect(lakeStatements[0]).not.toContain(MARKER);
  });

  it('save, check, columns and drift: the query as the source, every source key, the key proven', async () => {
    const t = await setup();
    const created = await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });

    expect(created.check).toMatchObject({ status: 'passed', reasonCode: null });
    const stored = t.dataset('order_customers');
    expect(stored.source).toBe(JOIN_SQL);
    expect(parseDatasetSource(stored, t.modelSources)).toMatchObject({ kind: 'query', engine: 'duckdb', sourceKeys: ['shop', 'crm'] });
    expect(stored.fields.map((f: any) => f.name)).toEqual(['order_id', 'order_code', 'customer_id', 'total', 'email', 'segment']);
    expect(t.row('dataset', 'order_customers')).toMatchObject({ origin: 'user', checkStatus: 'passed' });

    // The check of the stored fragment, again
    const checked: any = await t.check(stored, t.row('dataset', 'order_customers').id);
    expect(checked.valid).toBe(true);
    expect(checked.check).toMatchObject({ status: 'passed' });

    // A key that repeats in the result is found by the count in DuckDB
    const notUnique: any = await t.check({ ...stored, primary_key: ['customer_id'] }, t.row('dataset', 'order_customers').id);
    expect(notUnique.check).toMatchObject({ status: 'failed' });

    // Replace: a changed query is run with zero rows first; one that drops a field is refused, one that keeps them is stored
    const fewer = { ...stored, source: JOIN_SQL.replace('c.email, c.segment', 'c.email') };
    expect(await refusal(t.put('order_customers', fewer, true))).toMatchObject({ status: 409, code: 'QUERY_DROPS_FIELDS' });
    const narrowed = { ...stored, source: `${JOIN_SQL} AND o.total > 3` };
    await t.put('order_customers', narrowed);
    expect(t.dataset('order_customers').source).toBe(narrowed.source);
    expect(parseDatasetSource(t.dataset('order_customers'), t.modelSources)).toMatchObject({ engine: 'duckdb', sourceKeys: ['shop', 'crm'] });
    await t.put('order_customers', stored);

    // The columns route: names and types of the result, no row read from any table
    statements.length = 0;
    const columns = await t.columns.ofElement(t.stored().id, t.row('dataset', 'order_customers').id, asAdmin());
    expect(columns.columns.map((c: any) => c.name)).toEqual(['order_id', 'order_code', 'customer_id', 'total', 'email', 'segment']);
    const reads = overFixture().filter((s) => /^SELECT t\./m.test(s));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((s) => /LIMIT 0\s*$/.test(s))).toBe(true);

    // Drift: nothing changed, then a column the query needs is gone
    const calm: any = await t.drift();
    expect(calm.inconclusiveTables).toEqual([]);
    expect(calm.removedColumns).toEqual([]);
    expect(calm.changedTypes).toEqual([]);
    await admin(crmDb, `ALTER TABLE ${S}.customers RENAME COLUMN segment TO tier`);
    try {
      const drifted: any = await t.drift();
      expect(drifted.inconclusiveTables).toEqual([expect.objectContaining({ dataset: 'order_customers', sourceKind: 'query', reasonCode: 'query_column_missing' })]);
    } finally {
      await admin(crmDb, `ALTER TABLE ${S}.customers RENAME COLUMN tier TO segment`);
    }
  });

  it('proof: a relationship from a table to the dataset is proven through its relation in DuckDB', async () => {
    const t = await setup();
    await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });
    await t.addRelationship({ name: 'payment_order', from: 'payments', to: 'order_customers', from_columns: ['order_code'], to_columns: ['order_code'] });

    const p = await t.proof('payment_order');
    expect(p).toMatchObject({ checkStatus: 'passed', reasonCode: null });
    // The keys of the table were read on its connection; those of the dataset in DuckDB, from one statement per table
    expect(overFixture().some((s) => s.includes('"payments"'))).toBe(true);
    expect(overFixture().some((s) => /\bJOIN\b/i.test(s) && s.includes('customers'))).toBe(false);

    // A relationship on dense integers is never proven across sources (#645): inconclusive, as between two tables
    // Keys that match nothing: failed, never passed
    await t.fromQuery({
      sql: `SELECT o.order_id, 'x-' || o.order_code AS order_code, c.email FROM shop.${S}.orders o JOIN crm.${S}.customers c ON c.customer_id = o.customer_id WHERE o.note <> '${MARKER}'`,
      name: 'shifted',
      sourceKeys: ['shop', 'crm'],
      primaryKey: ['order_id'],
    });
    await t.addRelationship({ name: 'payment_shifted', from: 'payments', to: 'shifted', from_columns: ['order_code'], to_columns: ['order_code'] });
    expect((await t.proof('payment_shifted')).checkStatus).toBe('failed');
  });

  it.each([
    ['a DELETE', `DELETE FROM shop.${S}.orders WHERE note <> '${MARKER}'`],
    ['a DELETE in a CTE', `WITH gone AS (DELETE FROM shop.${S}.orders WHERE note <> '${MARKER}' RETURNING order_id) SELECT g.order_id FROM gone g JOIN crm.${S}.customers c ON true`],
    ['ATTACH', `ATTACH 'host=${pg.host} port=${pg.port} dbname=${shopDb}' AS pgdb (TYPE postgres)`],
    ['a file read', `SELECT * FROM read_csv('/etc/passwd') f JOIN shop.${S}.orders o ON o.note <> '${MARKER}'`],
    ['a table without its source', `SELECT o.order_id FROM ${S}.orders o JOIN crm.${S}.customers c ON c.customer_id = o.customer_id WHERE o.note <> '${MARKER}'`],
  ])('a write is blocked: %s opens no connection', async (_name, sql) => {
    const t = await setup();
    const connect = jest.spyOn(Client.prototype, 'connect');

    const res: any = await t.test(sql, ['shop', 'crm']);
    expect(['blocked', 'failed']).toContain(res.status);
    expect(res.rows).toEqual([]);
    const refused = await refusal(t.fromQuery({ sql, name: 'refused', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] }));
    expect(refused.status).toBe(422);

    expect(t.opened).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(statements).toEqual([]);
    expect(lakeStatements).toEqual([]);
    expect(t.row('dataset', 'refused')).toBeUndefined();
    jest.restoreAllMocks();
    expect(await count(shopDb!, 'orders')).toBe(80);
  });

  it('a stored query that became a write reaches no connection: the proof is inconclusive', async () => {
    const t = await setup();
    await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });
    await t.addRelationship({ name: 'payment_order', from: 'payments', to: 'order_customers', from_columns: ['order_code'], to_columns: ['order_code'] });
    const dataset = t.stored().model.semantic_model[0].datasets.find((d: any) => d.name === 'order_customers');
    dataset.source = `DELETE FROM shop.${S}.orders WHERE note <> '${MARKER}'`;
    statements.length = 0;

    expect(await t.proof('payment_order')).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY' });
    expect(overFixture()).toEqual([]);
    expect(await count(shopDb!, 'orders')).toBe(80);
  });

  it('the cap: a table over the row cap is input_too_large, named, and never a partial result', async () => {
    // The smallest cap the setting takes; `big` has 150 rows
    const t = await setup({ rowCap: 100 });
    const res: any = await t.test(BIG_SQL, ['shop', 'crm']);

    expect(res.status).toBe('inconclusive');
    expect(res.checks.find((c: any) => c.name === 'runs')).toMatchObject({ outcome: 'inconclusive', code: 'input_too_large' });
    expect(res.problems).toEqual([expect.objectContaining({ code: 'input_too_large', table: `shop.${S}.big` })]);
    expect(res.inputRowCap).toBe(100);
    expect(res.rows).toEqual([]);
    expect(res.rowCount).toBeNull();

    // Nothing is stored from a test that did not pass
    const refused = await refusal(t.fromQuery({ sql: BIG_SQL, name: 'big_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['id'] }));
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(t.row('dataset', 'big_customers')).toBeUndefined();

    // Under the cap the same connection reads
    const fine: any = await t.test(JOIN_SQL, ['shop', 'crm']);
    expect(fine.status).toBe('passed');
  });

  // ─── Second pass: the Data Agent and the Ontology Doctor ────────────────────

  /** The executor of the agent over the real discovery service, as `agent.service.ts` wires it; the model is a stub. */
  function agentOver(t: Awaited<ReturnType<typeof setup>>, rowCap?: number) {
    const model = t.stored().model;
    const discovery = withQueryDatasets(t.discovery, new QueryDatasets(model, t.modelSources), rowCap ? { rowCap } : {});
    const invoke = jest.fn().mockResolvedValue({ content: '', usage_metadata: {} });
    const emit = jest.fn();
    const tracer = { trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })) };
    // A statement over a dataset of several connections has no connection: it is sent to DuckDB's stand-in id
    const node = createExecutorNode({ invoke, bindTools: jest.fn() }, {}, discovery as never, { executeCode: jest.fn() } as any, CROSS_SOURCE_ENGINE_CONNECTION, '', emit, tracer as any);
    const state = (name: string, fullSql: string) => {
      const d = t.dataset(name);
      const view = queryDatasetView(d, t.modelSources);
      const spec = { stepId: 1, description: 'Step 1', fullSql, expectedColumns: [], notes: '', relationshipsUsed: [], datasetsUsed: [name], measureDatasets: [], groupByColumns: [] };
      return {
        plan: {
          complexity: 'simple', intent: 'x', metrics: [], dimensions: [], timeWindow: null, filters: [], grain: 'total', ambiguities: [], acceptanceChecks: [],
          shouldClarify: false, clarificationQuestions: [], confidenceLevel: 'high',
          steps: [{ id: 1, description: 'Step 1', strategy: 'sql', dependsOn: [], datasets: [name], expectedOutput: 'x' }],
        },
        querySpecs: [spec],
        joinPlan: {
          version: 2,
          relevantDatasets: [{ name, description: '', source: '', yaml: `name: ${name}\n`, ...(view ?? {}) }],
          joinPaths: [],
          notes: '',
          steps: [{ stepId: 1, strategy: 'sql', datasets: [name], bridgeDatasets: [], status: 'ok', tree: { datasets: [name], bridgeDatasets: [], edges: [] }, alternatives: [], droppedDatasets: [], warnings: [] }],
        },
        stepResults: null,
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
        databaseType: CROSS_SOURCE_ENGINE_TYPE,
      } as any;
    };
    const shown = (result: unknown) => JSON.stringify([emit.mock.calls, invoke.mock.calls, result, logged]);
    return { node, state, invoke, shown };
  }

  it('the Data Agent answers over the dataset: its tables are read one statement each, and the model\'s statement runs in DuckDB', async () => {
    const t = await setup();
    await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });
    t.opened.length = 0;
    statements.length = 0;
    const a = agentOver(t);
    const sql = 'SELECT segment, COUNT(*) AS orders FROM order_customers GROUP BY segment ORDER BY segment';

    const result = await a.node(a.state('order_customers', sql));

    expect(result.cannotAnswer ?? null).toBeNull();
    expect(result.stepResults![0].error).toBeUndefined();
    // 40 customers, 80 orders: two orders each; one customer has the marked segment
    expect(result.stepResults![0].sqlResult).toMatchObject({ rowCount: 2 });
    expect(result.executedQueries![0]).toMatchObject({ sql, queryDatasets: ['order_customers'], runnableOnSource: false, rowCount: 2 });
    // Each connection was opened, read-only, and got only a SELECT of one table built in code
    expect(new Set(t.opened)).toEqual(new Set(t.modelSources.slice(0, 2).map((s) => s.connectionId)));
    const sent = overFixture();
    expect(sent.length).toBeGreaterThan(0);
    for (const statement of sent) {
      // (a capped read is a cursor over the SELECT)
      expect(statement).toMatch(/^\s*(SELECT|DECLARE \w+ NO SCROLL CURSOR FOR\s+SELECT|FETCH|CLOSE)/i);
      expect(statement).not.toMatch(/\b(JOIN|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i);
      expect(statement).not.toContain('order_customers');
    }
    expect(a.invoke).not.toHaveBeenCalled();
    // The query of the dataset is shown nowhere; the values of the result are, to the person who asked
    expect(a.shown({ ...result, stepResults: undefined })).not.toContain(MARKER);
    expect(JSON.stringify(logged)).not.toContain(ROW_MARKER);
  });

  it('the Data Agent, a table over the row cap: "cannot answer" that names the table, never a partial result', async () => {
    const t = await setup();
    // Stored while it fitted; the cap of the answer is lower than its 150 rows
    await t.fromQuery({ sql: BIG_SQL, name: 'big_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['id'] });
    const a = agentOver(t, 100);

    const result = await a.node(a.state('big_customers', 'SELECT COUNT(*) AS n FROM big_customers'));

    expect(result.cannotAnswer).toMatchObject({ reason: 'input_truncated', missingDatasets: ['big_customers'] });
    expect(result.cannotAnswer!.detail).toContain(`${S}.big`);
    expect(result.cannotAnswer!.detail).toContain('shop');
    expect(result.stepResults![0].sqlResult).toBeUndefined();
    expect(result.executedQueries).toEqual([]);
    expect(a.shown(result)).not.toContain(MARKER);
  });

  it('the Data Agent, a stored query that became a write: refused before any connection is opened', async () => {
    const t = await setup();
    await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });
    const before = [await count(shopDb!, 'orders'), await count(crmDb, 'customers')];
    // Changed behind the routes, as a hand-edited document would be
    t.stored().model.semantic_model[0].datasets.find((d: any) => d.name === 'order_customers').source = `${JOIN_SQL}; DELETE FROM shop.${S}.orders`;
    t.opened.length = 0;
    statements.length = 0;
    const a = agentOver(t);

    const result = await a.node(a.state('order_customers', 'SELECT COUNT(*) AS n FROM order_customers'));

    expect(result.cannotAnswer).toMatchObject({ reason: 'dataset_query_refused', missingDatasets: ['order_customers'] });
    expect(t.opened).toEqual([]);
    expect(overFixture()).toEqual([]);
    expect(result.executedQueries).toEqual([]);
    expect([await count(shopDb!, 'orders'), await count(crmDb, 'customers')]).toEqual(before);
    expect(a.shown(result)).not.toContain('DELETE');
  });

  describe('the Ontology Doctor', () => {
    const run = (t: Awaited<ReturnType<typeof setup>>) => t.modelSources.map((s) => ({ key: s.key, connectionId: s.connectionId, connectionName: s.connectionName, databaseName: s.databaseName, dbType: s.dbType }));
    async function quick(t: Awaited<ReturnType<typeof setup>>) {
      const model = t.stored().model;
      const sources = run(t);
      const reads = await readQueryDatasets(t.discovery as never, { model, sources, max: 50, concurrency: 2, unavailable: new Map(), signal: new AbortController().signal, deadlineAt: Date.now() + 60_000 });
      const index = buildDependencyIndex({ model, dialect: null, conceptMappings: [], verifiedQueries: [], valueIndexFields: [], sources: sources as never });
      const checks = runQueryDatasetChecks({ model, sources, reads, index, renameSuggestion: true });
      return { model, sources, reads, index, findings: [...checks.warehouse.findings, ...checks.semanticModel.findings] };
    }

    it('quick check-up: the query runs with zero rows per table, and a healthy dataset raises nothing', async () => {
      const t = await setup();
      await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });
      statements.length = 0;

      const { reads, findings } = await quick(t);

      const [read] = reads.datasets;
      expect(read).toMatchObject({ dataset: 'order_customers', sourceKey: null, sourceKeys: ['shop', 'crm'], refusal: null, missingTables: [], existenceConfirmed: true });
      expect(read.dryRun).toMatchObject({ status: 'ok' });
      expect(findings).toEqual([]);
      // No row of a table left its connection: every read of the fixture is one with no row
      const reading = overFixture().filter((s) => /^\s*SELECT/i.test(s) && !/information_schema|pg_catalog|pg_class|pg_namespace/i.test(s));
      for (const statement of reading) expect(statement).toMatch(/LIMIT 0|WHERE 1 = 0|WHERE FALSE|WHERE 1=0/i);
    });

    it('quick check-up: a removed table of either source is reported with the source it was on', async () => {
      const t = await setup();
      await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });
      await admin(crmDb, `ALTER TABLE ${S}.customers RENAME TO customers_gone`);
      try {
        const { reads, findings } = await quick(t);
        expect(reads.datasets[0]).toMatchObject({ missingTables: [`${S}.customers`], missingSources: ['crm'] });
        const removed = findings.find((f) => f.code === 'query_table_removed')!;
        expect(removed).toMatchObject({ severity: 'breaking', subject: { kind: 'dataset', key: 'order_customers' } });
        expect(removed.evidence).toMatchObject({ tables: [`${S}.customers`], tableSources: ['crm'], sourceKey: 'crm', sourceKeys: ['shop', 'crm'], count: 1 });
        const text = findingText({ ...removed, concepts: [], affects: emptyAffects() } as never);
        expect(text.sentence).toContain(`${S}.customers (connection crm)`);
        expect(JSON.stringify(findings)).not.toContain(MARKER);
      } finally {
        await admin(crmDb, `ALTER TABLE ${S}.customers_gone RENAME TO customers`);
      }
      // Drift says the same, with the source the table was on
      await admin(crmDb, `ALTER TABLE ${S}.customers RENAME TO customers_gone`);
      try {
        const drift: any = await t.drift();
        expect(drift.removedTables).toEqual([expect.objectContaining({ dataset: 'order_customers', table: `${S}.customers`, sourceKey: 'crm', sourceKeys: ['shop', 'crm'], sourceKind: 'query' })]);
      } finally {
        await admin(crmDb, `ALTER TABLE ${S}.customers_gone RENAME TO customers`);
      }
      // And of the other source
      await admin(shopDb!, `ALTER TABLE ${S}.orders RENAME TO orders_gone`);
      try {
        const { findings } = await quick(t);
        expect(findings.find((f) => f.code === 'query_table_removed')!.evidence).toMatchObject({ tables: [`${S}.orders`], tableSources: ['shop'], sourceKey: 'shop' });
      } finally {
        await admin(shopDb!, `ALTER TABLE ${S}.orders_gone RENAME TO orders`);
      }
    });

    it('full examination: the sample and the key proof run in DuckDB; a key that repeats is found', async () => {
      const t = await setup();
      await t.fromQuery({ sql: JOIN_SQL, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] });
      const examine = async () => {
        const { model, sources, reads, index } = await quick(t);
        const gate = new ExaminationGate({ concurrency: 2, deadlineAt: Date.now() + 60_000, signal: new AbortController().signal });
        const engine = engineWarehouse(t.discovery as never);
        const ctx = { gate, warehouse: engine, warehouseOf: () => engine, engine: t.discovery as never };
        try {
          return await runQueryDatasetProofs(ctx as never, { model, sources, reads: reads.datasets, index, discovery: t.discovery as never, max: 50 });
        } finally {
          gate.close();
        }
      };
      const healthy = await examine();
      expect(healthy.findings).toEqual([]);
      expect(healthy.layer).toMatchObject({ status: 'ok' });

      // The key the person stored no longer holds: customer_id repeats in the result
      t.stored().model.semantic_model[0].datasets.find((d: any) => d.name === 'order_customers').primary_key = ['customer_id'];
      const broken = await examine();
      expect(broken.findings).toHaveLength(1);
      expect(broken.findings[0]).toMatchObject({ code: 'query_key_not_unique', subject: { kind: 'dataset', key: 'order_customers' } });
      expect(broken.findings[0].evidence).toMatchObject({ columns: ['customer_id'], sourceKeys: ['shop', 'crm'] });
      expect(broken.findings[0].evidence).not.toHaveProperty('sourceKey');
      expect(JSON.stringify(broken)).not.toContain(MARKER);
      expect(JSON.stringify(broken)).not.toContain(ROW_MARKER);
    });
  });
});
