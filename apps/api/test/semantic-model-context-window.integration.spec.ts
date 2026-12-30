/**
 * SMC.7 (#642): what the HTTP routes answer when a generation context does not
 * fit the model (suggestions, bulk synonyms, drafts, domains): 422 with the
 * numbers, no audit row, a trace only when the provider refused; and the
 * measure route. Prisma is mocked; the model, element and audit tables are
 * served by an in-memory store. The chat model is a fake: no network, no key.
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
import type { RegisteredModelFacts } from '../src/llm/registered-model-facts';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { DraftsService } from '../src/semantic-models/drafts/drafts.service';
import { JobRunner } from '../src/common/jobs/job-runner';
import { SuggestionsService } from '../src/semantic-models/suggestions/suggestions.service';
import { SYNONYM_JOB } from '../src/semantic-models/suggestions/synonym-jobs.service';
import { fakeSuggestLlm } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';
import { ModelContextService } from '../src/semantic-models/context/model-context.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740ee';
/** About 150,000 tokens: over the 128,000 of gpt-4o, within the 1,047,576 of gpt-4.1. */
const CONTEXT = `CTXSECRET fiscal year starts in July.\n${'x'.repeat(600_000)}`;
const CONTEXT_TOKENS = Math.ceil(CONTEXT.length / 4);

