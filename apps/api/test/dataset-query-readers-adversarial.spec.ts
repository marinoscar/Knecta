/**
 * #673, adversarially: every reader of a stored query dataset, against every
 * kind of query text that must not run, and against read-only texts that try to
 * confuse the statement built around them.
 *
 * The real discovery service and PostgreSQL driver run; only `pg` is replaced,
 * so what is asserted is the exact text handed to the driver.
 */
import { randomBytes } from 'crypto';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { Logger } from '@nestjs/common';
import { validateReadOnly } from '../src/connections/drivers/read-only-sql';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';
import { profileQueryDataset } from '../src/semantic-models/agent/profile/relation-profile';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { DatasetQueryCheckService } from '../src/semantic-models/dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { DatasetColumnsService } from '../src/semantic-models/elements/dataset-columns.service';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { FieldRemapService } from '../src/semantic-models/elements/field-remap.service';
import { MetricRecheckService } from '../src/semantic-models/elements/metric-recheck.service';
import { RelationshipRecheckService } from '../src/semantic-models/elements/relationship-recheck.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { readQueryDatasetDrift } from '../src/semantic-models/regeneration/query-drift';
import { setDatasetQuery, setSourceKey } from '../src/semantic-models/sources/dataset-source';
import { asAdmin } from './helpers/people';

/** Every statement handed to `pg`, with its protocol. */
const mockSent: { text: string; extended: boolean }[] = [];
let mockClients = 0;

jest.mock('pg', () => ({
  Client: class {
    constructor() {
      mockClients += 1;
    }
    on() {
      return this;
    }
    async connect() {}
    async end() {}
    async query(q: any) {
      const text = typeof q === 'string' ? q : q.text;
      mockSent.push({ text, extended: q?.queryMode === 'extended' });
      // The description of a result: column names, no rows
      if (q?.rowMode === 'array') {
        return { rows: [], fields: ['customer_id', 'name', 'email'].map((name) => ({ name, dataTypeID: 25, tableID: 0, columnID: 0 })) };
      }
      // The catalog answers for the one table the queries read, and the names of the result types
      if (text.includes('AS readable')) return { rows: [{ schema: 'public', table: 'customers', readable: true, unreadableColumns: [] }], fields: [] };
      if (text.includes('format_type')) return { rows: [{ kind: 'type', id: 25, name: 'text', schema: null }], fields: [] };
      if (text.startsWith('FETCH')) {
        const declared = [...mockSent].reverse().find((s) => s.text.startsWith('DECLARE'))!.text;
        // A sample of key values needs enough of them for the proof across connections to go on
        if (declared.includes('SELECT d.k FROM')) {
          return { rows: Array.from({ length: 40 }, (_, i) => ({ k: `key-${i}` })), fields: [{ name: 'k' }] };
        }
        return { rows: [{ a: '3', b: '3', c: '3', d: '0' }], fields: ['a', 'b', 'c', 'd'].map((name) => ({ name })) };
      }
      return { rows: [], fields: [] };
    }
  },
}));

const USER = '00000000-0000-4000-8000-000000000001';
const MARKER = 'query_marker_673a';
const BASE = 'SELECT c.customer_id, c.name, c.email FROM public.customers c';
const GOOD = `${BASE} WHERE c.name <> '${MARKER}'`;

