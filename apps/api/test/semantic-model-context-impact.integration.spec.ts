/**
 * SCE.7 (#1341): `POST /api/semantic-models/:id/context/impact` over HTTP:
 * which datasets and metrics a changed context touches, its errors, rights and
 * rate limit, and that it writes, logs and audits nothing; and the scope
 * `context_change` of a regeneration run. Prisma is mocked; the model, context,
 * run and audit tables are served by an in-memory store.
 */
import request from 'supertest';
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { CONTEXT_IMPACT_RATE_LIMIT } from '../src/semantic-models/context/context-impact.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740bb';
const CONNECTION_ID = 'c0a80101-0000-4000-8000-000000000001';
const DATASETS = ['customers', 'orders', 'notes'];
const METRICS = ['total_revenue', 'order_count', 'customer_count'];

/** Invented; none of its words may reach a log or an audit row. */
const dictionary = (orders: string) =>
  `## Table public.orders\n\n${orders}\n\n## Table public.customers\n\nOne row of public.customers for each zqbuyer.\n`;
const ORDERS = 'The public.orders amounts are in zqcolones.';
const TITLE = 'zqdictionary.md';

describe('What a changed context touches (Integration, SCE.7)', () => {
  let context: TestContext;
  let store: any;

  const server = () => context.app.getHttpServer();
  const url = `/api/semantic-models/${MODEL_ID}/context`;
  const model = () => store.semanticModel.rows.find((m: any) => m.id === MODEL_ID);

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    store = createFakePrisma();
    const raw = shopModel();
    validateAndFixModel(raw);
    const doc = checkOssieDocument(raw).document;
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', connectionId: CONNECTION_ID, databaseName: 'db', model: doc, modelVersion: 1 },
    });
    for (const t of ['semanticModel', 'semanticModelContextPart', 'semanticModelContextSection', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op] && store[t][op]) {
          const impl = store[t][op];
          (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => impl(args));
        }
      }
    }
    (context.prismaMock.dataConnection.findMany as jest.Mock).mockResolvedValue([]);
    (context.prismaMock.user.findMany as jest.Mock).mockResolvedValue([]);
  });

  const contributor = async () => (await createMockContributorUser(context)).accessToken;
  const putContext = async (token: string, parts: object[]) =>
    (await request(server()).put(url).set(authHeader(token)).set('If-Match', String(model().modelVersion)).send({ parts }).expect(200)).body.data;
  const impact = (token: string, body: object) => request(server()).post(`${url}/impact`).set(authHeader(token)).send(body);
  const impactOf = async (token: string, parts: object[]) => (await impact(token, { parts }).expect(200)).body.data;
  /** A context of one note and one file about two tables, saved. */
  const saved = async (token: string) =>
    (await putContext(token, [
      { kind: 'text', title: '', text: 'A zqyear starts in July.' },
      { kind: 'file', title: TITLE, text: dictionary(ORDERS) },
    ])).parts as { id: string }[];
  const stageFile = (userId: string, title: string, text: string, readStatus: string | null = 'read') =>
    store.semanticModelContextPart.create({
      data: { id: randomUUID(), semanticModelId: MODEL_ID, position: 100 + store.contextParts.length, kind: 'file', title, text, addedById: userId, stagedAt: new Date(), readStatus, readCode: null, fileName: title },
    });

  describe('rights', () => {
    it('401 without a token', async () => {
      await request(server()).post(`${url}/impact`).send({ parts: [] }).expect(401);
    });

    it('403 without semantic_models:write, also with :read', async () => {
      const viewer = await createMockViewerUser(context);
      await impact(viewer.accessToken, { parts: [] }).expect(403);

      const reader = await createMockContributorUser(context);
      const stored: any = await context.prismaMock.user.findUnique({ where: { id: reader.id } } as any);
      for (const ur of stored.userRoles) {
        ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'semantic_models:write');
      }
      await impact(reader.accessToken, { parts: [] }).expect(403);
    });
  });

  it('400 for a body without a list of parts, with another key or a part without its text', async () => {
    const token = await contributor();
    for (const body of [{}, { context: 'x' }, { parts: 'x' }, { parts: [], context: 'x' }, { parts: [{ kind: 'text' }] }]) {
      await impact(token, body).expect(400);
    }
  });

  it('404 for an unknown model and for a part that names no stored part or upload', async () => {
    const token = await contributor();
    await request(server()).post('/api/semantic-models/00000000-0000-4000-8000-000000000000/context/impact').set(authHeader(token)).send({ parts: [] }).expect(404);
    const res = await impact(token, { parts: [{ id: randomUUID() }] }).expect(404);
    expect(res.body.code).toBe('CONTEXT_FILE_NOT_FOUND');
  });

  it('409 CONTEXT_FILE_READING while a file of the list is read', async () => {
    const user = await createMockContributorUser(context);
    const file = await stageFile(user.id, 'late.md', '', null);
    const res = await impact(user.accessToken, { parts: [{ id: file.id }] }).expect(409);
    expect(res.body.code).toBe('CONTEXT_FILE_READING');
  });

  it('409 SEMANTIC_MODEL_DELETING', async () => {
    const token = await contributor();
    await store.semanticModel.update({ where: { id: MODEL_ID }, data: { status: 'deleting' } });
    const res = await impact(token, { parts: [] }).expect(409);
    expect(res.body.code).toBe('SEMANTIC_MODEL_DELETING');
  });

  it(`429 after ${CONTEXT_IMPACT_RATE_LIMIT} requests of a person in a minute, not for another person`, async () => {
    const token = await contributor();
    for (let i = 0; i < CONTEXT_IMPACT_RATE_LIMIT; i++) await impact(token, { parts: [] }).expect(200);
    const res = await impact(token, { parts: [] }).expect(429);
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
    await impact(await contributor(), { parts: [] }).expect(200);
  });

  describe('what is touched', () => {
    it('only the datasets of the changed section of a file, and the metrics that use them', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      const answer = await impactOf(token, [{ id: note.id }, { id: file.id, kind: 'file', title: TITLE, text: dictionary('The public.orders amounts are in cents.') }]);
      const touched = { everything: false, datasets: ['orders'], metrics: ['total_revenue', 'order_count'] };
      expect(answer).toEqual({ ...touched, unchanged: false, changes: [{ kind: 'file_replaced', partId: file.id, title: TITLE, ...touched }] });
    });

    it('everything for a changed note', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      const answer = await impactOf(token, [{ id: note.id, kind: 'text', title: '', text: 'A year starts in October.' }, { id: file.id }]);
      expect(answer).toMatchObject({ everything: true, datasets: DATASETS, metrics: METRICS, unchanged: false });
      expect(answer.changes).toEqual([{ kind: 'note_changed', partId: note.id, title: '', everything: true, datasets: DATASETS, metrics: METRICS }]);
    });

    it('nothing for the same parts, and says that a save would write nothing', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      expect(await impactOf(token, [{ id: note.id }, { id: file.id }])).toEqual({ changes: [], everything: false, datasets: [], metrics: [], unchanged: true });
    });

    it('nothing for the same parts sent as texts without their ids', async () => {
      const token = await contributor();
      await saved(token);
      const answer = await impactOf(token, [
        { kind: 'text', title: '', text: 'A zqyear starts in July.' },
        { kind: 'file', title: TITLE, text: dictionary(ORDERS) },
      ]);
      expect(answer).toEqual({ changes: [], everything: false, datasets: [], metrics: [], unchanged: true });
    });

    it('nothing for spacing only, though the text is stored anew', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      const answer = await impactOf(token, [{ id: note.id }, { id: file.id, kind: 'file', title: TITLE, text: `\n${dictionary(ORDERS).replace(/ /g, '  ')}\n\n` }]);
      expect(answer).toMatchObject({ everything: false, datasets: [], metrics: [], unchanged: false });
      expect(answer.changes).toMatchObject([{ kind: 'file_replaced', datasets: [], metrics: [] }]);
    });

    it('nothing for another order of the parts', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      expect(await impactOf(token, [{ id: file.id }, { id: note.id }])).toEqual({ changes: [], everything: false, datasets: [], metrics: [], unchanged: false });
    });

    it('a file of the same name, without case, replaces the stored one', async () => {
      const user = await createMockContributorUser(context);
      const [note] = await saved(user.accessToken);
      const upload = await stageFile(user.id, TITLE.toUpperCase(), dictionary('The public.orders amounts are in cents.'));
      const answer = await impactOf(user.accessToken, [{ id: note.id }, { id: upload.id }]);
      expect(answer.changes).toMatchObject([{ kind: 'file_replaced', title: TITLE.toUpperCase(), datasets: ['orders'] }]);
      expect(answer.changes).toHaveLength(1);
    });

    it('a removed file touches the datasets it was about', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      const answer = await impactOf(token, [{ id: note.id }]);
      expect(answer).toMatchObject({ everything: false, datasets: ['customers', 'orders'], metrics: METRICS, unchanged: false });
      expect(answer.changes).toMatchObject([{ kind: 'file_removed', partId: file.id, title: TITLE }]);
    });

    it('a renamed dataset is found by its table and named as it is now', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      const next = JSON.parse(JSON.stringify(model().model));
      const orders = next.semantic_model[0].datasets.find((d: any) => d.name === 'orders');
      orders.name = 'pedidos';
      await store.semanticModel.update({ where: { id: MODEL_ID }, data: { model: next } });
      const answer = await impactOf(token, [{ id: note.id }, { id: file.id, kind: 'file', title: TITLE, text: dictionary('The public.orders amounts are in cents.') }]);
      expect(answer.datasets).toEqual(['pedidos']);
    });

    it('works on a model whose context was never split into sections', async () => {
      const token = await contributor();
      const [note, file] = await saved(token);
      store.contextSections.length = 0;
      const answer = await impactOf(token, [{ id: note.id }, { id: file.id, kind: 'file', title: TITLE, text: dictionary('The public.orders amounts are in cents.') }]);
      expect(answer.datasets).toEqual(['orders']);
      expect(store.contextSections).toHaveLength(0);
    });
  });

  it('writes nothing, and logs and audits no title or text', async () => {
    const token = await contributor();
    const [, file] = await saved(token);
    const everything = () => JSON.stringify([store.semanticModel.rows, store.contextParts, store.contextSections, store.runs, store.elements]);
    const before = everything();
    (context.prismaMock.auditEvent.create as jest.Mock).mockClear();
    const logs = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m));
    try {
      await impactOf(token, [{ id: file.id, kind: 'file', title: 'zqsecret.md', text: dictionary('The zqsecret amounts.') }]);
      expect(everything()).toBe(before);
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
      expect(JSON.stringify(logs.map((s) => s.mock.calls))).not.toMatch(/zq/);
    } finally {
      logs.forEach((s) => s.mockRestore());
    }
  });

  it('400 for a run of scope context_change without datasets, or with more than 2,000', async () => {
    const token = await contributor();
    const run = (body: object) => request(server()).post(`/api/semantic-models/${MODEL_ID}/runs`).set(authHeader(token)).send(body);
    await run({ scope: 'context_change' }).expect(400);
    await run({ scope: 'context_change', datasets: [] }).expect(400);
    await run({ scope: 'context_change', datasets: Array.from({ length: 2001 }, (_, i) => `d${i}`) }).expect(400);
    expect(store.runs).toHaveLength(0);
  });
});
