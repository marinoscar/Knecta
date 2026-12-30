/**
 * #673 against a real PostgreSQL: the readers of a model work with a dataset
 * whose source is a query. Drift, the value index, import, export and the
 * tables that are not in the model run through the real services, the real
 * discovery service and the real driver; only Knecta's own database is a
 * stand-in (in memory).
 *
 * It proves what a mock cannot: the result columns and types PostgreSQL
 * reports for a query after its tables change, the values a low-cardinality
 * column of a query holds, and that a function that writes is stopped by the
 * read-only session.
 *
 * Opt-in: runs only when QUERY_READERS_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The login must be allowed to create roles. The test
 * creates and drops its own schema and role.
 *   QUERY_READERS_IT_DATABASE=qds673 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=54673 \
 *     npx jest --config ./test/jest.config.js dataset-query-readers.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { exportToOssie03 } from '../src/semantic-models/agent/osi/ossie-03';
import { AuthoringTablesService } from '../src/semantic-models/authoring-tables/authoring-tables.service';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { SemanticModelInterchangeService } from '../src/semantic-models/interchange/semantic-model-interchange.service';
import { SemanticModelRegenerationService } from '../src/semantic-models/regeneration/regeneration.service';
import { prepareDatasetRelation, withDatasetRelation } from '../src/semantic-models/sources/dataset-relation-session';
import { isQueryDataset, setDatasetQuery, statedSourceKeys } from '../src/semantic-models/sources/dataset-source';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { hashSemanticModel } from '../src/semantic-models/utils/semantic-model-hash';
import { asAdmin } from './helpers/people';

const database = process.env.QUERY_READERS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const SCHEMA = 'qds673_fixture';
const ROLE = 'qds673_reader';
const ROLE_PASSWORD = randomUUID();
const ONTOLOGY = randomUUID();
/** A value of a row and a literal of a query: neither may reach a log line or an audit row. */
const ROW_MARKER = 'row_marker_673e';
const QUERY_MARKER = 'query_marker_673b';

const DROP = `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
    EXECUTE 'DROP OWNED BY ${ROLE}'; EXECUTE 'DROP ROLE ${ROLE}';
  END IF;
END $$;`;