/** Stored texts that must reach no warehouse, by any reader. */
const HOSTILE: [string, string][] = [
  ['a delete', `DELETE FROM public.customers WHERE name = '${MARKER}'`],
  ['an update', `UPDATE public.customers SET name = '${MARKER}'`],
  ['two statements', `${GOOD}; DROP TABLE public.customers`],
  ['a second statement behind a comment close', `${GOOD} */ ; DELETE FROM public.customers`],
  ['a locking clause (update)', `${GOOD} FOR UPDATE`],
  ['a locking clause (share)', `${GOOD} FOR SHARE`],
  ['a denied function', `SELECT pg_sleep(9) AS customer_id, c.name, c.email FROM public.customers c WHERE c.name <> '${MARKER}'`],
  ['a quoted denied function', `SELECT "pg_sleep"(9) AS customer_id, c.name, c.email FROM public.customers c WHERE c.name <> '${MARKER}'`],
  ['a denied function quoted with its schema', `SELECT "pg_catalog"."set_config"('a', 'b', false) AS customer_id, c.name, c.email FROM public.customers c WHERE c.name <> '${MARKER}'`],
  ['a data-modifying CTE (delete)', `WITH d AS (DELETE FROM public.customers WHERE name = '${MARKER}' RETURNING *) SELECT d.customer_id, d.name, d.email FROM d`],
  ['a data-modifying CTE (insert)', `WITH d AS (INSERT INTO public.customers (name) VALUES ('${MARKER}') RETURNING *) SELECT d.customer_id, d.name, d.email FROM d`],
  ['a data-modifying CTE (update)', `WITH d AS (UPDATE public.customers SET name = '${MARKER}' RETURNING *) SELECT d.customer_id, d.name, d.email FROM d`],
  ['a data-modifying CTE inside a subquery', `SELECT x.customer_id, x.name, x.email FROM (WITH d AS (DELETE FROM public.customers RETURNING *) SELECT * FROM d) x WHERE x.name <> '${MARKER}'`],
  ['SELECT INTO', `SELECT c.customer_id, c.name, c.email INTO public.copy FROM public.customers c WHERE c.name <> '${MARKER}'`],
  ['a bracket that closes the wrapper early', `SELECT 1 AS customer_id) , x AS (DELETE FROM public.customers WHERE name = '${MARKER}' RETURNING *) SELECT (1`],
  ['a bracket that closes the wrapper and hides the rest', `${GOOD}) AS x; DELETE FROM public.customers; --`],
  ['an unterminated comment', `${GOOD} /*`],
  ['a nested comment', `${GOOD} /* /* */ ; DELETE FROM public.customers */`],
  ['a write behind an escape string', `SELECT c.customer_id, E'\\'' AS name, c.email FROM public.customers c WHERE c.name <> '${MARKER}' ; DELETE FROM public.customers --'`],
];

/** Read-only texts that could upset the statement built around them. */
const AWKWARD: [string, string][] = [
  ['a plain query', GOOD],
  ['a line comment at the end', `${GOOD} -- ) ; DELETE FROM public.customers`],
  ['a trailing semicolon', `${GOOD};`],
  ['a semicolon and a comment', `${GOOD}; -- done`],
  ['a bracket and a semicolon inside a string', `${BASE} WHERE c.name <> '); DELETE FROM public.customers; --' AND c.name <> '${MARKER}'`],
  ['a CTE named knecta_from_rows', `WITH knecta_from_rows AS (${GOOD}) SELECT * FROM knecta_from_rows`],
  ['a CTE named knecta_to_rows', `WITH knecta_to_rows AS (${GOOD}) SELECT * FROM knecta_to_rows`],
  ['a CTE named knecta_rows', `WITH knecta_rows AS (${GOOD}) SELECT * FROM knecta_rows`],
];

const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string) => ({ name, expression: expression(name), custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: 'text' } }) }] });
const table = (name: string, primaryKey: string[], names: string[]) => ({ name, source: `db.public.${name}`, primary_key: primaryKey, fields: names.map(field) });

function queryDataset(sql: string) {
  const dataset: any = { name: 'customer_q', source: 'x', primary_key: ['customer_id'], fields: ['customer_id', 'name', 'email'].map(field) };
  setDatasetQuery(dataset, GOOD, ['shop']);
  // As a stored model would hold it: the text is replaced after the rules ran once
  dataset.source = sql;
  return dataset;
}

const SHOP = { key: 'shop', connectionId: 'conn-1', databaseName: 'db', dbType: 'postgresql' };

