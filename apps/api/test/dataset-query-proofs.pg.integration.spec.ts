/**
 * #673 against a real PostgreSQL: the relationship proof, the metric dry run
 * and the columns of a query dataset. The real recheck services, discovery
 * service and driver run; only Knecta's own database is a stand-in (in memory).
 *
 * It proves what a mock cannot: the counts PostgreSQL returns for a CTE built
 * from a person's query, in both directions of a relationship, that a function
 * that writes is stopped by the read-only session during a proof and during a
 * metric dry run, and that the wrapper survives awkward but read-only texts.
 *
 * Opt-in: runs only when QUERY_PROOFS_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The login must own the database. The test creates and
 * drops its own schema.
 *   QUERY_PROOFS_IT_DATABASE=qds673p POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=54693 \
 *     npx jest --config ./test/jest.config.js dataset-query-proofs.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { DatasetQueryCheckService } from '../src/semantic-models/dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { DatasetColumnsService } from '../src/semantic-models/elements/dataset-columns.service';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { MetricRecheckService } from '../src/semantic-models/elements/metric-recheck.service';
import { RelationshipRecheckService } from '../src/semantic-models/elements/relationship-recheck.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { setDatasetQuery } from '../src/semantic-models/sources/dataset-source';
import { asAdmin } from './helpers/people';

const database = process.env.QUERY_PROOFS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const S = 'qds673_proofs';
const USER = '00000000-0000-4000-8000-000000000001';
/** A literal of every query: never in a log line or an audit row. */
const MARKER = 'query_marker_673p';