const SETUP = `
  CREATE SCHEMA ${SCHEMA};
  CREATE TABLE ${SCHEMA}.customers (customer_id int PRIMARY KEY, email varchar(200), segment text, city text, joined date);
  INSERT INTO ${SCHEMA}.customers
    SELECT i, 'person' || i || '@example.com', CASE WHEN i % 4 = 0 THEN '${ROW_MARKER}' ELSE 'retail' END, 'city ' || i, DATE '2026-01-01' + i
    FROM generate_series(1, 40) AS i;
  CREATE TABLE ${SCHEMA}.orders (order_id int PRIMARY KEY, customer_id int, total numeric(12, 2));
  INSERT INTO ${SCHEMA}.orders SELECT i, (i % 40) + 1, i * 1.5 FROM generate_series(1, 80) AS i;
  CREATE TABLE ${SCHEMA}.regions (region_id int PRIMARY KEY, region text);
  INSERT INTO ${SCHEMA}.regions VALUES (1, 'north'), (2, 'south');
  CREATE TABLE ${SCHEMA}.audit_trail (note text);
  CREATE FUNCTION ${SCHEMA}.leave_a_trace() RETURNS text LANGUAGE plpgsql AS
    $f$ BEGIN INSERT INTO ${SCHEMA}.audit_trail VALUES ('written'); RETURN 'traced'; END $f$;
  CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}';
  GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE};
  GRANT SELECT ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${ROLE};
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

/** Every column of customers, whatever they are: a dropped column leaves the result, a new one joins it. */
const STAR_SQL = `SELECT * FROM ${SCHEMA}.customers WHERE segment <> '${QUERY_MARKER}'`;
/** Named columns: a dropped one makes the query fail. */
const NAMED_SQL = `SELECT c.customer_id, c.city FROM ${SCHEMA}.customers c WHERE c.segment <> '${QUERY_MARKER}'`;
const REGIONS_SQL = `SELECT r.region_id, r.region FROM ${SCHEMA}.regions r WHERE r.region <> '${QUERY_MARKER}'`;
const TRACE_SQL = `SELECT c.customer_id, ${SCHEMA}.leave_a_trace() AS trace FROM ${SCHEMA}.customers c WHERE c.segment <> '${QUERY_MARKER}'`;
const WRITE_SQL = `WITH gone AS (DELETE FROM ${SCHEMA}.orders WHERE total > 0 RETURNING order_id, total) SELECT order_id, total FROM gone WHERE total <> 673`;

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

describeIfDb('The readers of a model and a dataset from a query (PostgreSQL integration, #673)', () => {
  jest.setTimeout(120_000);

  let logged: unknown[];

  async function setup(login: 'owner' | 'reader' = 'reader', extraQueries: Record<string, string> = {}) {
    const connection = {
      id: randomUUID(),
      name: 'it',
      dbType: 'postgresql',
      host: pg.host,
      port: pg.port,
      databaseName: database,
      username: login === 'reader' ? ROLE : pg.user,
      encryptedCredential: encrypt(login === 'reader' ? ROLE_PASSWORD : pg.password, getEncryptionKey()),
      useSsl: false,
      options: null,
      updatedAt: new Date(),
    };
    const prisma: any = createFakePrisma();
    prisma.dataConnection = { findUnique: async () => connection };
    prisma.ontology = { findMany: async () => [] };
    const discovery = new DiscoveryService(prisma);
    const sources = [{ key: 'shop', connectionId: connection.id, connectionName: 'it', dbType: 'postgresql', databaseName: database! }];

    /** A query dataset whose fields are the live result columns, with the types PostgreSQL reports. */
    const queryDataset = async (name: string, sql: string, key: string) => {
      const dataset: any = { name, source: 'placeholder', primary_key: [key], fields: [] };
      setDatasetQuery(dataset, sql, ['shop']);
      const prepared = prepareDatasetRelation(dataset, sources);
      if (!prepared.ok) throw new Error(`fixture query refused: ${prepared.reasonCode}`);
      const columns = await withDatasetRelation(discovery, prepared, { statementTimeoutMs: 30_000 }, (s) => s.columns());
      dataset.fields = columns.map((c) => {
        const field: any = { name: c.name, expression: expression(c.name) };
        setKnectaValues(field, { data_type: c.dataType });
        return field;
      });
      return dataset;
    };

    const datasets: any[] = [
      {
        name: 'orders',
        source: `${database}.${SCHEMA}.orders`,
        primary_key: ['order_id'],
        fields: [{ name: 'order_id', expression: expression('order_id') }, { name: 'customer_id', expression: expression('customer_id') }, { name: 'total', expression: expression('total') }],
      },
      await queryDataset('customer_star', STAR_SQL, 'customer_id'),
      await queryDataset('customer_named', NAMED_SQL, 'customer_id'),
      await queryDataset('region_view', REGIONS_SQL, 'region_id'),
    ];
    for (const [name, sql] of Object.entries(extraQueries)) datasets.push(await queryDataset(name, sql, 'customer_id'));
    const document = { version: '0.1.1', semantic_model: [{ name: 'shop', description: 'Shop', datasets, relationships: [], metrics: [] }] };
    const sourceRows = [{ key: 'shop', connectionId: connection.id, databaseName: database, connection: { name: 'it', dbType: 'postgresql' } }];
    const model = await prisma.semanticModel.create({
      data: { name: 'shop', model: checkOssieDocument(document).document, modelVersion: 1, connectionId: connection.id, databaseName: database, connection: { dbType: 'postgresql' }, sources: sourceRows },
    });

    const settings: any = { getSettings: async () => ({ semanticModel: { queryDatasets: {} }, dataAgent: {} }) };
    const regeneration = new SemanticModelRegenerationService(prisma, discovery, {} as any, {} as any, {} as any, settings);
    const interchange = new SemanticModelInterchangeService(prisma, discovery, { emit: jest.fn() } as any, settings);
    const tables = new AuthoringTablesService(prisma, discovery, new SourceChoiceService(prisma, {} as never));

    // The value index reads the ontology of the model; its own tables are spies
    const indexPrisma: any = {
      ontology: { findUnique: async () => ({ id: ONTOLOGY, status: 'ready', semanticModel: { model: prisma.models.find((m: any) => m.id === model.id).model, sources: sourceRows } }) },
      ontologyFieldValue: { deleteMany: jest.fn(), createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      ontologyFieldValueStat: { deleteMany: jest.fn(), upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (work: any) =>
        // The row lock of a write reads the status of the ontology
        typeof work === 'function' ? work({ ...indexPrisma, $queryRaw: jest.fn(async () => [{ status: 'ready' }]) }) : [],
      ),
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const valueIndex = new ValueIndexService(indexPrisma, discovery, settings);
    const stat = (dataset: string, field: string) =>
      indexPrisma.ontologyFieldValueStat.upsert.mock.calls
        .map((c: any[]) => c[0])
        .find((a: any) => a.where.ontologyId_datasetName_fieldName.datasetName === dataset && a.where.ontologyId_datasetName_fieldName.fieldName === field)?.create;
    const values = (dataset: string, field: string) =>
      indexPrisma.ontologyFieldValue.createMany.mock.calls
        .flatMap((c: any[]) => c[0].data)
        .filter((v: any) => v.datasetName === dataset && v.fieldName === field)
        .map((v: any) => v.value)
        .sort();

    const id = model.id as string;
    const stored = () => prisma.models.find((m: any) => m.id === id);
    return { prisma, discovery, id, stored, sourceRows, connection, regeneration, interchange, tables, valueIndex, stat, values, settings };
  }

  const count = async (table: string) => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.${table}`))[0].n);

  beforeAll(() => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  beforeEach(async () => {
    await admin(DROP);
    await admin(SETUP);
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
  });

  afterEach(() => {
    // No log line holds a query, a row value or a database message with either
    const all = JSON.stringify(logged);
    expect(all).not.toContain(QUERY_MARKER);
    expect(all).not.toContain(ROW_MARKER);
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await admin(DROP);
  });

  describe('drift', () => {
    it('nothing changed: every query dataset is checked and nothing is reported', async () => {
      const t = await setup();
      const out: any = await t.regeneration.drift(t.id, asAdmin());
      expect(out.inconclusiveTables).toEqual([]);
      expect(out).toMatchObject({ removedTables: [], removedColumns: [], changedTypes: [], newColumns: [] });
      // A query adds no table: `customers` and `regions` are read only by queries, so they are still not in the model
      expect(out.newTables.map((n: any) => n.table).sort()).toEqual([`${SCHEMA}.audit_trail`, `${SCHEMA}.customers`, `${SCHEMA}.regions`]);
      expect(out.newTables.every((n: any) => n.sourceKind === undefined)).toBe(true);
    });

    it('reports a removed table, a missing column, a changed type and a new column of a query dataset', async () => {
      const t = await setup();
      await admin(`
        ALTER TABLE ${SCHEMA}.customers DROP COLUMN city;
        ALTER TABLE ${SCHEMA}.customers ALTER COLUMN joined TYPE timestamp;
        ALTER TABLE ${SCHEMA}.customers ADD COLUMN tier text;
        DROP TABLE ${SCHEMA}.regions;
      `);
      const out: any = await t.regeneration.drift(t.id, asAdmin());

      expect(out.removedTables).toEqual([expect.objectContaining({ dataset: 'region_view', table: `${SCHEMA}.regions`, sourceKind: 'query' })]);
      expect(out.removedColumns).toEqual([expect.objectContaining({ dataset: 'customer_star', column: 'city', sourceKind: 'query', table: '' })]);
      expect(out.changedTypes).toEqual([expect.objectContaining({ dataset: 'customer_star', column: 'joined', modelType: 'date', sourceKind: 'query' })]);
      expect(out.changedTypes[0].liveType).toMatch(/^timestamp/);
      expect(out.newColumns).toEqual([expect.objectContaining({ dataset: 'customer_star', column: 'tier', sourceKind: 'query' })]);

      // Not checked, each with its reason: the table is gone; the named column is gone, so the query fails
      const reasons = Object.fromEntries(out.inconclusiveTables.map((i: any) => [i.dataset, [i.reasonCode, i.sourceKind]]));
      expect(reasons).toEqual({ region_view: ['query_table_missing', 'query'], customer_named: ['query_column_missing', 'query'] });
      expect(out.status).not.toBe('checked');
      expect(JSON.stringify(out)).not.toContain(QUERY_MARKER);
    });

    it('a login that may not read a table of the query: not checked, permission_denied', async () => {
      const t = await setup();
      // The catalog of PostgreSQL lists the table (the login keeps another right on it), the query may not read it
      await admin(`REVOKE SELECT ON ${SCHEMA}.regions FROM ${ROLE}; GRANT INSERT ON ${SCHEMA}.regions TO ${ROLE}`);
      const out: any = await t.regeneration.drift(t.id, asAdmin());
      expect(out.inconclusiveTables).toEqual([expect.objectContaining({ dataset: 'region_view', reasonCode: 'permission_denied', sourceKind: 'query' })]);
      expect(out.removedTables).toEqual([]);
      expect(out.status).not.toBe('checked');
    });
  });

  describe('tables that are not in the model', () => {
    it('lists a table that only a query reads, and not a table dataset', async () => {
      const t = await setup();
      const out = await t.tables.listAvailable(t.id, { schema: SCHEMA, page: 1, pageSize: 50 } as any, asAdmin());
      const names = out.items.map((i: any) => i.table).sort();
      expect(names).toEqual(['audit_trail', 'customers', 'regions']);
    });
  });

  describe('value index', () => {
    it('holds the values of a low-cardinality field of a query dataset and skips a denied one', async () => {
      const t = await setup();
      await t.valueIndex.build(ONTOLOGY);

      expect(t.values('customer_star', 'segment')).toEqual(['retail', ROW_MARKER].sort());
      expect(t.stat('customer_star', 'segment')).toMatchObject({ indexed: true, distinctCount: 2, reasonSkipped: null });
      expect(t.values('region_view', 'region')).toEqual(['north', 'south']);
      // `email` matches a deny pattern: no statement, no value
      expect(t.stat('customer_star', 'email')).toMatchObject({ indexed: false, reasonSkipped: 'deny_pattern' });
      expect(t.values('customer_star', 'email')).toEqual([]);
      // A date is not text, a key is not indexed
      expect(t.stat('customer_star', 'joined').indexed).toBe(false);
      expect(t.stat('customer_star', 'customer_id').indexed).toBe(false);
    });

    it('stores the dates a time field covers, of a table and of a query dataset, and logs none (#854)', async () => {
      const t = await setup();
      const datasets = t.stored().model.semantic_model[0].datasets;
      const view = datasets.find((d: any) => d.name === 'customer_star');
      view.fields.find((f: any) => f.name === 'joined').dimension = { is_time: true };
      datasets.push({
        name: 'customers',
        source: `${database}.${SCHEMA}.customers`,
        primary_key: ['customer_id'],
        fields: [{ name: 'joined', expression: expression('joined'), dimension: { is_time: true } }],
      });
      expect(await t.valueIndex.build(ONTOLOGY)).toMatchObject({ rangesRead: 2, rangesFailed: 0 });
      for (const dataset of ['customers', 'customer_star']) {
        expect(t.stat(dataset, 'joined')).toMatchObject({ indexed: false, reasonSkipped: 'time', rangeMin: '2026-01-02', rangeMax: '2026-02-10' });
      }
      expect(JSON.stringify(logged)).not.toMatch(/2026-01-02|2026-02-10/);
    });

    it('the value cap holds for a field of a query dataset', async () => {
      const t = await setup();
      t.settings.getSettings = async () => ({ semanticModel: {}, dataAgent: { valueIndex: { maxValuesPerField: 10 } } });
      await t.valueIndex.build(ONTOLOGY);
      // 40 cities against a cap of 10
      expect(t.stat('customer_star', 'city')).toMatchObject({ indexed: false });
      expect(t.values('customer_star', 'city')).toEqual([]);
      expect(t.values('customer_star', 'segment')).toHaveLength(2);
    });

    it('a query whose function writes is stopped by the read-only session, also for the owner of the tables', async () => {
      const t = await setup('owner', { traced: TRACE_SQL });
      await t.valueIndex.build(ONTOLOGY);
      expect(await count('audit_trail')).toBe(0);
      expect(t.stat('traced', 'trace')).toMatchObject({ indexed: false });
      expect(t.values('traced', 'trace')).toEqual([]);
      // The other datasets are indexed all the same
      expect(t.values('customer_star', 'segment')).toHaveLength(2);
    });

    it('a stored query that no longer passes the rules is skipped with a reason and nothing is sent', async () => {
      const t = await setup('owner');
      const dataset = t.stored().model.semantic_model[0].datasets.find((d: any) => d.name === 'region_view');
      setDatasetQuery(dataset, `DELETE FROM ${SCHEMA}.regions WHERE region <> '${QUERY_MARKER}'`, ['shop']);
      await t.valueIndex.build(ONTOLOGY);
      expect(t.stat('region_view', 'region')).toMatchObject({ indexed: false, reasonSkipped: 'query_not_read_only' });
      expect(await count('regions')).toBe(2);
    });
  });

  describe('import', () => {
    const withQuery = (t: any, sql: string, extra: Record<string, unknown> = {}) => {
      const document = JSON.parse(JSON.stringify(t.stored().model));
      document.semantic_model[0].datasets.push({
        name: 'imported_view',
        source: sql,
        primary_key: ['order_id'],
        fields: [{ name: 'order_id', expression: expression('order_id') }, { name: 'total', expression: expression('total') }],
        ...extra,
      });
      return document;
    };

    it('refuses a document whose query writes data, on a dry run and on apply, and runs nothing', async () => {
      const t = await setup('owner');
      const opened = jest.spyOn(t.discovery, 'openReadOnlySession');
      const executed = jest.spyOn(t.discovery, 'executeQuery');
      const before = JSON.stringify(t.stored());
      const document = withQuery(t, WRITE_SQL);

      const dry: any = await t.interchange.importDocument(t.id, { document, mode: 'replace', dryRun: true }, 1, asAdmin('user-1'));
      expect(dry.valid).toBe(false);
      expect(dry.problems).toEqual([expect.objectContaining({ code: 'QUERY_NOT_READ_ONLY', element: { kind: 'dataset', key: 'imported_view' } })]);

      const applied = await refusal(t.interchange.importDocument(t.id, { document, mode: 'replace' }, 1, asAdmin('user-1')));
      expect(applied).toMatchObject({ status: 422, code: 'IMPORT_INVALID' });
      expect(applied.details.problems[0]).toMatchObject({ code: 'QUERY_NOT_READ_ONLY' });

      expect(await count('orders')).toBe(80);
      expect(opened).not.toHaveBeenCalled();
      expect(executed).not.toHaveBeenCalled();
      expect(JSON.stringify(t.stored())).toBe(before);
      expect(JSON.stringify([dry.problems, applied])).not.toContain('DELETE');
    });

    it('refuses a query over a table the database does not have, and one without a primary key', async () => {
      const t = await setup();
      const missing: any = await t.interchange.importDocument(
        t.id,
        { document: withQuery(t, `SELECT g.order_id, g.total FROM ${SCHEMA}.ghost g`), mode: 'replace', dryRun: true },
        1,
        asAdmin('user-1'),
      );
      expect(missing.valid).toBe(false);
      expect(missing.problems).toEqual([expect.objectContaining({ code: 'QUERY_TABLE_NOT_FOUND', element: { kind: 'dataset', key: 'imported_view' } })]);

      const keyless: any = await t.interchange.importDocument(
        t.id,
        { document: withQuery(t, `SELECT o.order_id, o.total FROM ${SCHEMA}.orders o`, { primary_key: [] }), mode: 'replace', dryRun: true },
        1,
        asAdmin('user-1'),
      );
      expect(keyless.problems).toEqual([expect.objectContaining({ code: 'PRIMARY_KEY_REQUIRED' })]);
    });

    it('applies a read-only query without running it', async () => {
      const t = await setup();
      const opened = jest.spyOn(t.discovery, 'openReadOnlySession');
      const sql = `SELECT o.order_id, o.total FROM ${SCHEMA}.orders o WHERE o.total <> 673`;
      const out: any = await t.interchange.importDocument(t.id, { document: withQuery(t, sql), mode: 'replace' }, 1, asAdmin('user-1'));
      expect(out).toMatchObject({ valid: true, modelVersion: 2 });
      const dataset = t.stored().model.semantic_model[0].datasets.find((d: any) => d.name === 'imported_view');
      expect(dataset.source).toBe(sql);
      expect(isQueryDataset(dataset)).toBe(true);
      expect(statedSourceKeys(dataset)).toEqual(['shop']);
      expect(out.sources.status).toBe('checked');
      expect(opened).not.toHaveBeenCalled();
    });
  });

  describe('export', () => {
    it('0.1.1 writes the query as the source string and round-trips to the same model hash', async () => {
      const t = await setup();
      // The fixture goes through an import first, as a stored model has: the structural check fills what it fills
      await t.interchange.importDocument(t.id, { document: JSON.parse(JSON.stringify(t.stored().model)), mode: 'replace' }, 1, asAdmin('user-1'));
      const original = t.stored().model;
      const exported: any = checkOssieDocument(original).document;
      const star = exported.semantic_model[0].datasets.find((d: any) => d.name === 'customer_star');
      expect(star.source).toBe(STAR_SQL);

      // A second model of the same source, with one table only, takes the exported document
      const other = await t.prisma.semanticModel.create({
        data: {
          name: 'copy',
          model: checkOssieDocument({ version: '0.1.1', semantic_model: [{ name: 'shop', description: 'Shop', datasets: [exported.semantic_model[0].datasets[0]], relationships: [], metrics: [] }] }).document,
          modelVersion: 1,
          connectionId: t.connection.id,
          databaseName: database,
          connection: { dbType: 'postgresql' },
          sources: t.sourceRows,
        },
      });
      const text = JSON.stringify(exported);
      const out: any = await t.interchange.importDocument(other.id, { document: text, format: 'json', mode: 'replace' }, 1, asAdmin('user-1'));
      expect(out.valid).toBe(true);
      const copy = t.prisma.models.find((m: any) => m.id === other.id).model;
      expect(hashSemanticModel(copy)).toBe(hashSemanticModel(original));
      const copied = copy.semantic_model[0].datasets.find((d: any) => d.name === 'customer_star');
      expect(copied.source).toBe(STAR_SQL);
      expect(statedSourceKeys(copied)).toEqual(['shop']);
    });

    it('0.3 writes the query as a string too, the identifier object for tables only, and loses nothing of it', async () => {
      const t = await setup();
      const original = t.stored().model;
      const exported = exportToOssie03(original, [{ key: 'shop', connectionId: t.connection.id, databaseName: database! }]);
      const datasets: any[] = (exported.document as any).datasets;
      const star = datasets.find((d) => d.name === 'customer_star');
      expect(star.source).toBe(STAR_SQL);
      expect(datasets.find((d) => d.name === 'orders').source).toEqual({ kind: 'table', identifier: [database, SCHEMA, 'orders'] });
      // The extension that says it is a query, and of which source, is carried whole
      expect(star.nonportable_extensions).toEqual([{ vendor_name: 'KNECTA', data: { source_kind: 'query', source_keys: ['shop'] } }]);
      const index = datasets.indexOf(star);
      expect(exported.findings.filter((f) => f.lossy && f.sourcePointer.startsWith(`/semantic_model/0/datasets/${index}`))).toEqual([]);
      // Back in the 0.1.1 shape the dataset is the one that was exported
      const stored = original.semantic_model[0].datasets.find((d: any) => d.name === 'customer_star');
      expect({ source: star.source, primary_key: star.primary_key, fields: star.fields.map((f: any) => f.name) }).toEqual({
        source: stored.source,
        primary_key: stored.primary_key,
        fields: stored.fields.map((f: any) => f.name),
      });
    });
  });
});
