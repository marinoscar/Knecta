/**
 * #645 against a real PostgreSQL: relationships between two databases, through
 * the real run service, agent service, discovery service, PostgreSQL driver,
 * DuckDB and Prisma. The chat model is a stub; no paid call.
 *
 * Database A holds the application schema and the `crm` schema; database B the
 * `erp` schema. It also checks that PostgreSQL and DuckDB write the same key
 * text for the same values.
 *
 * Opt-in: see test/helpers/semantic-sources-pg.helper.ts.
 *   SEMANTIC_SOURCES_IT=1 npx jest --config ./test/jest.config.js semantic-model-sources-cross-relationships.pg -w 1
 * SMC_CROSS_IT_DATABASE_A and _B name the two databases; both are dropped and
 * created again.
 */
import { createHash, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createFreshDatabase, describeSourcesPg, dropDatabase, migrateDatabase, openClient, prismaFor } from './helpers/semantic-sources-pg.helper';
import { pgSettings } from './helpers/auth-pg.helper';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DuckDBSession } from '../src/connections/drivers/duckdb.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { KeyColumn, KeyReadRequest, buildKeyReadSql, parseKeyRead } from '../src/discovery/key-read-sql';
import { quoteIdent } from '../src/discovery/table-profile-sql';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { validateOssieDocument } from '../src/semantic-models/agent/osi/ossie-schema-validator';
import { readKnectaExtension } from '../src/semantic-models/agent/osi/knecta-extensions';
import { keepCheckedRelationships } from '../src/semantic-models/agent/relationships/relationship-progress';
import { RelationshipRecheckService } from '../src/semantic-models/elements/relationship-recheck.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { selectionOfRun } from '../src/semantic-models/sources/run-selection';
import type { PrismaService } from '../src/prisma/prisma.service';

const DB_A = process.env.SMC_CROSS_IT_DATABASE_A || 'knecta_smc_cross_a';
const DB_B = process.env.SMC_CROSS_IT_DATABASE_B || 'knecta_smc_cross_b';

/** Every key and text value of both databases starts with this. */
const PLANTED = /zqp-/i;

// crm.customers <- erp.orders.client_code: a true shared key.
// crm.products <- erp.orders.sku: a fifth of the keys is found.
// crm.regions / erp.orders.region_code: the context says they differ.
// crm.tickets / erp.visits.ticket_id: two serial numbers.
const CRM = `
  CREATE SCHEMA crm;
  CREATE TABLE crm.customers (client_code text PRIMARY KEY, label text);
  CREATE TABLE crm.products (sku text PRIMARY KEY, label text);
  CREATE TABLE crm.regions (region_code text PRIMARY KEY, label text);
  CREATE TABLE crm.tickets (ticket_id integer PRIMARY KEY, label text);
  INSERT INTO crm.customers SELECT 'ZQP-C-' || i * 13, 'zqp-label-' || i FROM generate_series(1, 60) i;
  INSERT INTO crm.products SELECT 'zqp-sku-' || i, 'zqp-product-' || i FROM generate_series(1, 60) i;
  INSERT INTO crm.regions SELECT 'zqp-r-' || i, 'zqp-region-' || i FROM generate_series(1, 30) i;
  INSERT INTO crm.tickets SELECT i, 'zqp-ticket-' || i FROM generate_series(1, 100) i;
`;
const ERP = `
  CREATE SCHEMA erp;
  CREATE TABLE erp.orders (order_no integer PRIMARY KEY, client_code text, sku text, region_code text);
  CREATE TABLE erp.visits (visit_no integer PRIMARY KEY, ticket_id integer);
  INSERT INTO erp.orders SELECT i * 101, '  zqp-c-' || (1 + i % 40) * 13 || ' ',
    CASE WHEN i % 40 < 8 THEN 'zqp-sku-' || (1 + i % 40) ELSE 'zqp-old-' || (i % 40) END, 'zqp-r-' || (1 + i % 30)
  FROM generate_series(1, 200) i;
  INSERT INTO erp.visits SELECT i * 101, i FROM generate_series(1, 100) i;
`;

const COLUMNS: Record<string, string[]> = {
  customers: ['client_code', 'label'],
  products: ['sku', 'label'],
  regions: ['region_code', 'label'],
  tickets: ['ticket_id', 'label'],
  orders: ['order_no', 'client_code', 'sku', 'region_code'],
  visits: ['visit_no', 'ticket_id'],
};

const CONTEXT = 'The region_code of orders and the region_code of regions do not match: two numberings.';

