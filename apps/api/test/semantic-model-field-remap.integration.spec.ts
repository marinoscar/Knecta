/**
 * OD.16 (#584): HTTP contract of the remap route: permissions, DTO, If-Match,
 * every error code, the dry run and the audit row. Prisma is mocked; the
 * semantic model and element tables are served by an in-memory store so that
 * the services run their real logic. The catalog calls of discovery are stubbed.
 */
import { EventEmitter2 } from '@nestjs/event-emitter';
import request from 'supertest';
import { randomBytes, randomUUID } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { expr, field, shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { DiscoveryService } from '../src/discovery/discovery.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740bb';
const QUESTION = 'Total revenue of the northern branch?';
const SQL = 'SELECT SUM(o.amount) FROM public.orders o';

const column = (name: string, dataType = 'text') => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: false });

describe('Remap a field (Integration, OD.16)', () => {
  let context: TestContext;
  let store: any;
  let columns: ReturnType<typeof column>[];
  let supportsCatalog: jest.SpyInstance;
  let listColumns: jest.SpyInstance;

  const server = () => context.app.getHttpServer();
  const url = (elementId: string) => `/api/semantic-models/${MODEL_ID}/elements/${elementId}/remap`;
  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const snapshot = () => JSON.stringify([store.models, store.elements, store.audits]);

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
    const discovery = context.module.get(DiscoveryService);
    supportsCatalog = jest.spyOn(discovery, 'supportsCatalog');
    listColumns = jest.spyOn(discovery, 'listColumns');
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    columns = [
      column('order_id', 'integer'),
      column('customer_id'),
      column('amount'),
      column('amount_total'),
      column('order_date'),
      column('counted', 'integer'),
    ];
    supportsCatalog.mockReset().mockResolvedValue(true);
    listColumns.mockReset().mockImplementation(async () => ({ data: columns }));
    store = createFakePrisma();

    const raw = shopModel();
    raw.semantic_model[0].datasets[1].fields.push(field('net', { expression: expr('amount * 0.9') }));
    validateAndFixModel(raw);
    const document = checkOssieDocument(raw).document;
    await store.semanticModel.create({
      data: {
        id: MODEL_ID,
        name: 'shop',
        model: document,
        modelVersion: 1,
        connectionId: randomUUID(),
        databaseName: 'db',
        connection: { dbType: 'postgresql' },
      },
    });
    for (const t of ['semanticModel', 'semanticModelElement', 'semanticModelRun'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op]) (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => store[t][op](args));
      }
    }
    (context.prismaMock.$transaction as jest.Mock).mockImplementation((fn: any) => store.$transaction(fn));
    (context.prismaMock.ontology.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'ont-1',
        concepts: [{ id: 'con-1', name: 'Order', mapping: { objectMappings: [{ expression: 'orders.amount' }], linkMappings: [] } }],
        verifiedQueries: [{ id: 'vq-1', question: QUESTION, sql: SQL, status: 'active' }],
      },
    ]);
  });

  async function contributor() {
    const user = await createMockContributorUser(context);
    // Review rows are created on the first read
    await request(server()).get(`/api/semantic-models/${MODEL_ID}/elements/summary`).set(authHeader(user.accessToken)).expect(200);
    return user;
  }

  async function without(permission: string) {
    const user = await contributor();
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== permission);
    }
    return user;
  }

  const remap = (user: { accessToken: string }, elementId: string, body: unknown, ifMatch?: string) => {
    const req = request(server()).post(url(elementId)).set(authHeader(user.accessToken));
    if (ifMatch !== undefined) req.set('If-Match', ifMatch);
    return req.send(body as object);
  };

  const fieldId = () => row('field', 'orders.amount').id;

  describe('permissions and request', () => {
    it('401 without a token', async () => {
      await request(server()).post(url(randomUUID())).send({ toColumn: 'amount_total' }).expect(401);
    });

    it('403 without semantic_models:write, and for a viewer; nothing is read from the warehouse', async () => {
      const reader = await without('semantic_models:write');
      await remap(reader, fieldId(), { toColumn: 'amount_total' }, '1').expect(403);
      const viewer = await createMockViewerUser(context);
      await remap(viewer, fieldId(), { toColumn: 'amount_total', dryRun: true }).expect(403);
      expect(listColumns).not.toHaveBeenCalled();
    });

    it.each([
      ['no toColumn', {}],
      ['an empty toColumn', { toColumn: '' }],
      ['a toColumn over 500 characters', { toColumn: 'c'.repeat(501) }],
      ['a dryRun that is not a boolean', { toColumn: 'amount_total', dryRun: 'yes' }],
      ['an unknown property', { toColumn: 'amount_total', force: true }],
    ])('400 for %s', async (_what, body) => {
      const user = await contributor();
      await remap(user, fieldId(), body, '1').expect(400);
      expect(store.models[0].modelVersion).toBe(1);
    });

    it('400 for an element id that is no uuid and an unreadable If-Match', async () => {
      const user = await contributor();
      await remap(user, 'nope', { toColumn: 'amount_total' }, '1').expect(400);
      const res = await remap(user, fieldId(), { toColumn: 'amount_total' }, 'abc').expect(400);
      expect(res.body.code).toBe('INVALID_IF_MATCH');
    });
  });

  describe('If-Match', () => {
    it('428 on an apply without it', async () => {
      const user = await contributor();
      const res = await remap(user, fieldId(), { toColumn: 'amount_total' }).expect(428);
      expect(res.body.code).toBe('PRECONDITION_REQUIRED');
    });

    it('409 MODEL_VERSION_STALE on an apply and on a dry run, with the current version', async () => {
      const user = await contributor();
      for (const dryRun of [false, true]) {
        const res = await remap(user, fieldId(), { toColumn: 'amount_total', dryRun }, '"7"').expect(409);
        expect(res.body).toMatchObject({ code: 'MODEL_VERSION_STALE', details: { modelVersion: 1 } });
      }
      expect(store.models[0].modelVersion).toBe(1);
    });
  });

  describe('refusals', () => {
    async function refused(elementId: () => string, toColumn: string, status: number, code: string) {
      const user = await contributor();
      const id = elementId();
      const before = snapshot();
      const res = await remap(user, id, { toColumn }, '1').expect(status);
      expect(res.body.code).toBe(code);
      expect(snapshot()).toBe(before);
      return res.body;
    }

    it('404 for a model or an element that does not exist', async () => {
      const user = await contributor();
      await request(server())
        .post(`/api/semantic-models/${randomUUID()}/elements/${fieldId()}/remap`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '1')
        .send({ toColumn: 'amount_total' })
        .expect(404);
      await refused(() => randomUUID(), 'amount_total', 404, 'ELEMENT_NOT_FOUND');
    });

    it('400 NOT_A_FIELD', async () => {
      await refused(() => row('metric', 'order_count').id, 'amount_total', 400, 'NOT_A_FIELD');
    });

    it('400 COMPUTED_FIELD', async () => {
      await refused(() => row('field', 'orders.net').id, 'amount_total', 400, 'COMPUTED_FIELD');
    });

    it('400 COLUMN_UNCHANGED, without letter case', async () => {
      await refused(fieldId, 'AMOUNT', 400, 'COLUMN_UNCHANGED');
    });

    it('409 ELEMENT_NOT_IN_MODEL for a rejected field', async () => {
      await refused(
        () => {
          const target = row('field', 'orders.order_date');
          target.inModel = false;
          return target.id;
        },
        'amount_total',
        409,
        'ELEMENT_NOT_IN_MODEL',
      );
    });

    it('409 COLUMN_NOT_FOUND', async () => {
      await refused(fieldId, 'gone', 409, 'COLUMN_NOT_FOUND');
    });

    it('409 COLUMN_IN_USE with the fields that hold it', async () => {
      const body = await refused(fieldId, 'order_id', 409, 'COLUMN_IN_USE');
      expect(body.details).toEqual({ fields: ['order_id'] });
    });

    it('422 TYPE_INCOMPATIBLE with both types', async () => {
      const body = await refused(fieldId, 'counted', 422, 'TYPE_INCOMPATIBLE');
      expect(body.details).toEqual({ typeFrom: 'text', typeTo: 'integer' });
    });

    it('422 when the changed document would not be valid', async () => {
      const user = await contributor();
      // A model that is already invalid cannot be stored again
      delete store.models[0].model.semantic_model[0].datasets[2].source;
      const before = snapshot();
      const res = await remap(user, fieldId(), { toColumn: 'amount_total' }, '1').expect(422);
      expect(['MODEL_INVALID', 'OSSIE_SCHEMA_INVALID']).toContain(res.body.code);
      expect(snapshot()).toBe(before);
    });

    it.each([
      ['unsupported_engine', () => supportsCatalog.mockResolvedValue(false)],
      ['discovery_failed', () => listColumns.mockRejectedValue(new Error('connect ECONNREFUSED'))],
      ['permission_denied', () => listColumns.mockRejectedValue(new Error('permission denied for table orders'))],
      ['table_not_listed', () => listColumns.mockResolvedValue({ data: [] })],
    ])('503 CATALOG_UNAVAILABLE (%s): never a blind write, on an apply or a dry run', async (reason, arrange) => {
      const user = await contributor();
      arrange();
      const before = snapshot();
      for (const dryRun of [false, true]) {
        const res = await remap(user, fieldId(), { toColumn: 'amount_total', dryRun }, '1').expect(503);
        expect(res.body).toMatchObject({ code: 'CATALOG_UNAVAILABLE', details: { reason } });
        expect(res.text).not.toContain('ECONNREFUSED');
      }
      expect(snapshot()).toBe(before);
    });

    it('503 CATALOG_UNAVAILABLE (no_table) for a source that names no table', async () => {
      const user = await contributor();
      store.models[0].model.semantic_model[0].datasets[1].source = 'orders';
      const res = await remap(user, fieldId(), { toColumn: 'amount_total' }, '1').expect(503);
      expect(res.body.details).toEqual({ reason: 'no_table' });
    });
  });

  describe('announcing the change (#614)', () => {
    let emit: jest.SpyInstance;
    let committed: number;
    /** How many transactions had committed at each announcement. */
    let announcedAfter: number[];

    beforeEach(() => {
      committed = 0;
      announcedAfter = [];
      (context.prismaMock.$transaction as jest.Mock).mockImplementation(async (fn: any) => {
        const out = await store.$transaction(fn);
        committed += 1;
        return out;
      });
      // The listeners are not part of this spec
      emit = jest.spyOn(context.module.get(EventEmitter2), 'emit').mockImplementation(() => {
        announcedAfter.push(committed);
        return true;
      });
    });
    afterEach(() => emit.mockRestore());

    const announced = () => emit.mock.calls.filter(([name]) => name === 'semantic_model.changed');

    it('once, after the commit, with the person who applied it', async () => {
      const user = await contributor();
      committed = 0;
      await remap(user, fieldId(), { toColumn: 'amount_total' }, '1').expect(200);
      expect(announced()).toEqual([['semantic_model.changed', { semanticModelId: MODEL_ID, userId: user.id }]]);
      expect(announcedAfter).toEqual([1]);
    });

    it('not on a dry run and not for a stale version', async () => {
      const user = await contributor();
      await remap(user, fieldId(), { toColumn: 'amount_total', dryRun: true }).expect(200);
      await remap(user, fieldId(), { toColumn: 'amount_total' }, '7').expect(409);
      expect(announced()).toEqual([]);
    });

    it('not when the transaction fails', async () => {
      const user = await contributor();
      (context.prismaMock.$transaction as jest.Mock).mockRejectedValue(new Error('could not commit'));
      await remap(user, fieldId(), { toColumn: 'amount_total' }, '1').expect(500);
      expect(announced()).toEqual([]);
    });
  });

  describe('dry run and apply', () => {
    it('the dry run answers the preview and writes nothing, also without If-Match', async () => {
      const user = await contributor();
      // The first read stored the review rows
      (context.prismaMock.$transaction as jest.Mock).mockClear();
      const before = snapshot();

      const res = await remap(user, fieldId(), { toColumn: 'amount_total', dryRun: true }).expect(200);

      expect(res.body.data).toMatchObject({
        modelVersion: 1,
        field: { elementId: fieldId(), key: 'orders.amount', dataset: 'orders', name: 'amount' },
        from: 'amount',
        to: 'amount_total',
        typeFrom: 'text',
        typeTo: 'text',
        typeChange: 'compatible',
        dependents: {
          metrics: [{ elementId: row('metric', 'total_revenue').id, key: 'total_revenue', rewritten: true, needsEdit: false }],
          concepts: [{ id: 'con-1', ontologyId: 'ont-1', name: 'Order' }],
          conceptCount: 1,
          verifiedQueries: [{ id: 'vq-1', ontologyId: 'ont-1', question: QUESTION }],
          verifiedQueryCount: 1,
        },
      });
      // The SQL of a verified query is never returned
      expect(res.text).not.toContain('SELECT SUM');
      expect(snapshot()).toBe(before);
      expect(context.prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it('gives counts only, no concept or query detail, without ontologies:read', async () => {
      const user = await without('ontologies:read');

      const res = await remap(user, fieldId(), { toColumn: 'amount_total', dryRun: true }).expect(200);

      expect(res.body.data.dependents).toMatchObject({ concepts: [], conceptCount: 1, verifiedQueries: [], verifiedQueryCount: 1 });
      for (const hidden of [QUESTION, 'con-1', 'vq-1', 'ont-1']) expect(res.text).not.toContain(hidden);
    });

    it('applies with one version step and audits ids and names only', async () => {
      const user = await contributor();

      const res = await remap(user, fieldId(), { toColumn: 'AMOUNT_TOTAL' }, 'W/"1"').expect(200);

      expect(res.body.data).toMatchObject({ modelVersion: 2, to: 'amount_total' });
      expect(store.models[0].modelVersion).toBe(2);
      expect(row('field', 'orders.amount')).toMatchObject({ editedByUser: true, reviewStatus: 'needs_review' });
      expect(row('metric', 'total_revenue')).toMatchObject({ checkStatus: 'not_checked', evidence: { fieldRemapped: true } });
      const audits = store.audits.filter((a: any) => a.action === 'semantic_model.field_remapped');
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ actorUserId: user.id, targetType: 'semantic_model', targetId: MODEL_ID });
      expect(audits[0].meta).toEqual({
        semanticModelId: MODEL_ID,
        elementId: fieldId(),
        dataset: 'orders',
        field: 'amount',
        fromColumn: 'amount',
        toColumn: 'amount_total',
        modelVersion: 2,
      });
      for (const secret of ['SUM(', QUESTION, 'SELECT']) expect(JSON.stringify(audits)).not.toContain(secret);
    });
  });
});
