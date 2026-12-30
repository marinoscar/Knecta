/**
 * SMS.4 (#463): HTTP contract of bulk synonym suggestions
 * (`POST /api/semantic-models/:id/suggestions/synonyms`) and of the bulk
 * element action `add_synonyms`: RBAC, body validation, batching, partial
 * failure, a failed job when every batch fails, the 5-per-minute limit, no write on
 * suggest, all-or-nothing save with If-Match, and audit and logs without
 * text. Prisma is mocked with an in-memory store; the chat model is a fake.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { LlmService } from '../src/llm/llm.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { JobRunner } from '../src/common/jobs/job-runner';
import { SuggestionsService } from '../src/semantic-models/suggestions/suggestions.service';
import { SYNONYM_JOB } from '../src/semantic-models/suggestions/synonym-jobs.service';
import { bulkPromptFields, creative, fakeSuggestLlm, grounded } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740dd';
const SAVED = 'Fiscal year starts in July; revenue excludes refunds.';
const OVERRIDE = 'Regions follow the 2024 sales map.';

describe('Bulk synonym suggestions and add_synonyms (Integration, SMS.4)', () => {
  let context: TestContext;
  let store: any;
  let traces: any[];
  let fake: ReturnType<typeof fakeSuggestLlm>;
  let failFor: string | null;

  const server = () => context.app.getHttpServer();
  const base = `/api/semantic-models/${MODEL_ID}/elements`;
  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const url = (kind: string, key: string) => `${base}/${row(kind, key).id}/suggestions`;
  const model = () => store.semanticModel.rows.find((m: any) => m.id === MODEL_ID);
  const suggestionAudits = () =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === 'semantic_model.suggestions_requested');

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
    await context.app.get(SuggestionsService).limiter.reset();
    await context.app.get(SuggestionsService).bulkLimiter.reset();
    failFor = null;
    store = createFakePrisma();
    traces = [];
    const raw = shopModel();
    validateAndFixModel(raw);
    const doc = checkOssieDocument(raw).document;
    // customers.region has a synonym; orders.amount is labelled "Revenue"
    const ds = (name: string) => doc.semantic_model[0].datasets.find((d: any) => d.name === name);
    const fld = (d: string, f: string) => ds(d).fields.find((x: any) => x.name === f);
    fld('customers', 'region').ai_context = { synonyms: ['sales territory'] };
    fld('orders', 'amount').label = 'Revenue';
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000001', databaseName: 'db', model: doc, modelVersion: 4, generationContext: SAVED },
    });
    for (const t of ['semanticModel', 'semanticModelElement', 'semanticModelRun', 'semanticModelSuggestionJob', 'auditEvent'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op] && store[t][op]) {
          const impl = store[t][op];
          (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => impl(args));
        }
      }
    }
    (context.prismaMock.llmTrace.create as jest.Mock).mockImplementation(async ({ data }: any) => {
      const r = { id: `7a1b2c3d-0000-4000-8000-${String(traces.length + 1).padStart(12, '0')}`, ...data };
      traces.push(r);
      return { id: r.id };
    });

    fake = fakeSuggestLlm((prompt) => {
      const names = bulkPromptFields(prompt);
      if (failFor && names.includes(failFor)) throw new Error('provider unavailable');
      return {
        fields: names.map((name) => ({
          name,
          suggestions: [grounded(`${name} term`), grounded(name), grounded('sales territory'), creative(`${name} idea`)],
        })),
      };
    });
    jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: undefined } as any);
    jest
      .spyOn(context.app.get(LlmService), 'resolveSemanticModelPhaseConfig')
      .mockImplementation(async (_p: any, _c: any, _phase: any, opts: any = {}) => {
        const temperature = opts.temperatureBoost ? opts.temperatureBoost : 0;
        return { config: { temperature }, info: { model: 'gpt-test', reasoningEffort: null, temperature } };
      });
    jest.spyOn(context.app.get(LlmService), 'getChatModel').mockResolvedValue(fake.llm);

    // Element rows are created lazily from the document
    const user = await createMockContributorUser(context);
    await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200);
  });

  async function readOnlyContributor() {
    const user = await createMockContributorUser(context);
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'semantic_models:write');
    }
    return user;
  }

  const suggestUrl = `/api/semantic-models/${MODEL_ID}/suggestions/synonyms`;
  const bulkUrl = `${base}/bulk`;
  const fieldOf = (d: string, f: string) =>
    model().model.semantic_model[0].datasets.find((x: any) => x.name === d).fields.find((x: any) => x.name === f);
  const reviewAudits = () =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === 'semantic_model.element_reviewed');

  /** Starts a job (202), waits for it and reads it. */
  async function suggest(accessToken: string, body: Record<string, unknown>) {
    const started = await request(server()).post(suggestUrl).set(authHeader(accessToken)).send(body).expect(202);
    const { jobId } = started.body.data;
    await context.app.get(JobRunner).held(SYNONYM_JOB).get(jobId)?.run?.done;
    return (await request(server()).get(`${suggestUrl}/${jobId}`).set(authHeader(accessToken)).expect(200)).body.data;
  }

  describe('POST /suggestions/synonyms', () => {
    it('401 without a token; 403 without semantic_models:write', async () => {
      await request(server()).post(suggestUrl).send({}).expect(401);
      const viewer = await createMockViewerUser(context);
      await request(server()).post(suggestUrl).set(authHeader(viewer.accessToken)).send({}).expect(403);
      const reader = await readOnlyContributor();
      await request(server()).post(suggestUrl).set(authHeader(reader.accessToken)).send({}).expect(403);
      expect(fake.prompts).toHaveLength(0);
    });

    it('202: every field without synonyms, one batch per dataset; nothing written; one audit without text', async () => {
      const user = await createMockContributorUser(context);
      const before = JSON.stringify(model());
      const logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m));
      const { progress, result: body } = await suggest(user.accessToken, { mode: 'grounded' });
      expect(progress.status).toBe('completed');

      expect(fake.prompts.map(bulkPromptFields)).toEqual([
        ['customer_id', 'name'],
        ['order_id', 'customer_id', 'amount', 'order_date'],
        ['note_id', 'body'],
      ]);
      expect(body).toMatchObject({ batches: 3, fieldCount: 8, truncated: false, skipped: [], contextUsed: 'model' });
      expect(body.traceIds).toEqual(traces.map((t) => t.id));
      expect(body.items.map((i: any) => i.elementId)).not.toContain(row('field', 'customers.region').id);
      expect(body.items[0]).toEqual({
        elementId: row('field', 'customers.customer_id').id,
        dataset: 'customers',
        field: 'customer_id',
        suggestions: [
          { text: 'customer_id term', kind: 'grounded', reason: expect.any(String) },
          {
            text: 'sales territory',
            kind: 'grounded',
            reason: expect.any(String),
            conflict: { kind: 'field', name: 'customers.region', matchedOn: 'synonym' },
          },
        ],
      });

      expect(JSON.stringify(model())).toBe(before);
      expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
      expect(context.prismaMock.semanticModelElement.update).not.toHaveBeenCalled();
      expect(context.prismaMock.semanticModelElement.updateMany).not.toHaveBeenCalled();

      expect(suggestionAudits()).toHaveLength(1);
      expect(suggestionAudits()[0].meta).toMatchObject({ bulk: true, batches: 3, fieldCount: 8, outcome: 'ok', count: 16 });
      const forbidden = /term|idea|territory|Fiscal/;
      expect(JSON.stringify(suggestionAudits())).not.toMatch(forbidden);
      for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(forbidden);
    });

    it('batches at columnsPerCall within a dataset', async () => {
      const settings = context.app.get(SystemSettingsService);
      const real = await settings.getSettings();
      jest.spyOn(settings, 'getSettings').mockResolvedValue({ ...(real as any), semanticModel: { describe: { columnsPerCall: 5 } } } as any);
      // A wider orders dataset: 4 fields + 4 more without synonyms
      const ds = model().model.semantic_model[0].datasets.find((d: any) => d.name === 'orders');
      for (const n of ['a1', 'a2', 'a3', 'a4']) ds.fields.push({ ...JSON.parse(JSON.stringify(ds.fields[2])), name: n, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: n }] } });
      const user = await createMockContributorUser(context);
      await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200);
      store.semanticModelElement.rows.push(
        ...['a1', 'a2', 'a3', 'a4'].map((n) => ({ ...JSON.parse(JSON.stringify(row('field', 'orders.amount'))), id: `5a1b2c3d-0000-4000-8000-00000000000${n[1]}`, key: `orders.${n}` })),
      );
      const { result } = await suggest(user.accessToken, { datasets: ['orders'] });
      expect(fake.prompts.map((p) => bulkPromptFields(p).length)).toEqual([5, 3]);
      expect(result.fieldCount).toBe(8);
    });

    it('a failed batch is skipped with llm_error; the job fails when every batch fails', async () => {
      const user = await createMockContributorUser(context);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      failFor = 'note_id';
      const { result } = await suggest(user.accessToken, {});
      expect(result.skipped).toEqual([
        { elementId: row('field', 'notes.note_id').id, dataset: 'notes', field: 'note_id', reason: 'llm_error' },
        { elementId: row('field', 'notes.body').id, dataset: 'notes', field: 'body', reason: 'llm_error' },
      ]);
      expect(result.items).toHaveLength(6);

      const all = await suggest(user.accessToken, { elementIds: [row('field', 'notes.note_id').id] });
      expect(all.progress).toMatchObject({ status: 'failed', errorCode: 'suggestions_failed' });
      expect(suggestionAudits().map((a: any) => a.meta.outcome)).toEqual(['partial', 'failed']);
    });

    it('400 for a bad body; 404 for an unknown model', async () => {
      const user = await createMockContributorUser(context);
      const post = (body: Record<string, unknown>) => request(server()).post(suggestUrl).set(authHeader(user.accessToken)).send(body);
      await post({ mode: 'wild' }).expect(400);
      await post({ elementIds: ['nope'] }).expect(400);
      await post({ elementIds: [] }).expect(400);
      await post({ elementIds: Array.from({ length: 201 }, () => row('field', 'notes.body').id) }).expect(400);
      await post({ countPerField: 9 }).expect(400);
      // SMC.7: no length limit; only a text that cannot be stored is refused
      await post({ context: 'a\u0000b' }).expect(400);
      await post({ extra: true }).expect(400);
      await request(server())
        .post('/api/semantic-models/00000000-0000-4000-8000-000000000000/suggestions/synonyms')
        .set(authHeader(user.accessToken))
        .send({})
        .expect(404);
      expect(fake.prompts).toHaveLength(0);
    });

    it('429 after 5 bulk requests per user per minute; the single-element limit is separate', async () => {
      const user = await createMockContributorUser(context);
      const body = { elementIds: [row('field', 'notes.body').id] };
      for (let i = 0; i < 5; i++) await suggest(user.accessToken, body);
      const res = await request(server()).post(suggestUrl).set(authHeader(user.accessToken)).send(body).expect(429);
      expect(res.body.details?.retryAfterSeconds).toBeGreaterThan(0);
      expect(fake.prompts).toHaveLength(5);
      // single-element route still answers (its own limiter)
      await request(server())
        .post(`${base}/${row('field', 'notes.body').id}/suggestions`)
        .set(authHeader(user.accessToken))
        .send({ target: 'synonyms' })
        .expect((r) => expect(r.status).not.toBe(429));
    });
  });

  describe('POST /elements/bulk add_synonyms', () => {
    const items = () => [
      { elementId: row('field', 'customers.region').id, synonyms: ['sales region', 'Sales Territory', 'area'] },
      { elementId: row('field', 'orders.amount').id, synonyms: ['revenue'] },
    ];

    it('saves chosen synonyms in one write, marks edited, keeps review status, bumps the version once', async () => {
      const user = await createMockContributorUser(context);
      row('field', 'orders.amount').reviewStatus = 'accepted';
      const res = await request(server()).post(bulkUrl).set(authHeader(user.accessToken)).set('If-Match', '"4"').send({ action: 'add_synonyms', items: items() }).expect(200);
      expect(res.body.data).toMatchObject({
        action: 'add_synonyms',
        changed: 2,
        modelVersion: 5,
        keys: ['customers.region', 'orders.amount'],
        synonyms: { requested: 4, added: 3, duplicates: 1, overCap: 0 },
      });
      expect(model().modelVersion).toBe(5);
      expect(fieldOf('customers', 'region').ai_context.synonyms).toEqual(['sales territory', 'sales region', 'area']);
      expect(fieldOf('orders', 'amount').ai_context.synonyms).toEqual(['revenue']);
      expect(row('field', 'orders.amount')).toMatchObject({ editedByUser: true, reviewStatus: 'accepted' });
      expect(row('field', 'customers.region')).toMatchObject({ editedByUser: true, reviewStatus: 'needs_review' });
      expect(reviewAudits()).toHaveLength(1);
      expect(reviewAudits()[0].meta).toMatchObject({ action: 'add_synonyms', count: 2, added: 3 });
      expect(JSON.stringify(reviewAudits())).not.toMatch(/sales region|area|revenue/);
    });

    it('428 without If-Match, 409 stale, nothing written', async () => {
      const user = await createMockContributorUser(context);
      const before = JSON.stringify(model());
      const r1 = await request(server()).post(bulkUrl).set(authHeader(user.accessToken)).send({ action: 'add_synonyms', items: items() }).expect(428);
      expect(r1.body.code).toBe('PRECONDITION_REQUIRED');
      const r2 = await request(server()).post(bulkUrl).set(authHeader(user.accessToken)).set('If-Match', '"3"').send({ action: 'add_synonyms', items: items() }).expect(409);
      expect(r2.body.code).toBe('MODEL_VERSION_STALE');
      expect(JSON.stringify(model())).toBe(before);
    });

    it('all or nothing: 404, 400 and 409 leave the model as it was', async () => {
      const user = await createMockContributorUser(context);
      const before = JSON.stringify(model());
      const send = (extra: object) =>
        request(server()).post(bulkUrl).set(authHeader(user.accessToken)).set('If-Match', '4').send({ action: 'add_synonyms', items: [...items(), extra] });
      expect((await send({ elementId: '00000000-0000-4000-8000-0000000000ff', synonyms: ['x'] }).expect(404)).body.code).toBe('ELEMENT_NOT_FOUND');
      expect((await send({ elementId: row('metric', 'total_revenue').id, synonyms: ['x'] }).expect(400)).body.code).toBe('NOT_A_FIELD');
      row('field', 'notes.body').reviewStatus = 'rejected';
      expect((await send({ elementId: row('field', 'notes.body').id, synonyms: ['x'] }).expect(409)).body.code).toBe('ELEMENT_NOT_IN_MODEL');
      expect(JSON.stringify(model())).toBe(before);
      expect(reviewAudits()).toHaveLength(0);
    });

    it('400 for a bad body; 403 without semantic_models:write', async () => {
      const user = await createMockContributorUser(context);
      const post = (body: object) => request(server()).post(bulkUrl).set(authHeader(user.accessToken)).set('If-Match', '4').send(body);
      await post({ action: 'add_synonyms' }).expect(400);
      await post({ action: 'add_synonyms', items: [] }).expect(400);
      await post({ action: 'add_synonyms', items: items(), ids: [row('field', 'notes.body').id] }).expect(400);
      await post({ action: 'accept', items: items() }).expect(400);
      await post({ action: 'add_synonyms', items: [{ elementId: row('field', 'notes.body').id, synonyms: Array(11).fill('a') }] }).expect(400);
      const reader = await readOnlyContributor();
      await request(server()).post(bulkUrl).set(authHeader(reader.accessToken)).set('If-Match', '4').send({ action: 'add_synonyms', items: items() }).expect(403);
      expect(model().modelVersion).toBe(4);
    });
  });
});
