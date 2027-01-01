/**
 * SMA.4 (#622): HTTP contract of `POST elements/draft` for the three kinds,
 * new and stored: RBAC, error codes, batching, temperature, the 20-per-minute
 * limit, no write to the document, its version or an element row, one trace
 * per call linked to the model, and audit and logs without any text. Also the
 * suggestions for a relationship and a metric. Prisma is mocked; the model,
 * element and audit tables are served by an in-memory store. The chat model is
 * a fake: no network, no key.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { field, shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { knectaValue, setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { LlmService } from '../src/llm/llm.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { DraftsService } from '../src/semantic-models/drafts/drafts.service';
import { SuggestionsService } from '../src/semantic-models/suggestions/suggestions.service';
import { fakeSuggestLlm, grounded } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740dd';
const OTHER_ID = '00000000-0000-4000-8000-000000000000';
const SAVED = 'SAVEDCTX fiscal year starts in July.';
const SENTENCE = 'SENTENCE share of revenue per order';
/** Every text a request or an answer carries; none may reach audit or logs. */
const FORBIDDEN = /SAVEDCTX|SENTENCE|OVERRIDECTX|DRAFTTEXT|SECRET|SUM\(|COUNT\(|average_order/;

describe('Semantic model drafts (Integration, SMA.4)', () => {
  let context: TestContext;
  let store: any;
  let traces: any[];
  let fake: ReturnType<typeof fakeSuggestLlm>;
  let answer: (prompt: string) => unknown;
  let getChatModel: jest.SpyInstance;
  let agentConfig: Record<string, unknown> | undefined;
  let columnsPerCall: number;
  let logSpies: jest.SpyInstance[];

  const server = () => context.app.getHttpServer();
  const base = `/api/semantic-models/${MODEL_ID}/elements`;
  const url = `${base}/draft`;
  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const model = () => store.semanticModel.rows.find((m: any) => m.id === MODEL_ID);
  const audits = (action = 'semantic_model.draft_requested') =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls.map((c: any[]) => c[0].data).filter((d: any) => d.action === action);
  const post = async (body: Record<string, unknown>) => {
    const user = await createMockContributorUser(context);
    return request(server()).post(url).set(authHeader(user.accessToken)).send(body);
  };
  const snapshot = () => JSON.stringify([model(), store.elements]);
  const expectNoText = () => {
    expect(JSON.stringify(audits())).not.toMatch(FORBIDDEN);
    for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(FORBIDDEN);
  };
  const expectNothingWritten = (before: string) => {
    expect(snapshot()).toBe(before);
    expect(model().modelVersion).toBe(4);
    for (const op of ['create', 'update', 'updateMany', 'deleteMany'] as const) {
      if (context.prismaMock.semanticModelElement[op]) expect(context.prismaMock.semanticModelElement[op]).not.toHaveBeenCalled();
    }
    expect(context.prismaMock.semanticModel.update).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
  };

  const describeAnswer = (prompt: string) => {
    // Only the evidence section names the columns: the prompt's examples are lines of the same shape
    const evidence = prompt.split('## Column evidence')[1].split('\n## ')[0];
    const columns = [...evidence.matchAll(/^\{"name":"([^"]+)"/gm)].map((m) => m[1]);
    return {
      dataset: { name: 'hacked', label: 'DRAFTTEXT label', description: 'DRAFTTEXT dataset', synonyms: [], instructions: null },
      fields: columns.map((name) => ({ name, label: `DRAFTTEXT ${name}`, description: `DRAFTTEXT ${name}`, is_time: true, synonyms: [] })),
    };
  };
  const relationshipAnswer = () => ({
    relationships: [
      { from: 'notes', from_columns: ['note_id'], to: 'orders', to_columns: ['order_id'], cardinality: 'many_to_one', description: 'DRAFTTEXT join', reason: 'DRAFTTEXT why' },
      { from: 'notes', from_columns: ['ghost'], to: 'orders', to_columns: ['order_id'], cardinality: 'many_to_one', description: null, reason: 'x' },
      { from: 'notes', from_columns: ['note_id'], to: 'returns', to_columns: ['order_id'], cardinality: 'many_to_one', description: null, reason: 'x' },
    ],
  });
  const metricAnswer = () => ({
    metrics: [
      {
        name: 'average_order',
        expression: 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.order_id), 0)',
        description: 'DRAFTTEXT metric',
        question: 'DRAFTTEXT question?',
        datasets: ['orders'],
        synonyms: ['DRAFTTEXT syn'],
        label: 'DRAFTTEXT label',
      },
    ],
  });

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
    jest.restoreAllMocks();
    await context.app.get(DraftsService).limiter.reset();
    await context.app.get(SuggestionsService).limiter.reset();
    store = createFakePrisma();
    traces = [];
    agentConfig = undefined;
    columnsPerCall = 40;
    const raw = shopModel();
    validateAndFixModel(raw);
    const doc = checkOssieDocument(raw).document;
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000001', databaseName: 'db', model: doc, modelVersion: 4, generationContext: SAVED },
    });
    for (const t of ['semanticModel', 'semanticModelSource', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op] && store[t][op]) {
          const impl = store[t][op];
          (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => impl(args));
        }
      }
    }
    (context.prismaMock.dataConnection.findUnique as jest.Mock).mockResolvedValue({ dbType: 'postgresql' });
    (context.prismaMock.llmTrace.create as jest.Mock).mockImplementation(async ({ data }: any) => {
      const r = { id: `7a1b2c3d-0000-4000-8000-${String(traces.length + 1).padStart(12, '0')}`, ...data };
      traces.push(r);
      return { id: r.id };
    });

    answer = (prompt) =>
      // The context comes first in a prompt (SMC.7)
      prompt.includes('You describe one database table')
        ? describeAnswer(prompt)
        : prompt.includes('You propose relationships')
          ? relationshipAnswer()
          : metricAnswer();
    fake = fakeSuggestLlm((prompt) => answer(prompt));

    const llm = context.app.get(LlmService) as any;
    jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockImplementation(async () => ({ provider: 'openai', agentConfig }) as any);
    jest.spyOn(llm, 'resolveProviderType').mockResolvedValue('anthropic');
    jest.spyOn(llm, 'resolveModelName').mockResolvedValue('gpt-test');
    getChatModel = jest.spyOn(context.app.get(LlmService), 'getChatModel').mockImplementation(async () => fake.llm);
    const settings = context.app.get(SystemSettingsService);
    jest.spyOn(settings, 'getSettings').mockImplementation(async () => ({ semanticModel: { describe: { columnsPerCall } } }) as any);

    // Element rows are created lazily from the document
    const user = await createMockContributorUser(context);
    await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200);
    for (const t of ['create', 'update', 'updateMany', 'deleteMany'] as const) (context.prismaMock.semanticModelElement[t] as jest.Mock)?.mockClear?.();
    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m));
  });

  const storedDataset = () => model().model.semantic_model[0].datasets.find((d: any) => d.name === 'orders');
  const newDataset = {
    name: 'returns',
    source: 'db.public.returns',
    primary_key: ['return_id'],
    fields: [field('return_id'), field('order_id'), field('reason')],
  };
  /** As `from-table` gives it for a connection that is not a source of the model yet. */
  const lakeDataset = () => {
    const d = { ...newDataset, source: 'lakedb.public.returns' };
    setKnectaValues(d, { source_key: 'lake' });
    return d;
  };
  const BODIES: Array<[string, () => Record<string, unknown>]> = [
    ['dataset', () => ({ kind: 'dataset', elementId: row('dataset', 'orders').id })],
    ['relationship', () => ({ kind: 'relationship', dataset: 'notes' })],
    ['metric', () => ({ kind: 'metric', request: SENTENCE })],
  ];

  describe('RBAC and request errors', () => {
    it.each(BODIES)('401 without a token and 403 without semantic_models:write (%s)', async (_kind, body) => {
      await request(server()).post(url).send(body()).expect(401);
      const viewer = await createMockViewerUser(context);
      await request(server()).post(url).set(authHeader(viewer.accessToken)).send(body()).expect(403);
      expect(fake.prompts).toHaveLength(0);
      expect(audits()).toHaveLength(0);
    });

    it('400 for bad bodies', async () => {
      for (const body of [
        { kind: 'field' },
        { kind: 'dataset' },
        { kind: 'dataset', fragment: { fields: [] } },
        { kind: 'metric' },
        { kind: 'relationship' },
        { kind: 'metric', request: 'x'.repeat(1001) },
        { kind: 'metric', request: 'r', extra: 1 },
        { kind: 'metric', request: 'r', mode: 'wild' },
        { kind: 'metric', request: 'r', context: 'a\u0000b' },
      ]) {
        const res = await post(body);
        expect([body, res.status]).toEqual([body, 400]);
      }
      expect(fake.prompts).toHaveLength(0);
    });

    it('accepts null for members that do not apply', async () => {
      const res = await post({ kind: 'metric', request: SENTENCE, fragment: null, elementId: null, from: null, to: null, dataset: null, datasetFragment: null, exclude: null, context: null });
      expect(res.status).toBe(200);
    });

    it('400 ELEMENT_KIND_MISMATCH', async () => {
      const res = await post({ kind: 'metric', elementId: row('dataset', 'orders').id });
      expect([res.status, res.body.code]).toEqual([400, 'ELEMENT_KIND_MISMATCH']);
    });

    it('404 for an unknown model, element or dataset', async () => {
      const user = await createMockContributorUser(context);
      await request(server())
        .post(`/api/semantic-models/${OTHER_ID}/elements/draft`)
        .set(authHeader(user.accessToken))
        .send({ kind: 'metric', request: 'r' })
        .expect(404);
      expect((await post({ kind: 'metric', elementId: OTHER_ID })).status).toBe(404);
      for (const body of [
        { kind: 'relationship', dataset: 'returns' },
        { kind: 'relationship', from: 'orders', to: 'returns' },
        { kind: 'metric', request: 'r', dataset: 'returns' },
      ]) {
        const res = await post(body);
        expect([res.status, res.body.code]).toEqual([404, 'DATASET_NOT_FOUND']);
      }
      expect(fake.prompts).toHaveLength(0);
    });

    it('409 MODEL_EMPTY', async () => {
      model().model = {};
      const res = await post({ kind: 'metric', request: 'r' });
      expect([res.status, res.body.code]).toEqual([409, 'MODEL_EMPTY']);
    });

    it('409 ELEMENT_NOT_IN_MODEL for a removed element, unless the form is sent', async () => {
      const id = row('metric', 'order_count').id;
      model().model.semantic_model[0].metrics = model().model.semantic_model[0].metrics.filter((m: any) => m.name !== 'order_count');
      const res = await post({ kind: 'metric', elementId: id });
      expect([res.status, res.body.code]).toEqual([409, 'ELEMENT_NOT_IN_MODEL']);
      expect((await post({ kind: 'metric', elementId: id, fragment: { name: 'order_count' } })).status).toBe(200);
    });

    it.each(BODIES)('409 LLM_NOT_CONFIGURED (%s), nothing traced or written', async (_kind, body) => {
      getChatModel.mockRejectedValue(new Error('no provider'));
      const before = snapshot();
      const res = await post(body());
      expect([res.status, res.body.code]).toEqual([409, 'LLM_NOT_CONFIGURED']);
      expect(traces).toHaveLength(0);
      expectNothingWritten(before);
    });

    it('429 after 20 requests per user per minute', async () => {
      const user = await createMockContributorUser(context);
      const send = () => request(server()).post(url).set(authHeader(user.accessToken)).send({ kind: 'metric', request: 'r' });
      for (let i = 0; i < 20; i++) await send().expect(200);
      const res = await send().expect(429);
      expect(res.body.details?.retryAfterSeconds).toBeGreaterThan(0);
      expect(fake.prompts).toHaveLength(20);
    });
  });

  describe('dataset', () => {
    it('stored: fills texts, keeps the structure, writes nothing, traced and audited without text', async () => {
      const before = snapshot();
      const stored = storedDataset();
      const res = await post({ kind: 'dataset', elementId: row('dataset', 'orders').id, request: SENTENCE });
      expect(res.status).toBe(200);
      const { drafts, dropped, contextUsed, traceId } = res.body.data;
      expect({ dropped, contextUsed, traceId }).toEqual({ dropped: [], contextUsed: 'model', traceId: traces[0].id });
      const fragment = drafts[0].fragment;
      for (const key of ['name', 'source', 'primary_key']) expect(fragment[key]).toEqual(stored[key]);
      expect(fragment.fields.map((f: any) => [f.name, f.expression, f.dimension])).toEqual(stored.fields.map((f: any) => [f.name, f.expression, f.dimension]));
      expect(fragment.description).toBe('DRAFTTEXT dataset');
      expect(traces[0]).toMatchObject({ semanticModelId: MODEL_ID, phase: 'describe', purpose: 'draft_dataset', callIndex: 0 });
      expect(traces[0].promptMessages[0].content).toContain(SAVED);
      expect(traces[0].promptMessages[0].content).toContain(SENTENCE);
      expectNothingWritten(before);
      expect(audits()).toHaveLength(1);
      expect(audits()[0]).toMatchObject({
        targetType: 'semantic_model',
        targetId: MODEL_ID,
        meta: { semanticModelId: MODEL_ID, kind: 'dataset', elementId: row('dataset', 'orders').id, mode: 'grounded', contextUsed: 'model', outcome: 'ok', calls: 1, draftCount: 1, droppedCount: 0 },
      });
      expectNoText();
    });

    it('new: works on an unsaved fragment, never sends a denied sample value', async () => {
      const fragment = {
        ...newDataset,
        fields: [...newDataset.fields, field('password', { ai_context: { synonyms: [], data_type: 'text', sample_data: ['SECRET-VALUE'] } })],
      };
      const before = snapshot();
      const res = await post({ kind: 'dataset', fragment, context: 'OVERRIDECTX' });
      expect(res.status).toBe(200);
      expect(res.body.data.contextUsed).toBe('override');
      expect(res.body.data.drafts[0].fragment.name).toBe('returns');
      expect(fake.prompts[0]).toContain('OVERRIDECTX');
      expect(fake.prompts[0]).not.toContain(SAVED);
      expect(fake.prompts[0]).not.toContain('SECRET-VALUE');
      expectNothingWritten(before);
      expectNoText();
    });

    const wide = () => ({ ...newDataset, fields: Array.from({ length: 12 }, (_, i) => field(`col_${i}`)) });

    it('a wide dataset takes several calls; a failed batch lists its fields and the others go on', async () => {
      columnsPerCall = 5;
      answer = (prompt) => {
        if (/^\{"name":"col_5"/m.test(prompt)) throw new Error('SECRET provider error');
        return describeAnswer(prompt);
      };
      const res = await post({ kind: 'dataset', fragment: wide() });
      expect(res.status).toBe(200);
      expect(fake.prompts).toHaveLength(3);
      expect(fake.stats.maxInFlight).toBeLessThanOrEqual(2);
      expect(traces.map((t) => t.callIndex).sort()).toEqual([0, 1, 2]);
      expect(res.body.data.dropped).toEqual([5, 6, 7, 8, 9].map((i) => ({ what: `returns.col_${i}`, reason: 'The model call for it failed' })));
      const described = res.body.data.drafts[0].fragment.fields.filter((f: any) => String(f.description).startsWith('DRAFTTEXT'));
      expect(described).toHaveLength(7);
      expect(res.body.data.traceId).toBe(traces.find((t) => t.callIndex === 0).id);
      expect(audits()[0].meta).toMatchObject({ outcome: 'ok', calls: 3, droppedCount: 5 });
      expectNoText();
    });

    it.each([
      ['DRAFT_FAILED', 'llm_error', () => { throw new Error('SECRET provider error'); }],
      ['DRAFT_INVALID_RESPONSE', 'invalid_response', () => ({ nope: 'SECRET' })],
    ])('502 %s when every batch fails', async (code, outcome, fail) => {
      columnsPerCall = 5;
      answer = fail as any;
      const before = snapshot();
      const res = await post({ kind: 'dataset', fragment: wide() });
      expect([res.status, res.body.code]).toEqual([502, code]);
      expect(res.body.details.traceId).toBe(traces.find((t) => t.callIndex === 0).id);
      expect(traces).toHaveLength(3);
      expect(audits()[0].meta).toMatchObject({ outcome, calls: 3, draftCount: 0 });
      expect(JSON.stringify(res.body)).not.toContain('SECRET');
      expectNothingWritten(before);
      expectNoText();
    });
  });

  describe('relationship', () => {
    it('new candidates of one dataset: the bad ones are dropped, nothing written', async () => {
      const before = snapshot();
      const res = await post({ kind: 'relationship', dataset: 'notes' });
      expect(res.status).toBe(200);
      expect(res.body.data.drafts.map((d: any) => d.fragment.name)).toEqual(['notes_to_orders']);
      expect(res.body.data.dropped).toEqual([
        { what: 'notes.ghost', reason: 'The dataset has no such field' },
        { what: 'returns', reason: 'The model has no such dataset' },
      ]);
      expect(traces[0]).toMatchObject({ semanticModelId: MODEL_ID, phase: 'relationships', purpose: 'draft_relationship' });
      expect(audits()[0].meta).toMatchObject({ kind: 'relationship', outcome: 'ok', draftCount: 1, droppedCount: 2 });
      expectNothingWritten(before);
      expectNoText();
    });

    it('an unsaved dataset: candidates with it, without the excluded one', async () => {
      answer = () => ({
        relationships: ['order_id', 'return_id'].map((c) => ({
          from: 'returns', from_columns: [c], to: 'orders', to_columns: ['order_id'], cardinality: 'many_to_one', description: null, reason: 'r',
        })),
      });
      const before = snapshot();
      const res = await post({
        kind: 'relationship',
        datasetFragment: newDataset,
        exclude: [{ name: 'x', from: 'returns', from_columns: ['return_id'], to: 'orders', to_columns: ['order_id'] }],
      });
      expect(res.status).toBe(200);
      expect(res.body.data.drafts.map((d: any) => d.fragment.from_columns)).toEqual([['order_id']]);
      expect(res.body.data.dropped).toEqual([{ what: 'returns to orders', reason: 'It is already in the editor' }]);
      expect(fake.prompts[0]).toContain('### returns');
      expectNothingWritten(before);
      expectNoText();
    });

    it('an unsaved dataset of a connection the model does not have is never shown as one of its own (#647)', async () => {
      answer = () => ({
        relationships: [{ from: 'returns', from_columns: ['order_id'], to: 'orders', to_columns: ['order_id'], cardinality: 'many_to_one', description: null, reason: 'r' }],
      });
      const before = snapshot();
      const res = await post({ kind: 'relationship', datasetFragment: lakeDataset() });
      expect(res.status).toBe(200);
      const sections = fake.prompts[0].split('### ');
      expect(sections.find((p) => p.startsWith('returns'))).toContain('Connection: lake\n');
      expect(sections.find((p) => p.startsWith('orders'))).toContain('Connection: shop (PostgreSQL)\n');
      expect(knectaValue(res.body.data.drafts[0].fragment, 'cross_source')).toBe(true);

      answer = describeAnswer;
      const own = await post({ kind: 'dataset', fragment: lakeDataset() });
      expect(own.status).toBe(200);
      expect(fake.prompts[1]).toContain('Database: lakedb\nConnection: lake\n');
      expectNothingWritten(before);

      // Without a key it is the source of the model, and the prompts name no connection
      await post({ kind: 'dataset', fragment: newDataset });
      answer = relationshipAnswer;
      await post({ kind: 'relationship', datasetFragment: newDataset });
      expect(fake.prompts[2]).toContain('Database: db\n');
      expect(fake.prompts[2]).not.toContain('Connection:');
      expect(fake.prompts[3]).not.toContain('Connection:');
    });

    it('stored: redrafts the relationship itself and keeps its name', async () => {
      answer = () => ({
        relationships: [
          { from: 'orders', from_columns: ['customer_id'], to: 'customers', to_columns: ['customer_id'], cardinality: 'many_to_one', description: 'DRAFTTEXT d', reason: 'r' },
        ],
      });
      const before = snapshot();
      const res = await post({ kind: 'relationship', elementId: row('relationship', 'orders_to_customers').id });
      expect(res.status).toBe(200);
      expect(res.body.data.dropped).toEqual([]);
      expect(res.body.data.drafts[0].fragment).toMatchObject({ name: 'orders_to_customers', ai_context: { instructions: 'DRAFTTEXT d' } });
      expect(fake.prompts[0]).toContain('Propose the one relationship that joins "orders" and "customers".');
      expectNothingWritten(before);
    });

    it('from and to drop a copy of an existing relationship', async () => {
      answer = () => ({
        relationships: [
          { from: 'customers', from_columns: ['customer_id'], to: 'orders', to_columns: ['customer_id'], cardinality: 'one_to_one', description: null, reason: 'r' },
        ],
      });
      const res = await post({ kind: 'relationship', from: 'Orders', to: 'customers' });
      expect(res.body.data.drafts).toEqual([]);
      expect(res.body.data.dropped).toEqual([{ what: 'customers to orders', reason: 'The model already has this relationship' }]);
    });
  });

  describe('metric', () => {
    it('new: one checked draft, nothing written, no warehouse statement', async () => {
      const before = snapshot();
      const res = await post({ kind: 'metric', request: SENTENCE, dataset: 'orders' });
      expect(res.status).toBe(200);
      expect(res.body.data.drafts[0].fragment.name).toBe('average_order');
      expect(fake.prompts[0]).toContain(SENTENCE);
      expect(traces[0]).toMatchObject({ semanticModelId: MODEL_ID, phase: 'metrics', purpose: 'draft_metric' });
      expect(audits()[0].meta).toMatchObject({ kind: 'metric', outcome: 'ok', draftCount: 1 });
      expectNothingWritten(before);
      expectNoText();
    });

    it('stored: keeps its own name; another metric name gets a suffix', async () => {
      const stored = await post({ kind: 'metric', elementId: row('metric', 'order_count').id });
      expect(stored.body.data.drafts[0].fragment.name).toBe('order_count');
      const taken = await post({ kind: 'metric', request: 'r', fragment: { name: 'total_revenue' } });
      expect(taken.body.data.drafts[0].fragment.name).toBe('total_revenue_2');
    });

    it('a missing column is in dropped, never in drafts', async () => {
      answer = () => ({ metrics: [{ ...metricAnswer().metrics[0], expression: 'SUM(orders.ghost)' }] });
      const res = await post({ kind: 'metric', request: 'r' });
      expect(res.body.data.drafts).toEqual([]);
      expect(res.body.data.dropped).toEqual([{ what: 'orders.ghost', reason: 'No dataset has this column' }]);
    });
  });

  describe('several sources (#647)', () => {
    /** `customers` and `orders` in `shop` (PostgreSQL), `notes` in a second source of the engine given. */
    async function secondSource(dbType: string, notesKey = 'wh') {
      for (const d of model().model.semantic_model[0].datasets) setKnectaValues(d, { source_key: d.name === 'notes' ? notesKey : 'shop' });
      await store.semanticModelSource.create({
        data: { semanticModelId: MODEL_ID, position: 1, key: 'wh', connectionId: OTHER_ID, databaseName: 'whdb', connection: { name: 'wh', dbType } },
      });
    }
    const sectionOf = (prompt: string, name: string) => prompt.split('### ').find((p) => p.startsWith(name));

    it('one source: the metric prompt names its engine for the model and no connection', async () => {
      await post({ kind: 'metric', request: 'r' }).then((res) => expect(res.status).toBe(200));
      expect(fake.prompts[0]).toContain('Its data is in PostgreSQL.');
      expect(fake.prompts[0]).toContain('expression per metric that PostgreSQL runs');
      expect(fake.prompts[0]).not.toContain('Connection:');
    });

    it('two engines: the metric prompt names the engine of each dataset, not one for the model', async () => {
      await secondSource('snowflake');
      const before = snapshot();
      const res = await post({ kind: 'metric', request: 'r' });
      expect(res.status).toBe(200);
      expect(fake.prompts[0]).not.toContain('Its data is in');
      expect(fake.prompts[0]).toContain('expression per metric that the engine of its datasets (their connection) runs');
      expect(sectionOf(fake.prompts[0], 'orders')).toContain('Connection: shop (PostgreSQL)\n');
      expect(sectionOf(fake.prompts[0], 'notes')).toContain('Connection: wh (Snowflake)\n');
      expectNothingWritten(before);
    });

    it('two engines: the form of a stored metric is read in the dialect of its datasets', async () => {
      await secondSource('snowflake');
      const fragment = {
        name: 'note_count',
        expression: {
          dialects: [
            { dialect: 'ANSI_SQL', expression: 'COUNT(notes.note_id) + 1' },
            { dialect: 'SNOWFLAKE', expression: 'COUNT(notes.note_id) + 2' },
          ],
        },
      };
      const res = await post({ kind: 'metric', request: 'r', fragment });
      expect(res.status).toBe(200);
      expect(fake.prompts[0]).toContain('- expression: COUNT(notes.note_id) + 2');
    });

    it.each([
      ['a relationship', { kind: 'relationship', dataset: 'notes' }],
      ['a dataset', null],
    ])('a stored dataset of an unknown source is drafted without the name of another connection: %s', async (_what, body) => {
      await secondSource('snowflake', 'gone');
      const res = await post(body ?? { kind: 'dataset', elementId: row('dataset', 'notes').id });
      expect(res.status).toBe(200);
      const prompt = fake.prompts[0];
      expect(prompt).not.toContain('gone (');
      if (body) expect(sectionOf(prompt, 'notes')).not.toContain('Connection:');
      else expect(prompt).not.toContain('Connection:');
    });

    it('409 MODEL_SOURCE_MISSING for a model with no source row, and no model call', async () => {
      store.sources.splice(0, store.sources.length);
      for (const [, body] of BODIES) {
        const res = await post(body());
        expect([res.status, res.body.code]).toEqual([409, 'MODEL_SOURCE_MISSING']);
      }
      expect(fake.prompts).toHaveLength(0);
    });
  });

  describe('502 for one call', () => {
    it.each(BODIES.slice(1))('DRAFT_FAILED and DRAFT_INVALID_RESPONSE (%s)', async (_kind, body) => {
      answer = () => { throw new Error('SECRET provider error'); };
      const failed = await post(body());
      expect([failed.status, failed.body.code]).toEqual([502, 'DRAFT_FAILED']);
      expect(traces[0].error).toContain('SECRET');
      answer = () => ({ nope: 'SECRET' });
      const invalid = await post(body());
      expect([invalid.status, invalid.body.code]).toEqual([502, 'DRAFT_INVALID_RESPONSE']);
      expect(audits().map((a: any) => a.meta.outcome)).toEqual(['llm_error', 'invalid_response']);
      expectNoText();
    });
  });

  describe('temperature', () => {
    it.each([
      ['grounded', 0.2, 0.2],
      ['creative', 0.2, 0.6],
      ['creative', 0.8, 1],
    ])('%s on a configured %s runs at %s', async (mode, configured, expected) => {
      // A model that takes a temperature: the default Claude model takes none (#1569)
      agentConfig = { temperature: configured, model: 'claude-sonnet-4-6' };
      for (const [, body] of BODIES) {
        await post({ ...body(), mode }).then((r) => expect(r.status).toBe(200));
      }
      expect(getChatModel.mock.calls.map((c) => c[1].temperature)).toEqual([expected, expected, expected]);
      expect(traces.map((t) => t.temperature)).toEqual([expected, expected, expected]);
    });

    it('records no temperature for a model that takes none, such as the default Claude model (#1569)', async () => {
      agentConfig = { temperature: 0.2 };
      for (const [, body] of BODIES) {
        await post({ ...body(), mode: 'creative' }).then((r) => expect(r.status).toBe(200));
      }
      expect(traces.map((t) => t.temperature)).toEqual([null, null, null]);
    });
  });

  describe('suggestions for a relationship and a metric', () => {
    const suggest = async (kind: string, key: string, body: Record<string, unknown>) => {
      const user = await createMockContributorUser(context);
      return request(server()).post(`${base}/${row(kind, key).id}/suggestions`).set(authHeader(user.accessToken)).send(body);
    };
    beforeEach(() => {
      answer = () => ({ suggestions: [grounded('DRAFTTEXT one'), grounded('total_revenue'), grounded('customer_count')] });
    });

    it.each([
      ['relationship', 'orders_to_customers', 'description', 'Joined on: orders.customer_id'],
      ['metric', 'order_count', 'description', 'Formula: COUNT(DISTINCT orders.order_id)'],
      ['metric', 'order_count', 'synonyms', 'Formula: COUNT(DISTINCT orders.order_id)'],
    ])('%s %s %s: from the stored document, nothing written, audited without text', async (kind, key, target, inPrompt) => {
      const before = snapshot();
      const res = await suggest(kind, key, { target });
      expect(res.status).toBe(200);
      expect(res.body.data.suggestions.length).toBeGreaterThan(0);
      expect(fake.prompts[0]).toContain(inPrompt);
      expect(fake.prompts[0]).toContain(SAVED);
      expect(traces[0]).toMatchObject({ semanticModelId: MODEL_ID, phase: 'suggest' });
      expectNothingWritten(before);
      expect(JSON.stringify(audits('semantic_model.suggestions_requested'))).not.toMatch(FORBIDDEN);
    });

    it('flags a metric synonym that another metric uses', async () => {
      const res = await suggest('metric', 'order_count', { target: 'synonyms' });
      const conflict = res.body.data.suggestions.find((s: any) => s.text === 'total_revenue').conflict;
      expect(conflict).toMatchObject({ kind: 'metric', name: 'total_revenue' });
    });

    it('400 SUGGESTIONS_NOT_SUPPORTED for synonyms of a relationship', async () => {
      const res = await suggest('relationship', 'orders_to_customers', { target: 'synonyms' });
      expect([res.status, res.body.code]).toEqual([400, 'SUGGESTIONS_NOT_SUPPORTED']);
      expect(fake.prompts).toHaveLength(0);
    });
  });
});