const SETUP = `
  DROP SCHEMA IF EXISTS ${S} CASCADE;
  CREATE SCHEMA ${S};
  CREATE TABLE ${S}.customers (customer_id int PRIMARY KEY, email text, segment text);
  INSERT INTO ${S}.customers SELECT i, 'p' || i || '@example.com', 'retail' FROM generate_series(1, 40) i;
  CREATE TABLE ${S}.orders (order_id int PRIMARY KEY, customer_id int, total numeric(12, 2));
  INSERT INTO ${S}.orders SELECT i, (i % 40) + 1, i * 1.5 FROM generate_series(1, 80) i;
  CREATE TABLE ${S}.audit_trail (note text);
  CREATE FUNCTION ${S}.leave_a_trace() RETURNS text LANGUAGE plpgsql AS
    $f$ BEGIN INSERT INTO ${S}.audit_trail VALUES ('written'); RETURN 'traced'; END $f$;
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

const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const fields = (...names: string[]) => names.map((name) => ({ name, expression: expression(name) }));

const CUSTOMERS_SQL = `SELECT c.customer_id, c.email, c.segment FROM ${S}.customers c WHERE c.segment <> '${MARKER}'`;
/** Ids that no order holds. */
const SHIFTED_SQL = `SELECT c.customer_id + 1000 AS customer_id, c.email, c.segment FROM ${S}.customers c WHERE c.segment <> '${MARKER}'`;
const ORDERS_SQL = `SELECT o.order_id, o.customer_id, o.total FROM ${S}.orders o WHERE o.order_id > 0 AND '${MARKER}' <> ''`;
const TRACE_SQL = `SELECT c.customer_id, c.email, ${S}.leave_a_trace() AS segment FROM ${S}.customers c WHERE c.segment <> '${MARKER}'`;

const query = (name: string, sql: string, primaryKey: string[], names: string[]) => {
  const dataset: any = { name, source: 'x', primary_key: primaryKey, fields: fields(...names) };
  setDatasetQuery(dataset, sql, ['shop']);
  return dataset;
};
const table = (name: string, primaryKey: string[], names: string[]) => ({
  name,
  source: `${database}.${S}.${name}`,
  primary_key: primaryKey,
  fields: fields(...names),
});

const ORDERS = () => table('orders', ['order_id'], ['order_id', 'customer_id', 'total']);
const CUSTOMERS = () => table('customers', ['customer_id'], ['customer_id', 'email', 'segment']);
/** The key is `email`, so the uniqueness of `customer_id` is counted, not taken from the document. */
const CUSTOMER_Q = (sql = CUSTOMERS_SQL) => query('customer_q', sql, ['email'], ['customer_id', 'email', 'segment']);
const ORDERS_Q = () => query('orders_q', ORDERS_SQL, ['order_id'], ['order_id', 'customer_id', 'total']);

const rel = (name: string, from: string, to: string, column = 'customer_id') => ({ name, from, to, from_columns: [column], to_columns: [column] });

describeIfDb('Proofs, metric dry runs and columns of query datasets (PostgreSQL integration, #673)', () => {
  jest.setTimeout(120_000);

  let logged: unknown[];
  let statements: string[];
  let audits: () => string;

  async function setup(datasets: any[], relationships: any[] = [], metrics: any[] = []) {
    const connection = {
      id: randomUUID(),
      name: 'it',
      dbType: 'postgresql',
      host: pg.host,
      port: pg.port,
      databaseName: database,
      // The owner of the tables: only the read-only session stands between a query and a write
      username: pg.user,
      encryptedCredential: encrypt(pg.password, getEncryptionKey()),
      useSsl: false,
      options: null,
      updatedAt: new Date(),
    };
    const prisma: any = createFakePrisma();
    prisma.dataConnection = { findUnique: async () => connection };
    prisma.ontology = { findMany: async () => [] };
    const discovery = new DiscoveryService(prisma);
    const document = { version: '0.1.1', semantic_model: [{ name: 'shop', description: 'Shop', datasets, relationships, metrics }] };
    const checked = checkOssieDocument(document);
    const sourceRows = [{ key: 'shop', connectionId: connection.id, databaseName: database, connection: { name: 'it', dbType: 'postgresql' } }];
    const model = await prisma.semanticModel.create({
      data: { name: 'shop', model: checked.document, modelVersion: 1, connectionId: connection.id, databaseName: database, connection: { dbType: 'postgresql' }, sources: sourceRows },
    });
    const elements = new SemanticModelElementsService(prisma);
    await elements.ensureRows(model.id);
    const settings: any = { getSettings: async () => ({ semanticModel: { queryDatasets: {} }, dataAgent: {} }) };
    const events: any = { emit: jest.fn() };
    const sources: any = {
      sourcesOf: async () => [{ key: 'shop', connectionId: connection.id, connectionName: 'it', dbType: 'postgresql', databaseName: database! }],
    };
    const queryChecks = new DatasetQueryCheckService(new DatasetQueryTestService(prisma, discovery, sources, settings, new SourceChoiceService(prisma as any, {} as never)));
    const id = model.id as string;
    const stored = () => prisma.models.find((m: any) => m.id === id);
    const row = (kind: string, name: string) => prisma.elements.find((e: any) => e.kind === kind && (e.key === name || e.key.endsWith(`:${name}`)));
    const relationships_ = new RelationshipRecheckService(prisma, discovery, settings, events);
    const metricChecks = new MetricRecheckService(prisma, discovery, settings, events);
    audits = () => JSON.stringify(prisma.audits);
    return {
      prisma,
      discovery,
      id,
      stored,
      row,
      columns: new DatasetColumnsService(prisma, discovery, queryChecks),
      async proof(name: string) {
        await relationships_.recheck(id, row('relationship', name).id, stored().modelVersion, asAdmin(USER));
        const r = row('relationship', name);
        return { checkStatus: r.checkStatus, reasonCode: r.reasonCode, evidence: r.evidence as any };
      },
      async metric(name: string) {
        await metricChecks.recheck(id, row('metric', name).id, stored().modelVersion, asAdmin(USER));
        const r = row('metric', name);
        return { checkStatus: r.checkStatus, reasonCode: r.reasonCode, evidence: r.evidence as any };
      },
    };
  }

  const count = async (name: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${S}.${name}`))[0].n);
  /** Statements sent to PostgreSQL that read one of the tables of the fixture. */
  const overFixture = () => statements.filter((s) => s.includes(S));

  beforeAll(() => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  beforeEach(async () => {
    await admin(SETUP);
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    statements = [];
    const original = Client.prototype.query;
    jest.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: any[]) {
      statements.push(typeof args[0] === 'string' ? args[0] : String(args[0]?.text));
      return (original as any).apply(this, args);
    } as any);
  });

  afterEach(() => {
    expect(JSON.stringify(logged)).not.toContain(MARKER);
    expect(audits()).not.toContain(MARKER);
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await admin(`DROP SCHEMA IF EXISTS ${S} CASCADE`);
  });

  describe('relationship proof', () => {
    it('table to query: passes, with the counts of the data', async () => {
      const t = await setup([ORDERS(), CUSTOMER_Q()], [rel('r', 'orders', 'customer_q')]);
      const p = await t.proof('r');

      expect(p).toMatchObject({ checkStatus: 'passed', reasonCode: null });
      expect(p.evidence).toMatchObject({
        uniqueness: { status: 'unique', keyRows: 40, keyDistinct: 40 },
        containment: { fromRows: 80, fromDistinct: 40, matchedDistinct: 40 },
        orphanRows: 0,
      });
      expect(overFixture().filter((s) => s.includes('knecta_to_rows AS (')).length).toBeGreaterThan(0);
    });

    it('query to table: passes, with the counts of the data', async () => {
      const t = await setup([ORDERS_Q(), CUSTOMERS()], [rel('r', 'orders_q', 'customers')]);
      const p = await t.proof('r');

      expect(p).toMatchObject({ checkStatus: 'passed', reasonCode: null });
      expect(p.evidence.containment).toMatchObject({ fromRows: 80, fromDistinct: 40, matchedDistinct: 40 });
      expect(p.evidence.orphanRows).toBe(0);
      expect(overFixture().filter((s) => s.includes('knecta_from_rows AS (')).length).toBeGreaterThan(0);
    });

    it('query to query: both CTEs stand in one statement', async () => {
      const t = await setup([ORDERS_Q(), CUSTOMER_Q()], [rel('r', 'orders_q', 'customer_q')]);
      const p = await t.proof('r');
      expect(p.checkStatus).toBe('passed');
      expect(overFixture().some((s) => s.includes('knecta_from_rows AS (') && s.includes('knecta_to_rows AS ('))).toBe(true);
    });

    it('keys that do not match: failed, join_empty', async () => {
      const t = await setup([ORDERS(), CUSTOMER_Q(SHIFTED_SQL)], [rel('r', 'orders', 'customer_q')]);
      expect(await t.proof('r')).toMatchObject({ checkStatus: 'failed', reasonCode: 'join_empty' });
    });

    it('a target column that repeats in the result of the query: inconclusive, target_not_unique', async () => {
      const t = await setup([CUSTOMERS(), ORDERS_Q()], [rel('r', 'customers', 'orders_q')]);
      const p = await t.proof('r');
      expect(p).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'target_not_unique' });
      expect(p.evidence.uniqueness).toMatchObject({ status: 'not_unique', keyRows: 80, keyDistinct: 40 });
    });

    it('a function that writes, called by the query: stopped by the read-only session, nothing written', async () => {
      const t = await setup([ORDERS(), CUSTOMER_Q(TRACE_SQL)], [rel('r', 'orders', 'customer_q')]);
      const p = await t.proof('r');

      expect(p).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY' });
      expect(overFixture().some((s) => s.includes('leave_a_trace'))).toBe(true);
      expect(await count('audit_trail')).toBe(0);
    });

    it('a stored DELETE reaches no statement', async () => {
      const t = await setup([ORDERS(), CUSTOMER_Q()], [rel('r', 'orders', 'customer_q')]);
      const dataset = t.stored().model.semantic_model[0].datasets.find((d: any) => d.name === 'customer_q');
      setDatasetQuery(dataset, `DELETE FROM ${S}.orders WHERE total > 0 AND '${MARKER}' <> ''`, ['shop']);

      expect(await t.proof('r')).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY' });
      expect(overFixture()).toEqual([]);
      expect(await count('orders')).toBe(80);
    });

    it.each([
      ['a CTE named like the wrapper', `WITH knecta_from_rows AS (SELECT c.customer_id, c.email, c.segment FROM ${S}.customers c) SELECT * FROM knecta_from_rows WHERE segment <> '${MARKER}'`],
      ['a CTE named like the other wrapper', `WITH knecta_to_rows AS (SELECT c.customer_id, c.email, c.segment FROM ${S}.customers c) SELECT * FROM knecta_to_rows WHERE segment <> '${MARKER}'`],
      ['a line comment at the end', `${CUSTOMERS_SQL} -- ) ; DELETE FROM ${S}.orders`],
      ['a trailing semicolon', `${CUSTOMERS_SQL};`],
      ['a semicolon followed by a comment', `${CUSTOMERS_SQL}; -- done`],
      ['a comment that looks like a way out', `${CUSTOMERS_SQL} /* ) SELECT 1; DELETE FROM ${S}.orders; -- */`],
    ])('the wrapper holds with %s', async (_label, sql) => {
      const t = await setup([ORDERS_Q(), CUSTOMER_Q(sql)], [rel('r', 'orders_q', 'customer_q')]);
      const p = await t.proof('r');

      expect(p).toMatchObject({ checkStatus: 'passed', reasonCode: null });
      expect(p.evidence.containment).toMatchObject({ fromRows: 80, matchedDistinct: 40 });
      expect(await count('orders')).toBe(80);
    });
  });

  describe('metric dry run', () => {
    const metric = (name: string, sql: string) => ({ name, expression: expression(sql), description: name });

    it('a metric over a query dataset passes, its query read in brackets under the dataset name', async () => {
      const t = await setup([ORDERS_Q()], [], [metric('revenue', 'SUM(orders_q.total * 2)')]);
      expect(await t.metric('revenue')).toMatchObject({ checkStatus: 'passed', reasonCode: null });
      expect(overFixture().some((s) => s.startsWith('EXPLAIN') && s.includes(MARKER))).toBe(true);
    });

    const twoDatasets = [metric('per_customer', 'SUM(orders.total) / NULLIF(COUNT(DISTINCT customer_q.customer_id), 0)')];

    it('over a table and a query dataset with a relationship: the join path check and the dry run pass', async () => {
      const t = await setup([ORDERS(), CUSTOMER_Q()], [rel('r', 'orders', 'customer_q')], twoDatasets);
      const m = await t.metric('per_customer');
      expect(m).toMatchObject({ checkStatus: 'passed', reasonCode: null });
      expect(m.evidence.checks).toMatchObject({ join_path: 'passed' });
    });

    it('the same without a relationship: no join path', async () => {
      const t = await setup([ORDERS(), CUSTOMER_Q()], [], twoDatasets);
      const m = await t.metric('per_customer');
      expect(m.checkStatus).toBe('failed');
      expect(m.evidence.checks).toMatchObject({ join_path: 'failed' });
    });

    it('a function that writes, called by the query: not passed, nothing written', async () => {
      const t = await setup([CUSTOMER_Q(TRACE_SQL)], [], [metric('traced', 'COUNT(DISTINCT customer_q.segment) * 1.0 / NULLIF(COUNT(*), 0)')]);
      const m = await t.metric('traced');
      expect(m.checkStatus).not.toBe('passed');
      expect(overFixture().some((s) => s.includes('leave_a_trace'))).toBe(true);
      expect(await count('audit_trail')).toBe(0);
    });

    it('a stored DELETE reaches no statement', async () => {
      const t = await setup([ORDERS_Q()], [], [metric('revenue', 'SUM(orders_q.total * 2)')]);
      setDatasetQuery(t.stored().model.semantic_model[0].datasets[0], `DELETE FROM ${S}.orders WHERE '${MARKER}' <> ''`, ['shop']);
      expect(await t.metric('revenue')).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY' });
      expect(overFixture()).toEqual([]);
      expect(await count('orders')).toBe(80);
    });
  });

  describe('columns of a query dataset', () => {
    const STAR = `SELECT * FROM ${S}.customers WHERE segment <> '${MARKER}'`;
    const names = (r: { columns: { name: string }[] }) => r.columns.map((c) => c.name);

    it('are read once per model version; a missing column and a new version are read again', async () => {
      const t = await setup([query('star', STAR, ['customer_id'], ['customer_id', 'email', 'segment'])]);
      const elementId = t.row('dataset', 'star').id;
      const runs = () => overFixture().filter((s) => s.includes('LIMIT 0')).length;

      const first = await t.columns.ofElement(t.id, elementId, asAdmin());
      expect(first).toMatchObject({ sourceKind: 'query', cached: false });
      expect(first.columns).toEqual([
        { name: 'customer_id', dataType: 'integer' },
        { name: 'email', dataType: 'text' },
        { name: 'segment', dataType: 'text' },
      ]);
      expect(runs()).toBe(1);

      await admin(`ALTER TABLE ${S}.customers ADD COLUMN tier text`);
      const second = await t.columns.ofElement(t.id, elementId, asAdmin());
      expect(second.cached).toBe(true);
      expect(runs()).toBe(1);

      // "No such column" is never answered from memory
      const dataset = t.stored().model.semantic_model[0].datasets[0];
      const looked = await t.columns.queryColumns({ id: t.id, modelVersion: 1 }, dataset, undefined, 'tier');
      expect(looked).toMatchObject({ status: 'found', cached: false });
      expect(runs()).toBe(2);

      await admin(`ALTER TABLE ${S}.customers ADD COLUMN region text`);
      t.stored().modelVersion = 2;
      const third = await t.columns.ofElement(t.id, elementId, asAdmin());
      expect(third).toMatchObject({ modelVersion: 2, cached: false });
      expect(names(third)).toEqual(['customer_id', 'email', 'segment', 'tier', 'region']);
      expect(runs()).toBe(3);
    });
  });
});