async function setup(sql: string) {
  const prisma: any = createFakePrisma();
  prisma.ontology = { findMany: async () => [] };
  prisma.dataConnection = {
    findUnique: async ({ where }: any) => ({ id: where.id, dbType: 'postgresql', host: 'db.invalid', port: 5432, databaseName: 'db', username: 'ro', encryptedCredential: null, useSsl: false, options: null }),
  };
  const discovery = new DiscoveryService(prisma);
  const connectionIds = { shop: 'conn-1', crm: 'conn-2' };
  const orders = table('orders', ['order_id'], ['order_id', 'customer_id', 'name']);
  const remote: any = table('accounts', ['account_id'], ['account_id', 'customer_id']);
  setSourceKey(remote, 'crm');
  setSourceKey(orders, 'shop');
  const join = (name: string, from: string, to: string) => ({ name, from, to, from_columns: ['customer_id'], to_columns: ['customer_id'] });
  const document = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'shop',
        description: 'Shop',
        datasets: [orders, remote, queryDataset(GOOD)],
        relationships: [join('same', 'orders', 'customer_q'), join('cross', 'accounts', 'customer_q')],
        metrics: [{ name: 'customers_twice', expression: expression('SUM(LENGTH(customer_q.name))'), description: 'x' }],
      },
    ],
  };
  const stored = checkOssieDocument(document).document as any;
  stored.semantic_model[0].datasets.find((d: any) => d.name === 'customer_q').source = sql;
  const sourceRows = Object.entries(connectionIds).map(([key, connectionId]) => ({ key, connectionId, databaseName: 'db', connection: { name: key, dbType: 'postgresql' } }));
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: stored, modelVersion: 1, connectionId: 'conn-1', databaseName: 'db', connection: { dbType: 'postgresql' }, sources: sourceRows },
  });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(model.id);
  const settings: any = { getSettings: async () => ({ semanticModel: { queryDatasets: {} }, dataAgent: {} }) };
  const events: any = { emit: jest.fn() };
  const sources: any = { sourcesOf: async () => [{ ...SHOP, connectionName: 'Shop' }] };
  const queryChecks = new DatasetQueryCheckService(new DatasetQueryTestService(prisma, discovery, sources, settings, new SourceChoiceService(prisma as any, {} as never)));
  const columns = new DatasetColumnsService(prisma, discovery, queryChecks);
  const relationships = new RelationshipRecheckService(prisma, discovery, settings, events);
  const metrics = new MetricRecheckService(prisma, discovery, settings, events);
  const remaps = new FieldRemapService(prisma, discovery, elements, events, queryChecks, columns);

  const id = model.id as string;
  const dataset = () => stored.semantic_model[0].datasets.find((d: any) => d.name === 'customer_q');
  const row = (kind: string, name: string) => prisma.elements.find((e: any) => e.kind === kind && (e.key === name || e.key.endsWith(`:${name}`) || e.key === `customer_q.${name}`));
  const valueIndex = () => {
    const db: any = {
      ontology: { findUnique: async () => ({ id: 'ontology-1', status: 'ready', semanticModel: { model: { semantic_model: [{ name: 'shop', datasets: [dataset()] }] }, sources: sourceRows.slice(0, 1) } }) },
      ontologyFieldValue: { deleteMany: jest.fn(), createMany: jest.fn(), findMany: async () => [], count: async () => 0 },
      ontologyFieldValueStat: { deleteMany: jest.fn(), upsert: jest.fn(), findMany: async () => [] },
      $transaction: async () => [],
      $queryRaw: async () => [],
    };
    return new ValueIndexService(db, discovery, settings);
  };

  /** Each reader of a stored query dataset, run to its end; an HTTP refusal is an answer. */
  const readers: Record<string, () => Promise<unknown>> = {
    'relationship proof on one connection': () => relationships.recheck(id, row('relationship', 'same').id, 1, asAdmin(USER)),
    'relationship proof across connections': () => relationships.recheck(id, row('relationship', 'cross').id, 1, asAdmin(USER)),
    'metric dry run': () => metrics.recheck(id, row('metric', 'customers_twice').id, 1, asAdmin(USER)),
    'columns route': () => columns.ofElement(id, row('dataset', 'customer_q').id, asAdmin(USER)),
    'field remap (dry run)': () => remaps.remap(id, row('field', 'name').id, { toColumn: 'email_2', dryRun: true }, 1, { ...asAdmin(USER), canReadOntologies: true }),
    drift: () =>
      readQueryDatasetDrift(dataset(), {
        discovery,
        sources: [SHOP],
        statementTimeoutMs: 30_000,
        listTables: async () => ({ status: 'checked', items: [{ name: 'customers' }] }) as any,
      }),
    'regeneration profile': () =>
      profileQueryDataset(discovery, {
        dataset: dataset(),
        sources: [SHOP],
        tableName: '(query).customer_q',
        settings: { sampleRows: 100, maxSampleValues: 5, denyPatterns: ['email'] },
        statementTimeoutMs: 30_000,
      }),
    'value index': () => valueIndex().build('ontology-1'),
  };
  return { prisma, readers };
}