describe('Generation context and the model window (Integration, SMC.7)', () => {
  let context: TestContext;
  let store: any;
  let traces: any[];
  let fake: ReturnType<typeof fakeSuggestLlm>;
  let logSpies: jest.SpyInstance[];
  let modelName: string;
  /** Model per phase, over `modelName`. */
  let phaseModels: Record<string, string>;
  let semanticSettings: Record<string, unknown>;
  let refusal: Error | undefined;
  let facts: RegisteredModelFacts[];

  const server = () => context.app.getHttpServer();
  const base = `/api/semantic-models/${MODEL_ID}`;
  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const audits = () => (context.prismaMock.auditEvent.create as jest.Mock).mock.calls.map((c: any[]) => c[0].data);
  const logged = () => JSON.stringify(logSpies.flatMap((spy) => spy.mock.calls));

  const ROUTES: Array<[string, string, () => [string, Record<string, unknown>]]> = [
    ['suggestions', 'suggest', () => [`${base}/elements/${row('field', 'customers.region').id}/suggestions`, { target: 'synonyms' }]],
    ['bulk synonyms', 'suggest', () => [`${base}/suggestions/synonyms`, {}]],
    ['a dataset draft', 'describe', () => [`${base}/elements/draft`, { kind: 'dataset', elementId: row('dataset', 'orders').id }]],
    ['a relationship draft', 'relationships', () => [`${base}/elements/draft`, { kind: 'relationship', dataset: 'notes' }]],
    ['a metric draft', 'metrics', () => [`${base}/elements/draft`, { kind: 'metric', request: 'revenue per order' }]],
    ['domain suggestions', 'domains', () => [`${base}/domains/suggest`, {}]],
  ];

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
    modelName = 'gpt-4o';
    phaseModels = {};
    semanticSettings = {};
    refusal = undefined;
    facts = [];
    const raw = shopModel();
    validateAndFixModel(raw);
    const doc = checkOssieDocument(raw).document;
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000001', databaseName: 'db', model: doc, modelVersion: 4, generationContext: CONTEXT },
    });
    for (const t of ['semanticModel', 'semanticModelSource', 'semanticModelElement', 'semanticModelRun', 'semanticModelContextPart', 'semanticModelSuggestionJob', 'auditEvent'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t]?.[op] && store[t]?.[op]) {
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

    fake = fakeSuggestLlm(() => {
      if (refusal) throw refusal;
      return { suggestions: [] };
    });
    const llm = context.app.get(LlmService) as any;
    jest.spyOn(llm, 'modelFacts').mockImplementation(async () => facts);
    jest.spyOn(llm, 'resolveSemanticModelPhaseConfig').mockImplementation(async (...args: any[]) => ({
      config: {},
      info: { model: phaseModels[args[2]] ?? modelName, reasoningEffort: null, temperature: 0 },
    }));
    jest.spyOn(llm, 'resolveProviderType').mockResolvedValue('openai');
    jest.spyOn(llm, 'resolveModelName').mockImplementation(async () => modelName);
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llm, 'getChatModel').mockImplementation(async () => fake.llm);
    jest.spyOn(context.app.get(SystemSettingsService), 'getSettings').mockImplementation(async () => ({ semanticModel: semanticSettings }) as any);

    const user = await createMockContributorUser(context);
    await request(server()).get(`${base}/elements/summary`).set(authHeader(user.accessToken)).expect(200);
    (context.prismaMock.auditEvent.create as jest.Mock).mockClear();
    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m));
  });

  const post = async (url: string, body: Record<string, unknown>) => {
    const user = await createMockContributorUser(context);
    return request(server()).post(url).set(authHeader(user.accessToken)).send(body);
  };

  const expectRefused = (res: request.Response, details: Record<string, unknown>) => {
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CONTEXT_EXCEEDS_MODEL_WINDOW');
    expect(res.body.details).toEqual(details);
    expect(JSON.stringify(res.body)).not.toMatch(/CTXSECRET|xxxxxxxx/);
    expect(audits()).toHaveLength(0);
    expect(logged()).not.toMatch(/CTXSECRET|xxxxxxxx/);
  };

  describe.each(ROUTES)('%s', (name, phase, route) => {
    it('422 before any call for a model whose window is too small: no trace, no audit', async () => {
      const [url, body] = route();
      // Typed text goes to every call: over 0.40 of the window of gpt-4o (SCE.5)
      expectRefused(await post(url, body), { generalTokens: CONTEXT_TOKENS, budgetTokens: 51_200, window: 128_000 });
      expect(fake.prompts).toHaveLength(0);
      expect(traces).toHaveLength(0);
    });

    it('422 before any call when the stated window of the model is too small, read once (#1390)', async () => {
      modelName = 'own-model';
      facts = [{ provider: 'openai', model: 'own-model', contextWindow: 32_000, prices: null }];
      const [url, body] = route();
      expectRefused(await post(url, body), { generalTokens: CONTEXT_TOKENS, budgetTokens: 12_800, window: 32_000 });
      expect(fake.prompts).toHaveLength(0);
      expect(context.app.get(LlmService).modelFacts).toHaveBeenCalledTimes(1);
    });

    // Bulk synonyms have answered 202 by then (below)
    if (name === 'bulk synonyms') return;

    it('422 when the provider refuses the prompt for its size, with the refused call traced', async () => {
      modelName = 'own-model';
      refusal = new Error('prompt is too long: 250000 tokens > 200000 maximum');
      const [url, body] = route();
      expectRefused(await post(url, body), {
        phase,
        model: 'own-model',
        contextTokens: CONTEXT_TOKENS,
        promptTokens: expect.any(Number),
        modelWindowTokens: null,
        refusedByProvider: true,
      });
      expect(fake.prompts.length).toBeGreaterThan(0);
      // The domain suggestion keeps no trace rows, and sends a system message first
      // (its user message is checked in context-graph.spec.ts)
      if (phase === 'domains') {
        expect(traces).toHaveLength(0);
        return;
      }
      expect(traces.length).toBeGreaterThan(0);
      // The whole context went first in the prompt
      expect(fake.prompts.every((p) => p.startsWith(`## Instructions and Business Context from the user\n${CONTEXT}`))).toBe(true);
    });
  });

  it('bulk synonyms: the job fails when the provider refuses the prompt for its size, with the refused call traced (#827)', async () => {
    modelName = 'own-model';
    refusal = new Error('prompt is too long: 250000 tokens > 200000 maximum');
    const user = await createMockContributorUser(context);
    const url = `${base}/suggestions/synonyms`;
    const { jobId } = (await request(server()).post(url).set(authHeader(user.accessToken)).send({}).expect(202)).body.data;
    await context.app.get(JobRunner).held(SYNONYM_JOB).get(jobId)?.run?.done;
    const { progress } = (await request(server()).get(`${url}/${jobId}`).set(authHeader(user.accessToken)).expect(200)).body.data;
    expect(progress).toMatchObject({ status: 'failed', errorCode: 'context_exceeds_model_window' });
    expect(traces.length).toBeGreaterThan(0);
    expect(fake.prompts.every((p) => p.startsWith(`## Instructions and Business Context from the user\n${CONTEXT}`))).toBe(true);
    expect(audits()).toHaveLength(1);
    expect(audits()[0].meta).toMatchObject({ outcome: 'failed', errorCode: 'context_exceeds_model_window', count: 0 });
    expect(JSON.stringify(audits()) + logged()).not.toMatch(/CTXSECRET|xxxxxxxx/);
  });

  // SCE.5 (#1339): each route asks for the context of the datasets of its call
  describe('the context of each call', () => {
    let asked: string[][];
    let opened: unknown[];
    /** SCE.20: the size of a prompt each request for a context came with. */
    let sizes: Array<number | undefined>;
    /** The last message of each call: a domain suggestion sends a system message first. */
    let prompts: string[];
    beforeEach(() => {
      asked = [];
      opened = [];
      prompts = [];
      sizes = [];
      jest.spyOn(context.app.get(LlmService) as any, 'getChatModel').mockImplementation(async () => ({
        withStructuredOutput: (schema: unknown, options?: { name?: string }) => {
          const inner = fake.llm.withStructuredOutput(schema, options);
          return {
            invoke: (messages: Array<{ content: string }>) => {
              prompts.push(String(messages[messages.length - 1].content));
              return inner.invoke([messages[messages.length - 1]]);
            },
          };
        },
      }));
      const mark = (datasets: readonly any[]) => {
        const names = datasets.map((d) => d.name as string).sort();
        asked.push(names);
        return { prefix: 'PREFIX_MARK\n\n', targeted: `TARGETED_MARK ${names.join(',')}\n\n` };
      };
      jest.spyOn(context.app.get(ModelContextService), 'open').mockImplementation(async (request) => {
        opened.push(request);
        return {
          forTables: async (tables, promptCharacters) => {
            sizes.push(promptCharacters);
            return mark(tables.map((t) => ({ name: t.table })));
          },
          forDatasets: async (datasets, of) => {
            sizes.push(of?.promptCharacters);
            return mark(datasets as any[]);
          },
        };
      });
    });

    /** A prompt without the context block it starts with. */
    const own = (prompt: string) => prompt.length - (prompt.indexOf('## Task\n') + '## Task\n'.length);

    const expectSent = () => {
      expect(opened[0]).toMatchObject({ semanticModelId: MODEL_ID, context: CONTEXT, contextUsed: 'model', windowTokens: 128_000, person: expect.objectContaining({ roles: ['contributor'] }) });
      expect(prompts.length).toBeGreaterThan(0);
      for (const prompt of prompts) {
        expect(prompt).toMatch(/PREFIX_MARK\n\nTARGETED_MARK [a-z_,]*\n\n## Task\n/);
        expect(prompt).not.toContain('CTXSECRET');
      }
    };

    it.each<[string, () => [string, Record<string, unknown>], string[]]>([
      ['a suggestion for a field', () => [`${base}/elements/${row('field', 'customers.region').id}/suggestions`, { target: 'synonyms' }], ['customers']],
      ['a suggestion for a dataset', () => [`${base}/elements/${row('dataset', 'orders').id}/suggestions`, { target: 'description' }], ['orders']],
      [
        'a suggestion for a relationship',
        () => [`${base}/elements/${store.elements.find((e: any) => e.kind === 'relationship').id}/suggestions`, { target: 'description' }],
        ['customers', 'orders'],
      ],
      ['a dataset draft', () => [`${base}/elements/draft`, { kind: 'dataset', elementId: row('dataset', 'orders').id }], ['orders']],
      ['domain suggestions', () => [`${base}/domains/suggest`, {}], []],
    ])('%s', async (_name, route, datasets) => {
      const [url, body] = route();
      await post(url, body);
      expect(asked).toEqual([datasets]);
      expectSent();
      // SCE.20: the model, for what it writes; a domain suggestion chooses no section and names none
      if (datasets.length > 0) expect(opened[0]).toMatchObject({ model: 'gpt-4o' });
      // SCE.20: a call about no table has no section to choose, so it gives no size
      expect(sizes).toEqual([datasets.length > 0 ? own(prompts[0]) : undefined]);
    });

    it.each<[string, Record<string, unknown>, string[]]>([
      ['a relationship draft from one dataset', { kind: 'relationship', dataset: 'notes' }, ['notes']],
      ['a metric draft', { kind: 'metric', request: 'revenue per order' }, []],
    ])('%s', async (_name, body, must) => {
      await post(`${base}/elements/draft`, body);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toEqual(expect.arrayContaining(must));
      // The datasets its prompt shows, and those only
      const shown = [...prompts[0].matchAll(/^(?:### |Dataset |- )?\b(customers|orders|notes)\b/gm)].map((m) => m[1]);
      expect(asked[0].every((name) => prompts[0].includes(name))).toBe(true);
      expect(shown.every((name) => asked[0].includes(name))).toBe(true);
      expectSent();
      expect(opened[0]).toMatchObject({ model: 'gpt-4o' });
      expect(sizes).toEqual([own(prompts[0])]);
    });

    it.each(ROUTES)('%s: the choice is made for the stated window of the model, over that of the table (#1389)', async (_name, _phase, route) => {
      facts = [{ provider: 'openai', model: 'gpt-4o', contextWindow: 64_000, prices: null }];
      const [url, body] = route();
      await post(url, body);
      expect(opened[0]).toMatchObject({ windowTokens: 64_000 });
    });

    it('a dataset draft of several batches is sized by the largest one (SCE.20)', async () => {
      semanticSettings = { describe: { columnsPerCall: 5 } };
      // Twelve columns: three calls; the middle one has the long names
      const fields = Array.from({ length: 12 }, (_, i) => {
        const name = i >= 5 && i < 10 ? `column_with_a_much_longer_name_than_the_others_${i}` : `c${i}`;
        return { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } };
      });
      // The fake model's answer is not a dataset draft: only what was asked is read
      await post(`${base}/elements/draft`, {
        kind: 'dataset',
        elementId: row('dataset', 'orders').id,
        fragment: { name: 'orders', source: 'db.public.orders', fields },
      });
      const lengths = prompts.map(own);
      expect(lengths).toHaveLength(3);
      expect(new Set(lengths).size).toBeGreaterThan(1);
      expect(sizes).toEqual([Math.max(...lengths)]);
    });

    it('bulk synonyms: each batch asks for its own dataset, after the check of what every call gets', async () => {
      const user = await createMockContributorUser(context);
      const url = `${base}/suggestions/synonyms`;
      const { jobId } = (await request(server()).post(url).set(authHeader(user.accessToken)).send({}).expect(202)).body.data;
      await context.app.get(JobRunner).held(SYNONYM_JOB).get(jobId)?.run?.done;
      expect(asked[0]).toEqual([]);
      const batches = asked.slice(1);
      expect(batches.length).toBe(prompts.length);
      expect(batches.every((names) => names.length === 1)).toBe(true);
      // SCE.20: each batch with the size of its own prompt; the check before has none
      expect(sizes[0]).toBeUndefined();
      expect(sizes.slice(1).sort()).toEqual(prompts.map(own).sort());
      for (const prompt of prompts) {
        const [, dataset] = prompt.match(/TARGETED_MARK ([a-z_]+)\n/)!;
        expect(prompt).toContain(`dataset "${dataset}"`);
      }
    });
  });

  describe('POST context/measure', () => {
    const url = '/api/semantic-models/context/measure';
    const measure = async (body: Record<string, unknown>) => {
      const res = await post(url, body);
      expect(res.status).toBe(200);
      return res.body.data;
    };

    it('401 without a token, 403 without semantic_models:read', async () => {
      await request(server()).post(url).send({ text: 'a' }).expect(401);
      const viewer = await createMockViewerUser(context);
      const stored: any = await context.prismaMock.user.findUnique({ where: { id: viewer.id } } as any);
      for (const ur of stored.userRoles) {
        ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'semantic_models:read');
      }
      await request(server()).post(url).set(authHeader(viewer.accessToken)).send({ text: 'a' }).expect(403);
    });

    it('counts the joined text and compares it with the smallest window; stores, sends and audits nothing', async () => {
      phaseModels = { verifier: 'gpt-4.1' };
      const data = await measure({ parts: [{ kind: 'file', title: 'a.md', text: 'CTXSECRET 🚀' }], tables: 3, columns: 30 });
      const characters = '### File: a.md\nCTXSECRET 🚀'.length;
      expect(data).toEqual({
        characters,
        tokensEstimate: Math.ceil(characters / 4),
        estimateMethod: 'characters_per_4',
        modelWindowTokens: 128_000,
        share: expect.any(Number),
        fitsOneCall: true,
        mode: 'whole',
        limits: { windowTokens: 128_000, windowKnown: true, wholeTokens: 32_000, callTokens: 51_200 },
        perRunCalls: expect.any(Number),
        perRunTokensEstimate: data.perRunCalls * Math.ceil(characters / 4),
      });
      expect((await measure({ text: CONTEXT })).fitsOneCall).toBe(false);
      expect(fake.prompts).toHaveLength(0);
      expect(traces).toHaveLength(0);
      expect(audits()).toHaveLength(0);
      expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
      expect(context.prismaMock.semanticModelContextPart.createMany).not.toHaveBeenCalled();
      expect(logged()).not.toContain('CTXSECRET');
    });

    it('says whether the calls read all of it, by the window of each phase (SCE.5)', async () => {
      // 150,010 tokens: whole for a quarter of 1,047,576, selected for a quarter of 128,000
      modelName = 'gpt-4.1';
      expect(await measure({ text: CONTEXT, tables: 2, columns: 20 })).toMatchObject({
        mode: 'whole',
        limits: { windowTokens: 1_047_576, windowKnown: true, wholeTokens: 261_894, callTokens: 419_030 },
        perRunTokensEstimate: 7 * CONTEXT_TOKENS,
      });
      // One phase that selects is enough; its calls get at most its budget, the others all of it
      phaseModels = { verifier: 'gpt-4o' };
      expect(await measure({ text: CONTEXT, tables: 2, columns: 20 })).toMatchObject({
        mode: 'selected',
        limits: { windowTokens: 128_000, windowKnown: true, wholeTokens: 32_000, callTokens: 51_200 },
        perRunCalls: 7,
        perRunTokensEstimate: 6 * CONTEXT_TOKENS + 51_200,
      });
      // The limits are the settings
      semanticSettings = { context: { wholeShare: 0.2, callShare: 0.3 } };
      expect((await measure({ text: CONTEXT })).limits).toEqual({ windowTokens: 128_000, windowKnown: true, wholeTokens: 25_600, callTokens: 38_400 });
    });

    it('counts one call per table batch and one per other phase that is on', async () => {
      const calls = async (body: Record<string, unknown>) => (await measure({ text: 'abcd', ...body })).perRunCalls;
      // 3 describe + relationships, domains, metrics, verifier, repair
      expect(await calls({ tables: 3, columns: 30 })).toBe(8);
      // One table: no domains
      expect(await calls({ tables: 1, columns: 90 })).toBe(3 + 4);
      expect(await calls({ tables: 0, columns: 0 })).toBe(0);
      expect(await calls({ tables: 3 })).toBeNull();
      semanticSettings = { verifier: { enabled: false }, metrics: { maxPerModel: 0 }, domains: { enabled: false } };
      expect(await calls({ tables: 3, columns: 30 })).toBe(4);
    });

    it('leaves a phase that is switched off out of the window', async () => {
      phaseModels = { verifier: 'gpt-4o', repair: 'gpt-4o' };
      modelName = 'gpt-4.1';
      expect((await measure({ text: CONTEXT })).modelWindowTokens).toBe(128_000);
      semanticSettings = { verifier: { enabled: false } };
      expect(await measure({ text: CONTEXT })).toMatchObject({ modelWindowTokens: 1_047_576, fitsOneCall: true });
    });

    it('does not say that it fits when a window is not known', async () => {
      modelName = 'own-model';
      // No window: no mode, and the limits are those of the 120,000 that are assumed
      expect(await measure({ text: CONTEXT })).toMatchObject({
        modelWindowTokens: null,
        share: null,
        fitsOneCall: null,
        mode: null,
        limits: { windowTokens: 120_000, windowKnown: false, wholeTokens: 30_000, callTokens: 48_000 },
      });
      phaseModels = { verifier: 'gpt-4.1' };
      expect(await measure({ text: CONTEXT })).toMatchObject({ modelWindowTokens: 1_047_576, fitsOneCall: null });
      phaseModels = { verifier: 'gpt-4o' };
      expect(await measure({ text: CONTEXT })).toMatchObject({ modelWindowTokens: 128_000, fitsOneCall: false });
    });

    it('takes the stated window of a model, over that of the table (#1390)', async () => {
      facts = [{ provider: 'openai', model: 'gpt-4o', contextWindow: 1_000_000, prices: null }];
      expect(await measure({ text: CONTEXT })).toMatchObject({
        modelWindowTokens: 1_000_000,
        fitsOneCall: true,
        mode: 'whole',
        limits: { windowTokens: 1_000_000, windowKnown: true, wholeTokens: 250_000, callTokens: 400_000 },
      });
      expect(context.app.get(LlmService).modelFacts).toHaveBeenCalledTimes(1);
    });

    it('an unknown provider or none configured measures the text only', async () => {
      (context.app.get(LlmService).resolveSemanticModelPhaseConfig as jest.Mock).mockRejectedValue(new Error('Unsupported provider'));
      expect(await measure({ text: CONTEXT, provider: 'nope', tables: 0, columns: 0 })).toMatchObject({
        characters: CONTEXT.length,
        modelWindowTokens: null,
        fitsOneCall: null,
        perRunCalls: 0,
      });
    });
  });
});
