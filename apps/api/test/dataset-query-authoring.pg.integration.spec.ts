/**
 * #670 against a real PostgreSQL: a dataset whose source is a query, created,
 * checked, replaced and remapped through the real authoring, check and query
 * test services, the real discovery service and the real driver. It proves
 * what a mock cannot: the column types PostgreSQL reports become the fields,
 * the key proof over a join that duplicates rows, a null key on an outer join,
 * and that a function that writes is stopped by the read-only session.
 *
 * Opt-in: runs only when DATASET_QUERY_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The login must be allowed to create roles. The test
 * creates and drops its own schema and role; only Knecta's own database is a
 * stand-in (in memory).
 *   DATASET_QUERY_IT_DATABASE=qds670 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js dataset-query-authoring.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { knectaValue, readKnectaExtension } from '../src/semantic-models/agent/osi/knecta-extensions';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { DatasetQueryCheckService } from '../src/semantic-models/dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { checkElementSchema, datasetFromQuerySchema, remapFieldSchema, replaceElementSchema } from '../src/semantic-models/dto/elements.dto';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { ElementAuthoringService } from '../src/semantic-models/elements/element-authoring.service';
import { ElementCheckService } from '../src/semantic-models/elements/element-check.service';
import { FieldRemapService } from '../src/semantic-models/elements/field-remap.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { asAdmin } from './helpers/people';

const database = process.env.DATASET_QUERY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const SCHEMA = 'qds670_fixture';
const ROLE = 'qds670_reader';
const ROLE_PASSWORD = randomUUID();
const USER = randomUUID();
/** A value of a row and a literal of a query: neither may reach a log line, an audit row or an element row. */
const ROW_MARKER = 'row_marker_670e';
const QUERY_MARKER = 'query_marker_670b';

const DROP = `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
    EXECUTE 'DROP OWNED BY ${ROLE}'; EXECUTE 'DROP ROLE ${ROLE}';
  END IF;
END $$;`;