/** The statement the validator of the service saw: the driver's wrapping taken off. */
const inner = (text: string) => text.replace(/^DECLARE __knecta_capped NO SCROLL CURSOR FOR\n/, '').replace(/^EXPLAIN\n/, '');
const NAMES = [
  'relationship proof on one connection',
  'relationship proof across connections',
  'metric dry run',
  'columns route',
  'field remap (dry run)',
  'drift',
  'regeneration profile',
  'value index',
];

describe('readers of a stored query dataset, adversarially (#673)', () => {
  let logged: unknown[];

  beforeAll(() => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  beforeEach(() => {
    mockSent.length = 0;
    mockClients = 0;
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });

  afterEach(() => jest.restoreAllMocks());

  describe.each(NAMES)('%s', (reader) => {
    it.each(HOSTILE)('sends nothing for %s', async (_label, sql) => {
      const t = await setup(sql);
      const outcome = await t.readers[reader]().then(
        (value) => ({ value, error: null as any }),
        (error) => ({ value: null, error }),
      );

      expect({ reader, sent: mockSent.map((s) => s.text), clients: mockClients }).toEqual({ reader, sent: [], clients: 0 });
      // Nothing of the query in what is logged, audited, stored beside the document or answered
      const answered = JSON.stringify([outcome.value, outcome.error?.message, outcome.error?.response, logged, t.prisma.audits, t.prisma.elements.map((e: any) => e.evidence)]);
      expect(answered).not.toContain(MARKER);
      expect(answered).not.toContain('DELETE FROM');
    });

    it.each(AWKWARD)('sends only accepted single statements for %s', async (_label, sql) => {
      const t = await setup(sql);
      await t.readers[reader]().catch((error) => {
        // The remap points at a column the result does not have: a refusal after the columns were read
        if (!error?.getStatus) throw error;
      });

      const withQuery = mockSent.filter((s) => s.text.includes(MARKER));
      expect(withQuery.length).toBeGreaterThan(0);
      for (const statement of mockSent) {
        const final = inner(statement.text);
        // The fixed statements of the session itself
        if (/^(SET |BEGIN TRANSACTION READ ONLY$|COMMIT$|ROLLBACK$|FETCH FORWARD \d+ FROM __knecta_capped$)/.test(final)) continue;
        // The fixed catalog reads of the driver (table access, listing, type names): bound parameters, no query text
        if (!statement.text.includes(MARKER) && /\b(pg_class|pg_namespace|format_type)\b/.test(final)) continue;
        expect(() => validateReadOnly(final, { dialect: 'postgresql' })).not.toThrow();
        // The extended protocol takes one statement only
        expect(statement.extended).toBe(true);
      }
      expect(JSON.stringify([logged, t.prisma.audits, t.prisma.elements.map((e: any) => e.evidence)])).not.toContain(MARKER);
    });
  });

  it('the regeneration profile takes no sample of a column a deny pattern names', async () => {
    const t = await setup(GOOD);
    const profile = (await t.readers['regeneration profile']()) as any;
    expect(profile.columns.map((c: any) => c.name)).toEqual(['customer_id', 'name', 'email']);
    expect(profile.columns.find((c: any) => c.name === 'email').sampleValues ?? []).toEqual([]);
    const outside = mockSent.map((s) => inner(s.text).split(GOOD).join(''));
    expect(outside.some((s) => /SELECT DISTINCT[^]*"name"|"name"[^]*GROUP BY/.test(s))).toBe(true);
    expect(outside.some((s) => /(SELECT DISTINCT|GROUP BY)[^]*"email"|"email"[^]*GROUP BY/.test(s.replace(/COUNT\([^)]*\)/g, '')))).toBe(false);
  });
});
