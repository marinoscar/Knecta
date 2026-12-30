/**
 * #1325 against a real PostgreSQL: a dataset from a query on a connection the
 * model does not have yet. Knecta's own tables are a real, migrated database,
 * so that "the dataset, the source row, the keys of the other datasets and the
 * history in one transaction" is proven, not assumed. Two more databases are
 * the connection of the model and the new one: both have a `customers` table,
 * with different rows, so a query that ran in the wrong one shows.
 *
 * Opt-in: runs only with ELEMENT_AUTHORING_IT=1, with the AUTH_E2E_PG_*
 * variables of semantic-model-element-authoring.pg; the user needs CREATEDB.
 *
 *   ELEMENT_AUTHORING_IT=1 npx jest --config ./test/jest.config.js semantic-model-sources-query-connection.pg -w 1
 */
import { randomBytes, randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { HttpException, Logger } from '@nestjs/common';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { DatasetQueryCheckService } from '../src/semantic-models/dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { datasetQueryTestSchema } from '../src/semantic-models/dto/dataset-query-test.dto';
import { checkElementSchema, createElementSchema, datasetFromQuerySchema } from '../src/semantic-models/dto/elements.dto';
import { ElementAuthoringService } from '../src/semantic-models/elements/element-authoring.service';
import { ElementCheckService } from '../src/semantic-models/elements/element-check.service';
import { ElementRestoreService } from '../src/semantic-models/history/element-restore.service';
import { openModelHistory } from '../src/change-history/model-history';
import { loadState } from '../src/change-history/change-store';
import { RelationshipRecheckService } from '../src/semantic-models/elements/relationship-recheck.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SemanticModelInterchangeService } from '../src/semantic-models/interchange/semantic-model-interchange.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { sourceOfDataset, statedSourceKey, statedSourceKeys } from '../src/semantic-models/sources/dataset-source';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';

const describeIf = process.env.ELEMENT_AUTHORING_IT === '1' ? describe : describe.skip;
const APP = 'knecta_query_connection_app';
const WH = 'knecta_query_connection_wh';
const CRM = 'knecta_query_connection_crm';

const MARKER = 'query_marker_1325';
/** 50 rows in the model's own database, 20 in the other one. */
const SQL = `SELECT c.id, c.region\nFROM public.customers c\nWHERE c.region <> '${MARKER}'`;
const inDatabase = (database: string) => `SELECT c.id, c.region\nFROM ${database}.public.customers c\nWHERE c.region <> '${MARKER}'`;
const OLD_SQL = 'SELECT o.customer_id, SUM(o.amount) AS total\nFROM public.orders o\nGROUP BY o.customer_id';

const field = (name: string) => {
  const f: any = { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } };
  setKnectaValues(f, { data_type: name === 'region' ? 'text' : name === 'amount' || name === 'total' ? 'numeric' : 'integer' });
  return f;
};
const fragment = (extra: Record<string, unknown> = {}): any => ({ name: 'crm_customers', source: SQL, primary_key: ['id'], fields: [field('id'), field('region')], ...extra });

const model = () => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'orders', source: `${WH}.public.orders`, primary_key: ['id'], fields: [field('id'), field('customer_id'), field('amount')] },
        // As stored before a query dataset named its source: no `source_keys`
        { name: 'order_totals', source: OLD_SQL, primary_key: ['customer_id'], fields: [field('customer_id'), field('total')] },
      ],
      relationships: [],
      metrics: [],
    },
  ],
});

