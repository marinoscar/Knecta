/**
 * #620 against a real PostgreSQL: creating, replacing and checking elements
 * through Prisma (jsonb, the unique key, transactions), with a second database
 * as the warehouse so that the catalog reads, the relationship proof and the
 * metric dry run are the real read-only ones.
 *
 * Opt-in: runs only with ELEMENT_AUTHORING_IT=1. The connection comes from the
 * AUTH_E2E_PG_* variables (default postgres/postgres on 127.0.0.1:5432); the
 * user needs CREATEDB. The spec creates, migrates and drops its two databases.
 *
 *   ELEMENT_AUTHORING_IT=1 npx jest --config ./test/jest.config.js semantic-model-element-authoring.pg -w 1
 */
import { randomBytes, randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { HttpException } from '@nestjs/common';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { ElementAuthoringService } from '../src/semantic-models/elements/element-authoring.service';
import { ElementCheckService } from '../src/semantic-models/elements/element-check.service';
import { RelationshipRecheckService } from '../src/semantic-models/elements/relationship-recheck.service';
import { MetricRecheckService } from '../src/semantic-models/elements/metric-recheck.service';
import { checkElementSchema, createElementSchema, replaceElementSchema } from '../src/semantic-models/dto/elements.dto';
import type { PrismaService } from '../src/prisma/prisma.service';

const describeIf = process.env.ELEMENT_AUTHORING_IT === '1' ? describe : describe.skip;
const APP = 'knecta_authoring_app';
const WH = 'knecta_authoring_wh';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string, type = 'integer', expression = name) => {
  const f: any = { name, expression: expr(expression), description: 'SECRET-DESCRIPTION' };
  setKnectaValues(f, { data_type: type });
  return f;
};

const model = () => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'customers', source: `${WH}.public.customers`, primary_key: ['id'], fields: [field('id'), field('region', 'text')] },
        {
          name: 'orders',
          source: `${WH}.public.orders`,
          primary_key: ['id'],
          fields: [field('id'), field('customer_id'), field('amount', 'numeric'), field('note', 'text')],
        },
      ],
      relationships: [{ name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] }],
      metrics: [{ name: 'revenue_per_order', expression: expr('SUM(orders.amount) / COUNT(DISTINCT orders.id)') }],
    },
  ],
});

const returnsDataset = (extra: Record<string, unknown> = {}) => ({
  name: 'returns',
  source: `${WH}.public.returns`,
  primary_key: ['id'],
  fields: [field('id'), field('order_id'), field('reason', 'text')],
  ...extra,
});
const returnsToOrders = (name: string) => ({ name, from: 'returns', to: 'orders', from_columns: ['order_id'], to_columns: ['id'] });
const FRESH = { origin: 'user', reviewStatus: 'needs_review', checkStatus: 'not_checked', reasonCode: null, evidence: {}, proposal: null, inModel: true, editedByUser: false };