/** Customer 1 has two orders, customers 4 and 5 have none: a join duplicates customers, an outer join leaves null orders. */
const SETUP = `
  CREATE SCHEMA ${SCHEMA};
  CREATE TABLE ${SCHEMA}.customers (customer_id int PRIMARY KEY, email varchar(200), segment text, joined date);
  INSERT INTO ${SCHEMA}.customers
    SELECT i, 'person' || i || '@example.com', CASE WHEN i = 1 THEN '${ROW_MARKER}' ELSE 'retail' END, DATE '2026-01-01' + i
    FROM generate_series(1, 5) AS i;
  CREATE TABLE ${SCHEMA}.orders (order_id int PRIMARY KEY, customer_id int, total numeric(12, 2));
  INSERT INTO ${SCHEMA}.orders VALUES (10, 1, 25.50), (11, 1, 4.00), (12, 2, 9.99), (13, 3, 120.00);
  CREATE TABLE ${SCHEMA}.audit_trail (note text);
  CREATE FUNCTION ${SCHEMA}.leave_a_trace() RETURNS int LANGUAGE plpgsql AS
    $f$ BEGIN INSERT INTO ${SCHEMA}.audit_trail VALUES ('written'); RETURN 1; END $f$;
  CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}';
  GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE};
  GRANT SELECT ON ${SCHEMA}.customers, ${SCHEMA}.orders TO ${ROLE};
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

/** One order per row: order_id is a key, customer_id is not. */
const JOIN_SQL = `SELECT o.order_id, c.customer_id, c.email, c.joined, o.total
FROM ${SCHEMA}.customers c
JOIN ${SCHEMA}.orders o ON o.customer_id = c.customer_id
WHERE c.segment <> '${QUERY_MARKER}'`;

/** Every customer, with or without an order: order_id is null for two of them. */
const OUTER_SQL = `SELECT c.customer_id, o.order_id
FROM ${SCHEMA}.customers c
LEFT JOIN ${SCHEMA}.orders o ON o.customer_id = c.customer_id
WHERE c.segment <> '${QUERY_MARKER}'`;

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

describeIfDb('A dataset from a query: create, check, replace (PostgreSQL integration, #670)', () => {
  jest.setTimeout(120_000);

  let logged: unknown[];

  /** A model with one table dataset, over the real discovery service and driver. */
  async function setup(login: 'owner' | 'reader' = 'reader') {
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
    const document = {
      semantic_model: [
        {
          name: 'shop',
          description: 'Shop',
          datasets: [
            {
              name: 'customers',
              source: `${database}.${SCHEMA}.customers`,
              primary_key: ['customer_id'],
              fields: [{ name: 'customer_id', expression: expression('customer_id') }, { name: 'email', expression: expression('email') }],
            },
          ],
          relationships: [],
          metrics: [],
        },
      ],
    };
    const model = await prisma.semanticModel.create({
      data: { name: 'shop', model: document, modelVersion: 1, connectionId: connection.id, databaseName: database, connection: { dbType: 'postgresql' }, sources: [{ key: 'shop', connectionId: connection.id, databaseName: database, connection: { name: 'it', dbType: 'postgresql' } }] },
    });
    const elements = new SemanticModelElementsService(prisma);
    await elements.ensureRows(model.id);

    const discovery = new DiscoveryService(prisma);
    const sources = { sourcesOf: async () => [{ key: 'shop', connectionId: connection.id, connectionName: 'it', dbType: 'postgresql', databaseName: database! }] };
    const settings: any = { getSettings: async () => ({ semanticModel: { queryDatasets: {} }, dataAgent: {} }) };
    const tester = new DatasetQueryTestService(prisma, discovery, sources as any, settings, new SourceChoiceService(prisma as any, {} as never));
    const queryChecks = new DatasetQueryCheckService(tester);
    const events: any = { emit: jest.fn() };
  // The sources of the model are those of the stub above; no request here names another connection
  const sourceChoice = new SourceChoiceService(prisma, {} as never);
    const authoring = new ElementAuthoringService(prisma, elements, sources as any, sourceChoice, events, queryChecks);
    const checks = new ElementCheckService(prisma, discovery, settings, sourceChoice, queryChecks);
    const remaps = new FieldRemapService(prisma, discovery, elements, events, queryChecks);

    const id = model.id as string;
    const version = () => prisma.models[0].modelVersion as number;
    const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
    const dataset = (name: string) => JSON.parse(JSON.stringify(prisma.models[0].model.semantic_model[0].datasets.find((d: any) => d.name === name)));
    return {
      prisma,
      events,
      version,
      row,
      dataset,
      snapshot: () => JSON.stringify([prisma.models, prisma.elements]),
      fromQuery: (body: unknown) => authoring.createFromQuery(id, datasetFromQuerySchema.parse(body), version(), asAdmin(USER)),
      check: (fragment: unknown, elementId?: string) =>
        checks.check(id, checkElementSchema.parse({ kind: 'dataset', fragment, ...(elementId ? { elementId } : {}) }), undefined, asAdmin(USER)),
      put: (key: string, fragment: unknown, dryRun = false) =>
        authoring.replace(id, row('dataset', key).id, replaceElementSchema.parse({ fragment, dryRun }), version(), asAdmin(USER)),
      remap: (key: string, toColumn: string) =>
        remaps.remap(id, row('field', key).id, remapFieldSchema.parse({ toColumn }), version(), { ...asAdmin(USER), canReadOntologies: true }),
    };
  }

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
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('creates a dataset from a two-table join: a field per column with the type PostgreSQL reports, the query as its source, the key proven', async () => {
    const t = await setup();
    const r = await t.fromQuery({ sql: JOIN_SQL, name: 'customer_orders', primaryKey: ['order_id'] });

    expect(r.check).toMatchObject({ status: 'passed', reasonCode: null });
    expect(r.check.evidence).toMatchObject({ fields: 5, resultColumns: 5, primaryKey: ['order_id'], readOnlySession: 'in_place' });
    expect(r.warnings).toEqual([]);
    const stored = t.dataset('customer_orders');
    expect(stored.source).toBe(JOIN_SQL);
    expect(stored.primary_key).toEqual(['order_id']);
    expect(readKnectaExtension(stored)).toMatchObject({ source_kind: 'query', source_keys: ['shop'] });
    expect(stored.fields.map((f: any) => [f.name, f.expression.dialects[0].expression, knectaValue(f, 'data_type')])).toEqual([
      ['order_id', 'order_id', 'integer'],
      ['customer_id', 'customer_id', 'integer'],
      ['email', 'email', 'character varying'],
      ['joined', 'joined', 'date'],
      ['total', 'total', 'numeric'],
    ]);
    expect(checkOssieDocument(JSON.parse(JSON.stringify(t.prisma.models[0].model))).schema.valid).toBe(true);
    expect(t.row('dataset', 'customer_orders')).toMatchObject({ origin: 'user', reviewStatus: 'needs_review', checkStatus: 'passed' });
    expect(t.version()).toBe(2);
    expect(t.events.emit).toHaveBeenCalledTimes(1);

    // Neither the query nor a value of a row is in a log line, an audit row or an element row
    const written = JSON.stringify([logged, t.prisma.audits, t.prisma.elements]);
    expect(written).not.toContain(QUERY_MARKER);
    expect(written).not.toContain(ROW_MARKER);
    expect(written).not.toContain('example.com');
    expect(t.prisma.audits.map((a: any) => a.action)).toEqual(['semantic_model.dataset_query_tested', 'semantic_model.element_created']);
    expect(t.prisma.audits[1].meta).toMatchObject({ sourceKind: 'query', checkStatus: 'passed' });
  });

  it('finds a key that is not unique on a join that duplicates rows, and passes on the key that is', async () => {
    const t = await setup();
    const r = await t.fromQuery({ sql: JOIN_SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
    expect(r.check).toMatchObject({ status: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
    expect(r.warnings.map((w) => w.code)).toEqual(['KEY_NOT_UNIQUE']);
    expect(t.row('dataset', 'customer_orders')).toMatchObject({ checkStatus: 'failed', reasonCode: 'KEY_NOT_UNIQUE', reviewStatus: 'needs_review' });

    const stored = t.dataset('customer_orders');
    const elementId = t.row('dataset', 'customer_orders').id;
    const before = t.snapshot();
    expect((await t.check(stored, elementId)).check).toMatchObject({ status: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
    expect((await t.check({ ...stored, primary_key: ['order_id'] }, elementId)).check).toMatchObject({ status: 'passed', reasonCode: null });
    // Two columns that are unique together
    expect((await t.check({ ...stored, primary_key: ['customer_id', 'order_id'] }, elementId)).check).toMatchObject({ status: 'passed' });
    expect(t.snapshot()).toBe(before);
  });

  it('finds a null in the key of an outer join', async () => {
    const t = await setup();
    const fields = [
      { name: 'customer_id', expression: expression('customer_id') },
      { name: 'order_id', expression: expression('order_id') },
    ];
    const fragment = { name: 'customers_and_orders', source: OUTER_SQL, primary_key: ['order_id'], fields };
    expect((await t.check(fragment)).check).toMatchObject({ status: 'failed', reasonCode: 'KEY_HAS_NULLS' });
    expect((await t.check({ ...fragment, primary_key: ['customer_id'] })).check).toMatchObject({ status: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
    // Created all the same, with the failed check on its row
    const r = await t.fromQuery({ sql: OUTER_SQL, name: 'customers_and_orders', primaryKey: ['order_id'] });
    expect(r.check).toMatchObject({ status: 'failed', reasonCode: 'KEY_HAS_NULLS' });
    expect(t.row('dataset', 'customers_and_orders')).toMatchObject({ checkStatus: 'failed', reasonCode: 'KEY_HAS_NULLS' });
  });

  it('names what is wrong with a fragment: a column the result lacks, a type that does not fit, a table, a query that fails', async () => {
    const t = await setup();
    const field = (name: string, dataType?: string) => ({
      name,
      expression: expression(name),
      ...(dataType ? { custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType } }) }] } : {}),
    });
    const fragment = (source: string, fields: unknown[]) => ({ name: 'q', source, primary_key: ['order_id'], fields });
    const reason = async (f: unknown) => (await t.check(f)).check;

    expect(await reason(fragment(JOIN_SQL, [field('order_id'), field('city')]))).toMatchObject({
      status: 'failed',
      reasonCode: 'QUERY_COLUMN_MISSING',
      evidence: { missingColumns: ['city'] },
    });
    expect(await reason(fragment(JOIN_SQL, [field('order_id'), field('email', 'date')]))).toMatchObject({
      status: 'failed',
      reasonCode: 'QUERY_TYPE_MISMATCH',
      evidence: { mismatched: [{ field: 'email', column: 'email', expected: 'date', actual: 'character varying' }] },
    });
    expect(await reason(fragment(`SELECT r.order_id FROM ${SCHEMA}.returns r`, [field('order_id')]))).toMatchObject({ status: 'failed', reasonCode: 'QUERY_TABLE_NOT_FOUND' });
    expect(await reason(fragment(`SELECT o.order_id, o.nope FROM ${SCHEMA}.orders o`, [field('order_id')]))).toMatchObject({ status: 'failed', reasonCode: 'QUERY_FAILS' });
    // A table the login may not read leaves the check open: it is never a pass, and not a fault of the query
    expect(await reason(fragment(`SELECT 1 AS order_id FROM ${SCHEMA}.audit_trail a`, [field('order_id')]))).toMatchObject({ status: 'inconclusive', reasonCode: 'permission_denied' });
  });

  it('a function that writes is stopped by the read-only session, and nothing is written or created', async () => {
    const t = await setup('owner');
    const sql = `SELECT o.order_id, ${SCHEMA}.leave_a_trace() AS traced FROM ${SCHEMA}.orders o`;
    const before = await traces();
    const fragment = {
      name: 'traced',
      source: sql,
      primary_key: ['order_id'],
      fields: [{ name: 'order_id', expression: expression('order_id') }],
    };
    expect((await t.check(fragment)).check).toMatchObject({ status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' });
    const snapshot = t.snapshot();
    expect(await refusal(t.fromQuery({ sql, name: 'traced', primaryKey: ['order_id'] }))).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });
    expect(t.snapshot()).toBe(snapshot);
    expect(await traces()).toBe(before);
  });

  it('refuses a statement that is not a SELECT before any connection, and the same query twice', async () => {
    const t = await setup();
    expect(await refusal(t.fromQuery({ sql: `DELETE FROM ${SCHEMA}.orders`, name: 'q', primaryKey: ['order_id'] }))).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });
    expect(await refusal(t.fromQuery({ sql: JOIN_SQL, name: 'q', primaryKey: ['nope'] }))).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED', details: { unknownColumns: ['nope'] } });
    await t.fromQuery({ sql: JOIN_SQL, name: 'customer_orders', primaryKey: ['order_id'] });
    expect(await refusal(t.fromQuery({ sql: `/* again */ ${JOIN_SQL};`, name: 'other', primaryKey: ['order_id'] }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS' });
    expect((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.orders`))[0].n).toBe('4');
    // A query dataset and the table dataset `customers` read the same table
    expect(t.dataset('customers').source).toBe(`${database}.${SCHEMA}.customers`);
  });

  it('replacing the query: a field whose column is gone is 409 QUERY_DROPS_FIELDS, and removing the field lets it through', async () => {
    const t = await setup();
    await t.fromQuery({ sql: JOIN_SQL, name: 'customer_orders', primaryKey: ['order_id'] });
    const narrower = JOIN_SQL.replace('c.email, c.joined, ', '');
    const stored = t.dataset('customer_orders');
    const before = t.snapshot();

    for (const dryRun of [true, false]) {
      expect(await refusal(t.put('customer_orders', { ...stored, source: narrower }, dryRun))).toMatchObject({
        status: 409,
        code: 'QUERY_DROPS_FIELDS',
        details: { fields: ['email', 'joined'] },
      });
    }
    expect(await refusal(t.put('customer_orders', { ...stored, source: `SELECT o.order_id, o.nope FROM ${SCHEMA}.orders o` }))).toMatchObject({ status: 422, code: 'QUERY_FAILS' });
    expect(t.snapshot()).toBe(before);

    const fields = stored.fields.filter((f: any) => !['email', 'joined'].includes(f.name));
    const r = await t.put('customer_orders', { ...stored, source: narrower, fields });
    expect(r.modelVersion).toBe(3);
    expect(t.dataset('customer_orders').source).toBe(narrower);
    expect(t.dataset('customer_orders').fields.map((f: any) => f.name)).toEqual(['order_id', 'customer_id', 'total']);
    expect(t.row('field', 'customer_orders.email')).toBeUndefined();
    expect(readKnectaExtension(t.dataset('customer_orders'))).toMatchObject({ source_kind: 'query', source_keys: ['shop'] });
    expect((await t.check(t.dataset('customer_orders'), t.row('dataset', 'customer_orders').id)).check).toMatchObject({ status: 'passed' });
    expect(JSON.stringify([logged, t.prisma.audits])).not.toContain(QUERY_MARKER);
  });

  it('remaps a field to another column of the result of the query', async () => {
    const t = await setup();
    await t.fromQuery({ sql: JOIN_SQL, name: 'customer_orders', primaryKey: ['order_id'] });
    // The query gains a column that no field uses yet
    const wider = JOIN_SQL.replace('c.email,', 'c.email, lower(c.email) AS contact_email,');
    await t.put('customer_orders', { ...t.dataset('customer_orders'), source: wider });
    expect(t.dataset('customer_orders').fields).toHaveLength(5);

    expect(await refusal(t.remap('customer_orders.email', 'segment'))).toMatchObject({ status: 409, code: 'COLUMN_NOT_FOUND' });
    expect(await refusal(t.remap('customer_orders.email', 'joined'))).toMatchObject({ status: 409, code: 'COLUMN_IN_USE' });
    const r = await t.remap('customer_orders.email', 'contact_email');
    expect(r).toMatchObject({ from: 'email', to: 'contact_email', typeTo: 'text', modelVersion: 4 });
    const field = t.dataset('customer_orders').fields.find((f: any) => f.name === 'email');
    expect(field.expression.dialects[0].expression).toBe('contact_email');
    expect(t.prisma.audits.at(-1)).toMatchObject({ action: 'semantic_model.field_remapped', meta: { toColumn: 'contact_email', sourceKind: 'query' } });
    expect((await t.check(t.dataset('customer_orders'), t.row('dataset', 'customer_orders').id)).check).toMatchObject({ status: 'passed' });
  });

  // The query text holds none of the name (`SELECT *`), so the name reaches the key statements from the database alone
  it.each([
    ['a quote and a second statement', `id"; DROP TABLE ${SCHEMA}.orders; --`],
    ['a single quote and a comment', `o'brien --`],
    ['a parenthesis and an OR', 'x) OR 1=1 --'],
    ['the longest name PostgreSQL keeps, of quotes', '"'.repeat(63)],
  ])('quotes a key column named with %s: the proof runs, and nothing else does', async (_name, column) => {
    const t = await setup('owner');
    const quoted = `"${column.replace(/"/g, '""')}"`;
    await admin(`DROP TABLE IF EXISTS ${SCHEMA}.hostile;
      CREATE TABLE ${SCHEMA}.hostile (${quoted} int, total int);
      INSERT INTO ${SCHEMA}.hostile VALUES (1, 1), (2, 1), (3, 2)`);
    const sql = `SELECT * FROM ${SCHEMA}.hostile h`;

    const r = await t.fromQuery({ sql, name: 'hostile', primaryKey: [column] });
    expect(r.check).toMatchObject({ status: 'passed', evidence: { primaryKey: [column] } });
    expect(t.dataset('hostile').primary_key).toEqual([column]);
    const stored = t.dataset('hostile');
    const elementId = t.row('dataset', 'hostile').id;
    expect((await t.check({ ...stored, primary_key: ['total'] }, elementId)).check).toMatchObject({ status: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
    expect((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.orders`))[0].n).toBe('4');
  });

  it('refuses a key that is an injection or an expression, and no result column, without changing anything', async () => {
    const t = await setup('owner');
    const before = t.snapshot();
    for (const key of [`order_id"; DROP TABLE ${SCHEMA}.orders; --`, 'order_id || 1', `${SCHEMA}.leave_a_trace()`, 'k'.repeat(500)]) {
      expect(await refusal(t.fromQuery({ sql: JOIN_SQL, name: 'q', primaryKey: [key] }))).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED' });
      const checked = await t.check({ name: 'q', source: JOIN_SQL, primary_key: [key], fields: [{ name: 'order_id', expression: expression('order_id') }] });
      expect(checked.check?.status).not.toBe('passed');
    }
    expect(t.snapshot()).toBe(before);
    expect(await traces()).toBe(0);
    expect((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.orders`))[0].n).toBe('4');
  });

  it.each([
    ['a write', `DELETE FROM ${SCHEMA}.orders`],
    ['two statements', `SELECT o.order_id FROM ${SCHEMA}.orders o; DROP TABLE ${SCHEMA}.orders`],
    ['a locking clause', `SELECT o.order_id, o.customer_id, o.total FROM ${SCHEMA}.orders o FOR UPDATE`],
    ['a quoted denied function', `SELECT "pg_advisory_lock"(1) AS order_id FROM ${SCHEMA}.orders o`],
  ])('a stored query with %s (as if stored before the rule): check, field check, remap and PUT refuse and run nothing', async (_name, sql) => {
    const t = await setup('owner');
    await t.fromQuery({ sql: JOIN_SQL, name: 'customer_orders', primaryKey: ['order_id'] });
    t.prisma.models[0].model.semantic_model[0].datasets.find((d: any) => d.name === 'customer_orders').source = sql;
    const stored = t.dataset('customer_orders');
    const elementId = t.row('dataset', 'customer_orders').id;
    const before = t.snapshot();
    const opened = jest.spyOn(DiscoveryService.prototype, 'openReadOnlySession');
    const catalog = jest.spyOn(DiscoveryService.prototype, 'listTableAccess');

    expect((await t.check(stored, elementId)).check).toMatchObject({ status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' });
    expect(await refusal(t.remap('customer_orders.email', 'joined'))).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE' });
    expect(await refusal(t.put('customer_orders', { ...stored, description: 'd' }))).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });

    expect(opened).not.toHaveBeenCalled();
    expect(catalog).not.toHaveBeenCalled();
    expect(t.snapshot()).toBe(before);
    expect((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.orders`))[0].n).toBe('4');
    expect(JSON.stringify([logged, t.prisma.audits])).not.toContain(QUERY_MARKER);
  });

  it('a query that fails on a value of a row: the value of the database message is in no answer, log or audit row', async () => {
    const t = await setup();
    // PostgreSQL answers: invalid input syntax for type integer: "row_marker_670e"
    const sql = `SELECT c.customer_id, CAST(c.segment AS integer) AS n FROM ${SCHEMA}.customers c WHERE c.segment <> '${QUERY_MARKER}'`;
    const before = t.snapshot();
    const refused = await refusal(t.fromQuery({ sql, name: 'q', primaryKey: ['customer_id'] }));
    expect(refused).toMatchObject({ status: 422, code: 'QUERY_FAILS' });
    const fields = [{ name: 'customer_id', expression: expression('customer_id') }];
    const checked = await t.check({ name: 'q', source: sql, primary_key: ['customer_id'], fields });
    expect(checked.check?.status).toBe('passed'); // zero rows and the key never read the failing column
    expect(t.snapshot()).toBe(before);
    expect(JSON.stringify([refused, checked, logged, t.prisma.audits])).not.toContain(ROW_MARKER);
    expect(JSON.stringify([logged, t.prisma.audits])).not.toContain(QUERY_MARKER);
  });
});