describeIf('A dataset from a query on a new connection, on PostgreSQL (#1325)', () => {
  let prisma: PrismaClient;
  let discovery: DiscoveryService;
  let elements: SemanticModelElementsService;
  let tester: DatasetQueryTestService;
  let authoring: ElementAuthoringService;
  let checks: ElementCheckService;
  let userId: string;
  let modelId: string;
  let ownConnection: string;
  let crmConnection: string;
  let logs: string[];

  const settings: any = { getSettings: async () => ({ semanticModel: { queryDatasets: { enabled: true } }, dataAgent: {} }) };
  const service = () => prisma as unknown as PrismaService;
  const stored = () => prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
  const version = async () => (await stored()).modelVersion;
  const def = async () => ((await stored()).model as any).semantic_model[0];
  const dataset = async (name: string) => (await def()).datasets.find((d: any) => d.name === name);
  const row = (kind: string, key: string) => prisma.semanticModelElement.findFirst({ where: { semanticModelId: modelId, kind: kind as any, key } });
  const sourceRows = () => prisma.semanticModelSource.findMany({ where: { semanticModelId: modelId }, orderBy: { position: 'asc' } });
  const audits = async () => (await prisma.auditEvent.findMany({ where: { targetId: modelId }, orderBy: { createdAt: 'asc' } })) as any[];
  /** Everything a refused or read-only request must leave as it is. */
  const state = async () =>
    JSON.stringify([
      await stored(),
      await sourceRows(),
      await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { id: 'asc' } }),
      await prisma.changeVersion.count({ where: { semanticModelId: modelId } }),
    ]);
  const crm = () => ({ connectionId: crmConnection, database: CRM });
  const testQuery = (body: unknown) => tester.test(modelId, datasetQueryTestSchema.parse(body), asAdmin(userId));
  const fromQuery = async (body: Record<string, unknown> = {}, expected?: number) =>
    authoring.createFromQuery(modelId, datasetFromQuerySchema.parse({ sql: SQL, name: 'crm_customers', primaryKey: ['id'], datasetSource: crm(), ...body }), expected ?? (await version()), asAdmin(userId));
  const check = (body: unknown) => checks.check(modelId, checkElementSchema.parse(body), undefined, asAdmin(userId));
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: HttpException) => ({ status: e.getStatus(), ...(e.getResponse() as object) }),
    );
  const connect = async (name: string, databaseName: string | null) =>
    (
      await prisma.dataConnection.create({
        data: { name, dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName, username: pgSettings.user, encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()), lastTestResult: true } as any,
      })
    ).id;
  const services = (sourceChoice = new SourceChoiceService(service(), new SemanticModelsService(service()))) => {
    const sources = new SemanticModelSourcesService(service());
    const queryTester = new DatasetQueryTestService(service(), discovery, sources, settings, sourceChoice);
    const queryChecks = new DatasetQueryCheckService(queryTester);
    return {
      tester: queryTester,
      authoring: new ElementAuthoringService(service(), elements, sources, sourceChoice, undefined as any, queryChecks),
      checks: new ElementCheckService(service(), discovery, settings, sourceChoice, queryChecks),
    };
  };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(16).toString('hex');
    await createFreshDatabase(APP);
    migrateDatabase(APP);
    await createFreshDatabase(WH);
    const warehouse = await openClient(WH);
    await warehouse.query(`
      CREATE TABLE customers (id int PRIMARY KEY, region text);
      CREATE TABLE orders (id int PRIMARY KEY, customer_id int, amount numeric);
      CREATE TABLE only_here (id int PRIMARY KEY, region text);
      INSERT INTO customers SELECT i, 'own' FROM generate_series(1, 50) i;
      INSERT INTO orders SELECT i, ((i % 20) + 1) * 1009 + 5, i FROM generate_series(1, 200) i;
    `);
    await warehouse.end();
    await createFreshDatabase(CRM);
    const other = await openClient(CRM);
    // The orders point at these customers, not at those of the model's own database
    await other.query(`
      CREATE TABLE customers (id int PRIMARY KEY, region text);
      CREATE TABLE doubles (id int, region text);
      INSERT INTO customers SELECT i * 1009 + 5, 'crm' FROM generate_series(1, 20) i;
      INSERT INTO doubles VALUES (1, 'a'), (1, 'b');
    `);
    await other.end();
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${pgSettings.user}:${pgSettings.password}@${pgSettings.host}:${pgSettings.port}/${APP}` });
    discovery = new DiscoveryService(service());
    elements = new SemanticModelElementsService(service());
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(APP);
    await dropDatabase(WH);
    await dropDatabase(CRM);
  });

  beforeEach(async () => {
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((...args: unknown[]) => void logs.push(JSON.stringify(args))) as any);
    }
    ({ tester, authoring, checks } = services());
    userId = randomUUID();
    modelId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } as any });
    ownConnection = await connect(`Own #${modelId}`, WH);
    crmConnection = await connect(`CRM #${modelId}`, CRM);
    await createModel(WH);
  });

  afterEach(async () => {
    // No request writes the query to a log or an audit row
    expect(logs.join('\n')).not.toContain(MARKER);
    expect(JSON.stringify(await audits())).not.toContain(MARKER);
    jest.restoreAllMocks();
  });

  async function createModel(databaseName: string | null) {
    const raw = model();
    validateAndFixModel(raw);
    const checked = checkOssieDocument(raw);
    expect(checked.schema.problems).toEqual([]);
    await prisma.semanticModel.deleteMany({ where: { id: modelId } });
    await prisma.semanticModel.create({
      data: { id: modelId, name: 'query connection', connectionId: ownConnection, databaseName, status: 'ready', sources: { create: { connectionId: ownConnection, databaseName, key: 'shop', position: 0 } }, model: checked.document as any },
    });
    await elements.ensureRows(modelId);
  }

  it('tests and checks the query on the new connection, and stores nothing', async () => {
    const before = await state();

    const own = await testQuery({ sql: SQL });
    expect(own).toMatchObject({ status: 'passed', rowCount: 50, reads: [{ sourceKey: 'shop', database: WH }] });
    const tested = await testQuery({ sql: SQL, datasetSource: crm() });
    expect(tested).toMatchObject({ status: 'passed', rowCount: 20, readOnlySession: 'in_place' });
    expect(tested.rows.every((r) => r[1] === 'crm')).toBe(true);
    expect(tested.reads).toEqual([expect.objectContaining({ database: CRM, schema: 'public', table: 'customers' })]);
    expect(tested.reads[0].sourceKey).not.toBe('shop');

    // A table only the model's own database has
    expect(await testQuery({ sql: 'SELECT o.id FROM public.only_here o', datasetSource: crm() })).toMatchObject({ status: 'failed', problems: [{ code: 'unknown_table' }] });
    expect((await check({ kind: 'dataset', fragment: fragment(), datasetSource: crm() })).check).toMatchObject({ status: 'passed' });
    const doubled = await check({ kind: 'dataset', fragment: fragment({ source: 'SELECT d.id, d.region FROM public.doubles d' }), datasetSource: crm() });
    expect(doubled.check).toMatchObject({ status: 'failed' });

    expect(await state()).toBe(before);
  });

  it('stores the dataset, its source, the keys of the other datasets and one version in one write', async () => {
    // A rejected query dataset of the time with one source comes back to that source
    await prisma.semanticModelElement.create({
      data: { semanticModelId: modelId, kind: 'dataset', key: 'gone', origin: 'user', reviewStatus: 'rejected', inModel: false, proposal: { kind: 'dataset', key: 'gone', index: 0, fragment: { ...fragment({ name: 'gone', source: `${SQL} AND c.id > 1` }) } } } as any,
    });
    const versions = await prisma.changeVersion.count({ where: { semanticModelId: modelId } });
    const asked = await testQuery({ sql: SQL, datasetSource: crm() });

    const created = await fromQuery();

    expect(created).toMatchObject({ modelVersion: 2, check: { status: 'passed' } });
    const sources = await sourceRows();
    expect(sources.map((s) => [s.connectionId, s.databaseName, s.position])).toEqual([[ownConnection, WH, 0], [crmConnection, CRM, 1]]);
    // The key the test announced is the one stored
    expect(asked.reads[0].sourceKey).toBe(sources[1].key);
    expect(statedSourceKeys(await dataset('crm_customers'))).toEqual([sources[1].key]);
    expect((await dataset('crm_customers')).source).toBe(SQL);

    // Every other dataset still tells its source, the query dataset that never named one too
    const refs = sources.map((s) => ({ key: s.key, connectionId: s.connectionId, databaseName: s.databaseName }));
    expect(statedSourceKey(await dataset('orders'))).toBe('shop');
    expect(statedSourceKeys(await dataset('order_totals'))).toEqual(['shop']);
    expect((await def()).datasets.map((d: any) => sourceOfDataset(d, refs)?.key)).toEqual(['shop', 'shop', sources[1].key]);
    expect(statedSourceKeys(((await row('dataset', 'gone'))!.proposal as any).fragment)).toEqual(['shop']);

    // The first version of the model, and this one
    expect(await prisma.changeVersion.count({ where: { semanticModelId: modelId } })).toBe(versions + 2);
    const last = (await audits()).at(-1);
    expect(last).toMatchObject({ action: 'semantic_model.element_created', meta: { sourceKind: 'query', sourcesAdded: [expect.objectContaining({ connectionId: crmConnection })] } });

    // The document names no connection
    const text = JSON.stringify((await stored()).model);
    for (const secret of [ownConnection, crmConnection, `CRM #${modelId}`, pgSettings.host]) expect(text).not.toContain(secret);
    expect(checkOssieDocument(JSON.parse(text)).schema.valid).toBe(true);

    // The old query dataset is still read in the first database, where `orders` is
    const old = await dataset('order_totals');
    expect((await tester.test(modelId, { sql: old.source, sourceKeys: statedSourceKeys(old) }, asAdmin(userId))).status).toBe('passed');
  });

  it('the same query on both databases is two datasets, each with its own rows; on the same database it is refused', async () => {
    await fromQuery({ name: 'own_customers', datasetSource: undefined });
    await fromQuery();
    const crmKey = (await sourceRows())[1].key;
    const both = [await dataset('own_customers'), await dataset('crm_customers')];
    expect(both.map((d) => d.source)).toEqual([SQL, SQL]);
    expect(both.map((d) => statedSourceKeys(d))).toEqual([['shop'], [crmKey]]);
    for (const [d, region, rowCount] of [[both[0], 'own', 50], [both[1], 'crm', 20]] as const) {
      const read = await testQuery({ sql: d.source, sourceKeys: statedSourceKeys(d) });
      expect(read).toMatchObject({ status: 'passed', rowCount });
      expect(new Set(read.rows.map((r) => r[1]))).toEqual(new Set([region]));
      const at = await row('dataset', d.name);
      expect((await check({ kind: 'dataset', fragment: d, elementId: at!.id })).check).toMatchObject({ status: 'passed' });
    }

    const before = await state();
    for (const [extra, key] of [
      [{ datasetSource: crm() }, 'crm_customers'],
      [{ datasetSource: undefined, sourceKeys: [crmKey] }, 'crm_customers'],
      [{ datasetSource: { connectionId: ownConnection, database: WH } }, 'own_customers'],
      [{ datasetSource: { sourceKey: 'shop' } }, 'own_customers'],
    ] as const) {
      expect(await refusal(fromQuery({ name: 'third', ...extra }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS', details: { key, pointer: '/source' } });
    }
    expect(await state()).toBe(before);

    // The query of the dataset that never named its source, on the other connection
    const warehouse = await openClient(CRM);
    try {
      await warehouse.query('CREATE TABLE orders (id int PRIMARY KEY, customer_id int, amount numeric); INSERT INTO orders VALUES (1, 1, 5)');
      const totals = await fromQuery({ name: 'crm_totals', sql: OLD_SQL, primaryKey: ['customer_id'] });
      expect(statedSourceKeys(totals.fragment)).toEqual([crmKey]);
    } finally {
      await warehouse.query('DROP TABLE orders');
      await warehouse.end();
    }
  });

  it('the query of a dataset that never named its source, on a connection the model does not have yet', async () => {
    const warehouse = await openClient(CRM);
    try {
      await warehouse.query('CREATE TABLE orders (id int PRIMARY KEY, customer_id int, amount numeric); INSERT INTO orders VALUES (1, 1, 5)');
      expect(await refusal(fromQuery({ name: 'again', sql: OLD_SQL, primaryKey: ['customer_id'], datasetSource: undefined }))).toMatchObject({ status: 409, details: { key: 'order_totals' } });
      await fromQuery({ name: 'crm_totals', sql: OLD_SQL, primaryKey: ['customer_id'] });
      expect(statedSourceKeys(await dataset('order_totals'))).toEqual(['shop']);
      expect(statedSourceKeys(await dataset('crm_totals'))).toEqual([(await sourceRows())[1].key]);
    } finally {
      await warehouse.query('DROP TABLE orders');
      await warehouse.end();
    }
  });

  it('an import that puts the same query on the other connection in its place gives it a row of its own', async () => {
    await fromQuery({ name: 'own_customers', datasetSource: undefined });
    await fromQuery();
    const interchange = new SemanticModelInterchangeService(service(), discovery, undefined, settings);
    const document = JSON.parse(JSON.stringify((await stored()).model));
    const importIt = async () => interchange.importDocument(modelId, { document: JSON.stringify(document), format: 'json', mode: 'replace' }, await version(), asAdmin(userId));
    const [def] = document.semantic_model;
    const other = def.datasets.find((d: any) => d.name === 'crm_customers');
    def.datasets = def.datasets.filter((d: any) => d !== other);
    await importIt();
    const own = await row('dataset', 'own_customers');
    await prisma.semanticModelElement.update({ where: { id: own!.id }, data: { reviewStatus: 'accepted', checkStatus: 'passed' } });

    def.datasets = def.datasets.map((d: any) => (d.name === 'own_customers' ? { ...other, name: 'moved' } : d));
    await importIt();
    const moved = await row('dataset', 'moved');
    expect(moved!.id).not.toBe(own!.id);
    // The review and the passed check of the first one say nothing about it
    expect(moved).toMatchObject({ reviewStatus: 'needs_review', checkStatus: 'not_checked' });
  });

  describe('restoring a removed dataset from a query that never named its source', () => {
    const restoring = () => new ElementRestoreService(service(), elements, authoring, checks, undefined as any);
    /** `order_totals` with rows that only the model's own database has; removed after version `from`. */
    async function removed() {
      await openModelHistory(prisma as any, modelId);
      const from = await version();
      const { items } = await loadState(prisma as any, { semanticModelId: modelId }, from);
      const lineageId = [...items].find(([, i]) => i.kind === 'dataset' && i.key === 'order_totals')![0];
      expect(statedSourceKeys(items.get(lineageId)!.side.fragment)).toEqual([]);
      const at = await row('dataset', 'order_totals');
      await elements.review(modelId, at!.id, 'rejected', await version(), userId);
      await elements.bulk(modelId, { action: 'delete_rejected' } as any, await version(), asAdmin(userId));
      expect(await dataset('order_totals')).toBeUndefined();
      return { from, lineageId };
    }

    it('comes back on the one source the model had then, and reads it', async () => {
      const { from, lineageId } = await removed();
      await fromQuery();
      const before = await state();
      const seen: any = await restoring().restore(modelId, from, lineageId, { dryRun: true }, await version(), asAdmin(userId));
      // `orders` is only in the first database: a check in the other one could not pass
      expect(seen).toMatchObject({ canRestore: true, refusals: [], impact: { check: { type: 'dataset_query', status: 'passed' } } });
      expect(await state()).toBe(before);
      await restoring().restore(modelId, from, lineageId, {}, await version(), asAdmin(userId));
      const back = await dataset('order_totals');
      expect(back.source).toBe(OLD_SQL);
      expect(statedSourceKeys(back)).toEqual(['shop']);
      expect(back.fields).toHaveLength(2);
      expect(await row('dataset', 'order_totals')).toMatchObject({ checkStatus: 'passed', inModel: true });
    });

    it('goes back to it also when the same query was added since on the other connection, under its name or another', async () => {
      const warehouse = await openClient(CRM);
      try {
        await warehouse.query('CREATE TABLE orders (id int PRIMARY KEY, customer_id int, amount numeric); INSERT INTO orders VALUES (1, 1, 5)');
        const { from, lineageId } = await removed();
        await fromQuery({ name: 'crm_totals', sql: OLD_SQL, primaryKey: ['customer_id'] });
        await restoring().restore(modelId, from, lineageId, {}, await version(), asAdmin(userId));
        const crmKey = (await sourceRows())[1].key;
        expect(statedSourceKeys(await dataset('order_totals'))).toEqual(['shop']);
        expect(statedSourceKeys(await dataset('crm_totals'))).toEqual([crmKey]);

        await createModel(WH);
        const again = await removed();
        await fromQuery({ name: 'order_totals', sql: OLD_SQL, primaryKey: ['customer_id'] });
        expect(statedSourceKeys(await dataset('order_totals'))).not.toEqual(['shop']);
        await restoring().restore(modelId, again.from, again.lineageId, {}, await version(), asAdmin(userId));
        expect(statedSourceKeys(await dataset('order_totals'))).toEqual(['shop']);
      } finally {
        await warehouse.query('DROP TABLE orders');
        await warehouse.end();
      }
    });

    it('is refused, with nothing written, when the version does not tell which source it was', async () => {
      await fromQuery();
      // As a model that got its second source before a query dataset was given a key
      const model = JSON.parse(JSON.stringify((await stored()).model));
      delete model.semantic_model[0].datasets.find((d: any) => d.name === 'order_totals').custom_extensions;
      await prisma.changeVersion.deleteMany({ where: { semanticModelId: modelId } });
      await prisma.semanticModel.update({ where: { id: modelId }, data: { model } });
      const { from, lineageId } = await removed();
      const before = await state();
      const seen: any = await restoring().restore(modelId, from, lineageId, { dryRun: true }, await version(), asAdmin(userId));
      expect(seen).toMatchObject({ canRestore: false, refusals: [{ code: 'RESTORE_SOURCE_MISSING', message: expect.stringContaining('does not say which connection') }] });
      expect(await refusal(restoring().restore(modelId, from, lineageId, {}, await version(), asAdmin(userId)))).toMatchObject({ status: 422, code: 'RESTORE_SOURCE_MISSING' });
      expect(await state()).toBe(before);
    });
  });

  it('a pair the model reads is that source: the same as with its key, nothing added', async () => {
    const created = await fromQuery({ datasetSource: { connectionId: ownConnection, database: WH } });
    expect(statedSourceKeys(created.fragment)).toEqual(['shop']);
    expect(await sourceRows()).toHaveLength(1);
    expect(JSON.stringify((await audits()).at(-1).meta)).not.toContain('sourcesAdded');
    const tested = await testQuery({ sql: SQL, datasetSource: { sourceKey: 'shop' } });
    expect(tested).toMatchObject({ status: 'passed', rowCount: 50 });
  });

  it('stores nothing when the test fails or cannot run, or the version is stale or overtaken', async () => {
    const before = await state();
    expect(await refusal(fromQuery({ sql: 'SELECT o.id FROM public.only_here o' }))).toMatchObject({ status: 422, code: 'QUERY_TABLE_NOT_FOUND' });
    expect(await refusal(fromQuery({ sql: 'SELECT c.id / 0 AS id FROM public.customers c' }))).toMatchObject({ status: 422, code: 'QUERY_FAILS' });
    expect(await refusal(fromQuery({ sql: 'DELETE FROM public.customers' }))).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });
    expect(await refusal(fromQuery({}, 7))).toMatchObject({ status: 409, code: 'MODEL_VERSION_STALE' });
    expect(await refusal(fromQuery({ datasetSource: { connectionId: randomUUID(), database: CRM } }))).toMatchObject({ status: 404 });
    await prisma.dataConnection.update({ where: { id: crmConnection }, data: { port: 1 } });
    expect(await refusal(fromQuery())).toMatchObject({ status: 503, code: 'CONNECTION_UNAVAILABLE' });
    await prisma.dataConnection.update({ where: { id: crmConnection }, data: { lastTestResult: false } });
    expect(await refusal(fromQuery())).toMatchObject({ status: 422, code: 'SOURCE_NOT_DISCOVERABLE' });
    expect(await state()).toBe(before);
  });

  it('a write that fails or is overtaken leaves no source row and no key', async () => {
    const before = await state();
    const body = datasetFromQuerySchema.parse({ sql: SQL, name: 'crm_customers', primaryKey: ['id'], datasetSource: crm() });
    // The audit row of the create, the last write of its transaction, does not go in
    await prisma.$executeRawUnsafe(`ALTER TABLE audit_events ADD CONSTRAINT no_create CHECK (action <> 'semantic_model.element_created') NOT VALID`);
    try {
      await expect(authoring.createFromQuery(modelId, body, 1, asAdmin(userId))).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE audit_events DROP CONSTRAINT no_create');
    }
    expect(await state()).toBe(before);

    // Another write lands while the query runs
    const overtaking = {
      connectionsToUse: async () => [],
      assertNewSources: async () => void (await prisma.semanticModel.update({ where: { id: modelId }, data: { modelVersion: { increment: 1 } } })),
    };
    const late = services(new SourceChoiceService(service(), overtaking as never)).authoring;
    expect(await refusal(late.createFromQuery(modelId, body, 1, asAdmin(userId)))).toMatchObject({ status: 409, code: 'MODEL_VERSION_STALE' });
    expect(await sourceRows()).toHaveLength(1);
    expect((await def()).datasets).toHaveLength(2);
  });

  it('proves a relationship with an unstored query dataset of the new connection, over the rows of that connection', async () => {
    const before = await state();
    const relationship = { name: 'orders_to_crm', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] };
    const body = { kind: 'relationship', fragment: relationship, datasetFragment: fragment({ name: 'customers' }) };

    // All 20 customer ids of the orders are in the other database, none in the model's own
    expect((await check({ ...body, datasetSource: crm() })).check).toMatchObject({ status: 'passed', evidence: { kind: 'cross_source', sampledKeys: 20, matchedKeys: 20 } });
    expect((await check(body)).check!.status).not.toBe('passed');

    // A query that writes is not proven, and nothing is sent for it
    const writes = await check({ ...body, datasetFragment: fragment({ name: 'customers', source: `DELETE FROM public.customers WHERE region = '${MARKER}'` }), datasetSource: crm() });
    expect(writes.check?.status ?? 'inconclusive').toBe('inconclusive');
    const missing = await check({ ...body, datasetFragment: fragment({ name: 'customers', source: 'SELECT o.id, o.region FROM public.only_here o' }), datasetSource: crm() });
    expect(missing.check!.status).not.toBe('passed');
    expect(await state()).toBe(before);

    await fromQuery({ name: 'customers' });
    const saved = await authoring.create(modelId, createElementSchema.parse({ kind: 'relationship', fragment: relationship }), await version(), asAdmin(userId));
    await new RelationshipRecheckService(service(), discovery, settings).recheck(modelId, saved.element.id, await version(), asAdmin(userId));
    expect(await row('relationship', 'orders_to_crm')).toMatchObject({ checkStatus: 'passed', evidence: { matchedKeys: 20 } });
  });

  it('a source for the whole connection: the query has to name the database asked for, in every step', async () => {
    await createModel(null);
    const datasetSource = { connectionId: ownConnection, database: CRM };
    const before = await state();

    const silent = await testQuery({ sql: SQL, datasetSource });
    expect(silent.status).toBe('inconclusive');
    expect(silent.checks.find((c) => c.name === 'tables_exist')).toMatchObject({ outcome: 'inconclusive', code: 'database_unknown' });
    expect(silent.rows).toEqual([]);
    expect(await testQuery({ sql: inDatabase(WH), datasetSource })).toMatchObject({ status: 'failed', problems: [{ code: 'unknown_table' }], rows: [] });
    expect((await check({ kind: 'dataset', fragment: fragment(), datasetSource })).check).toMatchObject({ status: 'inconclusive' });
    const relationship = { name: 'r', from: 'orders', to: 'crm_customers', from_columns: ['customer_id'], to_columns: ['id'] };
    expect((await check({ kind: 'relationship', fragment: relationship, datasetFragment: fragment(), datasetSource })).check).toMatchObject({ status: 'inconclusive', reasonCode: 'database_unknown' });
    expect(await refusal(fromQuery({ datasetSource }))).toMatchObject({ status: 503, details: { reason: 'database_unknown' } });
    expect(await refusal(fromQuery({ sql: inDatabase(WH), datasetSource }))).toMatchObject({ status: 422, code: 'QUERY_TABLE_NOT_FOUND' });
    expect(await state()).toBe(before);

    expect(await testQuery({ sql: inDatabase(CRM), datasetSource })).toMatchObject({ status: 'passed', rowCount: 20 });
    const created = await fromQuery({ sql: inDatabase(CRM), datasetSource });
    expect(created).toMatchObject({ check: { status: 'passed' }, fragment: { source: inDatabase(CRM) } });
    // The database is in the query: the same text reads the same rows, whichever database is asked for
    expect(await refusal(fromQuery({ name: 'again', sql: inDatabase(CRM), datasetSource }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS' });
    expect(await refusal(fromQuery({ name: 'again', sql: inDatabase(CRM), datasetSource: { connectionId: ownConnection, database: WH } }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS' });
    expect(statedSourceKeys(created.fragment)).toEqual(['shop']);
    expect(await sourceRows()).toHaveLength(1);
  });

  it.each(['0.1.1', '0.3'] as const)('an export as Ossie %s and its import change nothing, and the file names no connection', async (spec) => {
    await fromQuery();
    const before = await stored();
    const [, second] = await sourceRows();
    const file = (await new SemanticModelsService(service()).exportDocument(modelId, { format: 'yaml', spec }, userId)).body;
    expect(file).toContain(second.key);
    for (const secret of [ownConnection, crmConnection, `CRM #${modelId}`, `Own #${modelId}`, pgSettings.host]) expect(file).not.toContain(secret);

    const interchange = new SemanticModelInterchangeService(service(), discovery, undefined, settings);
    const out = await interchange.importDocument(modelId, { document: file, mode: 'replace' }, before.modelVersion, asAdmin(userId));
    expect(out.valid).toBe(true);
    const imported = await dataset('crm_customers');
    expect(imported.source).toBe(SQL);
    expect(statedSourceKeys(imported)).toEqual([second.key]);
    expect(statedSourceKeys(await dataset('order_totals'))).toEqual(['shop']);
    expect(await sourceRows()).toHaveLength(2);
    if (spec === '0.1.1') expect(await stored()).toMatchObject({ model: before.model as any, modelVersion: before.modelVersion });
  });
});