/** A model that describes each table and says what the context says about the pairs. */
function stubLlm() {
  const prompts: Record<string, string[]> = {};
  const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
  const answer = (name: string, prompt: string): unknown => {
    if (name === 'describe_dataset') {
      const table = /Table: (?:\w+\.)?(\w+)/.exec(prompt)![1];
      return {
        dataset: { name: table, label: table, description: `The ${table} table`, synonyms: [], instructions: null },
        fields: COLUMNS[table].map((c) => ({ name: c, label: c, description: `${c} column`, is_time: false, synonyms: [] })),
      };
    }
    if (name === 'cross_source_relationships') {
      return {
        context_links: [],
        context_exclusions: [{ from: 'orders', from_columns: ['region_code'], to: 'regions', to_columns: ['region_code'] }],
        proposed_relationships: [],
      };
    }
    if (name === 'verify_model') return { findings: [] };
    if (name === 'suggest_domains') return { domains: [], unassigned: Object.keys(COLUMNS) };
    if (name === 'propose_metrics') return { metrics: [] };
    return { relationships: [], model_metrics: [], model_ai_context: { instructions: 'Shop', synonyms: [] } };
  };
  return {
    prompts,
    invoke: jest.fn(async () => ({ content: 'OK', ...usage })),
    withStructuredOutput: jest.fn((_schema: unknown, opts?: { name?: string }) => ({
      invoke: async (messages: Array<{ content: unknown }>) => {
        const name = opts?.name ?? 'other';
        const prompt = String(messages[0]?.content ?? '');
        (prompts[name] ??= []).push(prompt);
        return { parsed: answer(name, prompt), raw: { content: '', ...usage } };
      },
    })),
  };
}