describeIf('Element authoring on PostgreSQL (#620)', () => {
  let prisma: PrismaClient;
  let discovery: DiscoveryService;
  let elements: SemanticModelElementsService;
  let authoring: ElementAuthoringService;
  let checks: ElementCheckService;
  let userId: string;
  let modelId: string;

  const settings: any = { getSettings: async () => ({}) };
  const service = () => prisma as unknown as PrismaService;
  const version = async () => (await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } })).modelVersion;
  const def = async () => ((await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } })).model as any).semantic_model[0];
  const row = (kind: string, key: string) => prisma.semanticModelElement.findFirst({ where: { semanticModelId: modelId, kind: kind as any, key } });
  const create = async (body: unknown) => authoring.create(modelId, createElementSchema.parse(body), await version(), userId);
  const put = async (kind: string, key: string, fragment: unknown, dryRun = false) =>
    authoring.replace(modelId, (await row(kind, key))!.id, replaceElementSchema.parse({ fragment, dryRun }), await version(), userId);
  const check = (body: unknown) => checks.check(modelId, checkElementSchema.parse(body), undefined, userId);
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: HttpException) => ({ status: e.getStatus(), ...(e.getResponse() as object) }),
    );

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(16).toString('hex');
    await createFreshDatabase(APP);
    migrateDatabase(APP);
    await createFreshDatabase(WH);
    const warehouse = await openClient(WH);
    await warehouse.query(`
      CREATE TABLE customers (id int PRIMARY KEY, region text);
      CREATE TABLE orders (id int PRIMARY KEY, customer_id int, amount numeric, note text, total numeric);
      CREATE TABLE returns (id int PRIMARY KEY, order_id int, reason text);
      INSERT INTO customers SELECT i * 37, 'r' || (i % 3) FROM generate_series(1, 50) i;
      INSERT INTO orders SELECT i * 1009 + 5, ((i % 50) + 1) * 37, i, 'n' || i, i FROM generate_series(1, 200) i;
      INSERT INTO returns SELECT i * 7919, CASE WHEN i <= 95 THEN i * 1009 + 5 ELSE i * 3 + 1000000 END, 'x' FROM generate_series(1, 100) i;
    `);
    await warehouse.end();
    prisma = new PrismaClient({
      datasourceUrl: `postgresql://${pgSettings.user}:${pgSettings.password}@${pgSettings.host}:${pgSettings.port}/${APP}`,
    });
    discovery = new DiscoveryService(service());
    elements = new SemanticModelElementsService(service());
    authoring = new ElementAuthoringService(service(), elements, new SemanticModelSourcesService(service()), new SourceChoiceService(service(), {} as never));
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(APP);
    await dropDatabase(WH);
  });

  beforeEach(async () => {
    // A new service each time, so the rate limit of one test does not count in the next
    checks = new ElementCheckService(service(), discovery, settings, new SourceChoiceService(service(), {} as never));
    userId = randomUUID();
    modelId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } as any });
    const connection = await prisma.dataConnection.create({
      data: {
        name: modelId,
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: WH,
        username: pgSettings.user,
        encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
      } as any,
    });
    const raw = model();
    validateAndFixModel(raw);
    const checked = checkOssieDocument(raw);
    expect(checked.schema.problems).toEqual([]);
    await prisma.semanticModel.create({
      data: { id: modelId, name: 'authoring', connectionId: connection.id, databaseName: WH, status: 'ready', sources: { create: { connectionId: connection.id, databaseName: WH, key: 'shop', position: 0 } }, model: checked.document as any },
    });
    await elements.ensureRows(modelId);
    await prisma.semanticModelElement.updateMany({ where: { semanticModelId: modelId }, data: { checkStatus: 'passed', reviewStatus: 'accepted' } });
  });

  it('stores a dataset with two relationships in one write, or nothing', async () => {
    const invalid = await refusal(
      create({ kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders('a'), { ...returnsToOrders('b'), from_columns: ['zz'] }] }),
    );
    expect(invalid).toMatchObject({ status: 422 });
    expect(await version()).toBe(1);
    expect(await row('dataset', 'returns')).toBeNull();

    const created = await create({ kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders('a'), returnsToOrders('b')] });
    expect(created.modelVersion).toBe(2);
    for (const e of [created.element, ...created.fields!, ...created.relationships!]) expect(await row(e.kind, e.key)).toMatchObject(FRESH);
    expect(await row('field', 'orders.amount')).toMatchObject({ reviewStatus: 'accepted', checkStatus: 'passed', editedByUser: false });
    const audits = JSON.stringify(await prisma.auditEvent.findMany({ where: { targetId: modelId } }));
    expect(audits).toContain('semantic_model.element_created');
    expect(audits).not.toContain('SECRET');
  });

  it('resets the rows when a rejected dataset is created again', async () => {
    await create({ kind: 'dataset', fragment: returnsDataset() });
    await prisma.semanticModelElement.updateMany({
      where: { semanticModelId: modelId, key: { startsWith: 'returns' } },
      data: { reviewStatus: 'accepted', checkStatus: 'passed', evidence: { a: 1 }, editedByUser: true, origin: 'generated' },
    });
    const old = (await row('dataset', 'returns'))!;
    await elements.review(modelId, old.id, 'rejected', await version(), userId);
    const again = await create({ kind: 'dataset', fragment: returnsDataset({ fields: [field('id'), field('order_id')] }) });
    expect(again.element.id).toBe(old.id);
    for (const e of [again.element, ...again.fields!]) expect(await row(e.kind, e.key)).toMatchObject(FRESH);
    expect(await row('field', 'returns.reason')).toBeNull();
  });

  it('renames a dataset with its rows, rejected fields included', async () => {
    const dataset = (await row('dataset', 'orders'))!;
    const amount = (await row('field', 'orders.amount'))!;
    await elements.review(modelId, (await row('field', 'orders.note'))!.id, 'rejected', await version(), userId);
    const fragment = { ...(await def()).datasets[1], name: 'purchases' };

    await put('dataset', 'orders', fragment, true);
    expect(await version()).toBe(2);

    const renamed = await put('dataset', 'orders', fragment);
    expect(renamed.element).toMatchObject({ id: dataset.id, key: 'purchases', reviewStatus: 'accepted', editedByUser: true });
    expect(await row('field', 'purchases.amount')).toMatchObject({ id: amount.id, reviewStatus: 'accepted' });
    expect((await def()).relationships[0].from).toBe('purchases');
    expect((await def()).metrics[0].expression.dialects[0].expression).toBe('SUM(purchases.amount) / COUNT(DISTINCT purchases.id)');
    const rejected = (await row('field', 'purchases.note'))!;
    expect(rejected.inModel).toBe(false);
    await elements.review(modelId, rejected.id, 'accepted', await version(), userId);
    expect((await def()).datasets[1].fields.map((f: any) => f.name)).toContain('note');
    expect(await prisma.semanticModelElement.count({ where: { semanticModelId: modelId, key: { startsWith: 'orders.' } } })).toBe(0);
  });

  it('checks candidates against the warehouse and stores only audit rows', async () => {
    const before = JSON.stringify(await def());
    expect((await check({ kind: 'dataset', fragment: returnsDataset() })).check).toMatchObject({ status: 'passed' });
    expect((await check({ kind: 'dataset', fragment: returnsDataset({ fields: [field('id'), field('nope')] }) })).check).toMatchObject({ reasonCode: 'COLUMN_NOT_FOUND' });
    expect((await check({ kind: 'dataset', fragment: returnsDataset({ source: `${WH}.public.gone` }) })).check).toMatchObject({ reasonCode: 'SOURCE_NOT_FOUND' });
    expect((await check({ kind: 'field', dataset: 'orders', fragment: field('total', 'numeric') })).check).toMatchObject({ status: 'passed', evidence: { dataType: 'numeric' } });

    const proof = await check({ kind: 'relationship', fragment: returnsToOrders('r'), datasetFragment: returnsDataset() });
    expect(proof.check).toMatchObject({ status: 'passed' });
    expect(proof.warnings).toEqual([expect.objectContaining({ code: 'rows_without_match', count: 5 })]);
    expect(
      (await check({ kind: 'relationship', fragment: returnsToOrders('r'), datasetFragment: returnsDataset({ source: `${WH}.public.gone` }) })).check,
    ).toMatchObject({ status: 'inconclusive' });
    const failed = { name: 'r', from: 'orders', to: 'customers', from_columns: ['id'], to_columns: ['id'] };
    expect((await check({ kind: 'relationship', fragment: failed })).check).toMatchObject({ status: 'failed' });

    const sum = await check({ kind: 'metric', fragment: { name: 's', expression: expr('SUM(orders.amount)') } });
    expect(sum).toMatchObject({ check: { status: 'passed', evidence: { checks: { dry_run: 'passed' } } }, warnings: [{ code: 'plain_aggregate' }] });

    expect([await version(), JSON.stringify(await def())]).toEqual([1, before]);
    expect(await prisma.auditEvent.count({ where: { targetId: modelId, action: 'semantic_model.candidate_checked' } })).toBe(8);
  });

  it('checks a saved element again and refuses to accept a failed relationship', async () => {
    await create({ kind: 'relationship', fragment: { name: 'bad', from: 'orders', to: 'customers', from_columns: ['id'], to_columns: ['id'] } });
    const metric = await create({ kind: 'metric', fragment: { name: 'sum', expression: expr('SUM(orders.amount)') } });
    const bad = (await row('relationship', 'bad'))!;

    await new RelationshipRecheckService(service(), discovery, settings).recheck(modelId, bad.id, await version(), userId);
    expect((await row('relationship', 'bad'))!.checkStatus).toBe('failed');
    const recheck = await new MetricRecheckService(service(), discovery, settings).recheck(modelId, metric.element.id, await version(), userId);
    expect(recheck.element).toMatchObject({ checkStatus: 'passed', evidence: { warnings: ['plain_aggregate'] } });

    expect(await refusal(elements.review(modelId, bad.id, 'accepted', await version(), userId))).toMatchObject({
      status: 409,
      code: 'RELATIONSHIP_NOT_PROVEN',
      details: { keys: ['bad'] },
    });
    const bulk: any = await elements.bulk(modelId, { action: 'accept', filter: {}, includeFailedChecks: true }, await version(), userId);
    expect(bulk.excluded.failedChecks).toBe(1);
  });
});