describeSourcesPg('Relationships between two PostgreSQL databases (integration, #645, no model call)', () => {
  jest.setTimeout(180_000);
  let prisma: PrismaClient;
  let discovery: DiscoveryService;
  let userId: string;
  let connA: string;
  let connB: string;
  const logs: string[] = [];
  const settings = { getSettings: async () => ({}) } as any;
  const asPrisma = () => prisma as unknown as PrismaService;

  const newConnection = async (name: string, databaseName: string) =>
    (
      await prisma.dataConnection.create({
        data: {
          name, dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName, username: pgSettings.user,
          encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()), useSsl: false, lastTestResult: true,
        },
      })
    ).id;

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'smc-645-crossrel-it-key-32-bytes';
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logs.push(JSON.stringify(args)));
    }
    await createFreshDatabase(DB_A);
    await createFreshDatabase(DB_B);
    migrateDatabase(DB_A);
    for (const [database, sql] of [[DB_A, CRM], [DB_B, ERP]]) {
      const client = await openClient(database);
      await client.query(sql);
      await client.end();
    }
    prisma = prismaFor(DB_A);
    discovery = new DiscoveryService(asPrisma());
    userId = (await prisma.user.create({ data: { email: `smc-${randomUUID()}@example.com` } })).id;
    connA = await newConnection('Alpha', DB_A);
    connB = await newConnection('Beta', DB_B);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(DB_A);
    await dropDatabase(DB_B);
    jest.restoreAllMocks();
  });

  describe('a generation over both', () => {
    let llm: ReturnType<typeof stubLlm>;
    let events: any[];
    let run: any;
    let model: any;
    let rows: any[];
    let keyReads: Array<[string, string, KeyReadRequest]>;

    beforeAll(async () => {
      const models = new SemanticModelsService(asPrisma());
      const selection = [
        ...['customers', 'products', 'regions', 'tickets'].map((table) => ({ connectionId: connA, database: DB_A, schema: 'crm', table })),
        ...['orders', 'visits'].map((table) => ({ connectionId: connB, database: DB_B, schema: 'erp', table })),
      ];
      const { id } = await models.createRun({ name: 'Cross', selection, context: CONTEXT } as any, userId);
      const pending = await prisma.semanticModelRun.findUniqueOrThrow({ where: { id } });
      llm = stubLlm();
      const agent = new AgentService(
        discovery,
        asPrisma(),
        { getDefaultProvider: async () => 'openai', getSemanticModelPhaseModels: async () => ({ models: llm, info: {} }) } as any,
        settings,
        { getSpecText: async () => '' } as any,
      );
      const spy = jest.spyOn(discovery, 'readKeys');
      // What the stream route does with a pending run
      const { service: runs, collect } = keepCheckedRelationships(models);
      events = [];
      const emit = (e: object) => {
        collect(e);
        events.push(e);
      };
      const { graph, initialState } = await agent.createAgentGraph(
        selectionOfRun(pending), userId, id, runs, emit, undefined, 'Cross', pending.instructions ?? undefined, null,
      );
      await graph.invoke(initialState as any);
      keyReads = [...spy.mock.calls];
      spy.mockRestore();
      run = await prisma.semanticModelRun.findUniqueOrThrow({ where: { id } });
      model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: run.semanticModelId } });
      rows = await prisma.semanticModelElement.findMany({ where: { semanticModelId: model.id, kind: 'relationship' } });
    });

    const relationships = () => model.model.semantic_model[0].relationships ?? [];
    const rowOf = (key: string) => rows.find((r) => r.key === key);

    it('finds the shared key, proves it in DuckDB and marks it', () => {
      expect(run.status).toBe('completed');
      expect(validateOssieDocument(model.model)).toMatchObject({ valid: true });
      const found = relationships().find((r: any) => r.from === 'orders' && r.to === 'customers');
      expect(found).toMatchObject({ from_columns: ['client_code'], to_columns: ['client_code'] });
      expect(readKnectaExtension(found).cross_source).toBe(true);
      expect(rowOf(found.name)).toMatchObject({
        checkStatus: 'passed',
        inModel: true,
        evidence: { kind: 'cross_source', engine: 'duckdb', sampledKeys: 40, matchedKeys: 40, matchRate: 1 },
      });
    });

    it('leaves out the weak one and reports its rate', () => {
      expect(relationships().filter((r: any) => r.to === 'products')).toEqual([]);
      expect((run.report as any).relationships.crossSource.rejected).toEqual([
        expect.objectContaining({ fromDataset: 'orders', toDataset: 'products', reasonCode: 'low_containment', matchRate: 0.2 }),
      ]);
    });

    it('honours the exclusion of the context without reading those keys', () => {
      expect(llm.prompts.cross_source_relationships).toEqual([expect.stringContaining(CONTEXT)]);
      expect(relationships().filter((r: any) => r.to === 'regions')).toEqual([]);
      expect((run.report as any).relationships.crossSource.excluded).toEqual([
        expect.objectContaining({ fromDataset: 'orders', toDataset: 'regions', reasonCode: 'excluded_by_context' }),
      ]);
      expect(keyReads.filter(([, , q]) => q.table.table === 'regions')).toEqual([]);
    });

    it('does not take two serial numbers for a shared key', () => {
      const serial = relationships().find((r: any) => r.to === 'tickets');
      expect(rowOf(serial.name)).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'dense_integer_keys', reviewStatus: 'needs_review' });
    });

    it('reads each table on its own connection and only its key columns', () => {
      const where = new Set(keyReads.map(([connectionId, database, q]) => `${connectionId === connA ? 'a' : 'b'} ${database} ${q.table.schema}`));
      expect(where).toEqual(new Set([`a ${DB_A} crm`, `b ${DB_B} erp`]));
      expect(keyReads.flatMap(([, , q]) => q.table.columns.map((c) => c.name))).not.toContain('order_no');
    });

    it('keeps the checked relationships in the progress of the run', () => {
      expect((run.progress as any).relationships.map((r: any) => [r.toDataset, r.outcome]).sort()).toEqual([
        ['customers', 'passed'],
        ['products', 'failed'],
        ['tickets', 'inconclusive'],
      ]);
    });

    it('shows no planted value in events, progress, report, evidence, logs or the prompt of this step', async () => {
      const audits = await prisma.auditEvent.findMany();
      const kept = JSON.stringify([events, run.progress, run.report, rows.map((r) => [r.evidence, r.proposal]), audits]);
      expect(kept).not.toMatch(PLANTED);
      expect(llm.prompts.cross_source_relationships.join('\n')).not.toMatch(PLANTED);
      expect(logs.join('\n')).not.toMatch(PLANTED);
    });

    it('proves it again on "Check again"', async () => {
      const row = rows.find((r) => (r.evidence as any).sampledKeys === 40 && r.checkStatus === 'passed');
      const checked = await new RelationshipRecheckService(asPrisma(), discovery, settings).recheck(model.id, row.id, model.modelVersion, userId);
      expect(checked.element).toMatchObject({ checkStatus: 'passed', evidence: { kind: 'cross_source', matchRate: 1 } });
    });
  });

  describe('the same values give the same keys on PostgreSQL and DuckDB', () => {
    const COLUMNS_SQL = 'i BIGINT, d DECIMAL(20,4), f DOUBLE PRECISION, r REAL, t VARCHAR(60)';
    const ROWS_SQL = `INSERT INTO keys VALUES
      (1, 42.00, 3, 3, 'Alpha'),
      (-7, 0.5000, 2.5, 2.5, '  beta \t\n'),
      (0, 0, 0, 0, 'école ñ'),
      (9007199254740993, -7.2500, 1000000000, 16777216, 'o''brien'),
      (1234567, 1234567.0000, 100000000000000000000, 1234567, '007'),
      (5, NULL, NULL, NULL, '   '),
      (NULL, 5, 5, 5, NULL),
      (8, 8, 8, 8, 'Alpha ')`;
    const column = (name: string, kind: KeyColumn['kind']): KeyColumn => ({ name, kind });
    let duck: DuckDBSession;

    beforeAll(async () => {
      duck = await DuckDBSession.createInMemory();
      await duck.exec(`CREATE TABLE keys (${COLUMNS_SQL});`);
      await duck.exec(`${ROWS_SQL};`);
      const client = await openClient(DB_A);
      await client.query(`CREATE TABLE crm.keys (${COLUMNS_SQL}); ${ROWS_SQL.replace('keys', 'crm.keys')};`);
      await client.end();
    });
    afterAll(async () => {
      await duck?.close();
    });

    const both = async (request: KeyReadRequest) => {
      const onDuck = parseKeyRead(request, (await duck.query(buildKeyReadSql('duckdb', quoteIdent('keys'), request))).rows);
      const { data } = await discovery.readKeys(connA, DB_A, request);
      return { postgresql: data as any, duckdb: onDuck as any };
    };

    it.each([
      ['integer', [column('i', 'integer')]],
      ['decimal', [column('d', 'decimal')]],
      ['float', [column('f', 'float')]],
      ['real', [column('r', 'float')]],
      ['text', [column('t', 'text')]],
      ['composite', [column('t', 'text'), column('i', 'integer'), column('d', 'decimal')]],
    ])('%s: the same sample, in the same order, found by the same hashes', async (_name, columns) => {
      const table = { schema: 'crm', table: 'keys', columns };
      const sample = await both({ kind: 'sample', table, limit: 100 });
      expect(sample.postgresql.keys.length).toBeGreaterThan(3);
      expect(sample.duckdb.keys).toEqual(sample.postgresql.keys);

      const limited = await both({ kind: 'sample', table, limit: 3 });
      expect(limited.duckdb.keys).toEqual(limited.postgresql.keys);

      const hashes = sample.postgresql.keys.map((k: string) => createHash('md5').update(k, 'utf8').digest('hex'));
      const found = await both({ kind: 'lookup', table, hashes });
      expect([...found.duckdb.keys].sort()).toEqual([...sample.postgresql.keys].sort());
      expect([...found.postgresql.keys].sort()).toEqual([...sample.postgresql.keys].sort());
      const counted = await both({ kind: 'lookup_count', table, hashes });
      expect(counted).toEqual({ postgresql: { count: hashes.length }, duckdb: { count: hashes.length } });
    });
  });

  // Accepted limit: LOWER follows the collation of the column, and `C` changes
  // ASCII letters only. It can miss a match, never invent one.
  it('accepted limit: a non-ASCII capital of a "C" column keeps its case, so the key is unmatched', async () => {
    const client = await openClient(DB_A);
    await client.query(`CREATE TABLE crm.names (t varchar(20) COLLATE "C"); INSERT INTO crm.names VALUES ('ALPHA'), ('ÉCOLE Ñ');`);
    await client.end();
    const table = { schema: 'crm', table: 'names', columns: [{ name: 't', kind: 'text' as const }] };
    const md5 = (key: string) => createHash('md5').update(key, 'utf8').digest('hex');
    const read = async (request: KeyReadRequest) => (await discovery.readKeys(connA, DB_A, request)).data as any;

    const { keys } = await read({ kind: 'sample', table, limit: 10 });
    expect([...keys].sort()).toEqual(['alpha', 'École Ñ']);

    // The other side, lower-cased in full, asks for both: only the ASCII one is there
    const hashes = ['alpha', 'école ñ'].map(md5);
    expect(await read({ kind: 'lookup', table, hashes })).toEqual({ keys: ['alpha'] });
    expect(await read({ kind: 'lookup_count', table, hashes })).toEqual({ count: 1 });

    // And the other way round: the kept capital finds nothing where it is lower-cased
    const duck = await DuckDBSession.createInMemory();
    try {
      await duck.exec(`CREATE TABLE names (t VARCHAR); INSERT INTO names VALUES ('ALPHA'), ('ÉCOLE Ñ');`);
      const request: KeyReadRequest = { kind: 'lookup', table: { ...table, table: 'names' }, hashes: keys.map(md5) };
      const found = await duck.query(buildKeyReadSql('duckdb', quoteIdent('names'), request));
      expect(parseKeyRead(request, found.rows)).toEqual({ keys: ['alpha'] });
    } finally {
      await duck.close();
    }
  });
});
