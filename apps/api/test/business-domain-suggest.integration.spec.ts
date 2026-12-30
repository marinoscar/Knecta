import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { installBusinessStore, BusinessStore } from './helpers/business-store.fake';
import { RETAIL_DATASET_DOMAINS, retailModel } from './helpers/business-domains.fixture';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { DomainSuggestionService } from '../src/ontologies/business/domain-suggestion.service';
import { LlmService } from '../src/llm/llm.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';

/**
 * SMQ.20 (#483): POST /business/domains/suggest over HTTP with a fake chat
 * model. Step (a) takes domains from the semantic model with no model call;
 * step (b) is one structured-output call. The route writes nothing.
 */
describe('Business domain suggestions (Integration, SMQ.20)', () => {
  let context: TestContext;
  let store: BusinessStore;
  let refreshSpy: jest.SpyInstance;
  let user: TestUser;
  const ontologyId = '99999999-9999-4999-8999-999999999999';
  const base = `/api/ontologies/${ontologyId}/business`;
  const server = () => context.app.getHttpServer();

  /** What the fake chat model was asked, and how many times. */
  let prompts: string[];
  let answers: Array<unknown | Error>;
  let getChatModel: jest.SpyInstance;
  let settings: { semanticModel: Record<string, unknown>; agentConfigs: Record<string, unknown> };

  const allDatasetsDomains = Object.fromEntries(
    ['regions', 'states', 'categories', 'products', 'promotions', 'product_promotions', 'dim_date', 'stores', 'employees', 'customers', 'orders', 'order_items', 'inventory'].map((d) => [
      d,
      RETAIL_DATASET_DOMAINS[d] ?? 'Reference',
    ]),
  );

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    store = installBusinessStore(context.prismaMock);
    store.ontologies.set(ontologyId, { id: ontologyId, name: 'Retail', description: 'Retail', semanticModel: { name: 'retail', model: retailModel({}) } });
    refreshSpy = jest.spyOn(context.module.get(BusinessProjectionService), 'refresh');
    await context.module.get(DomainSuggestionService).suggestLimiter.reset();

    prompts = [];
    answers = [];
    settings = { semanticModel: {}, agentConfigs: {} };
    jest.spyOn(context.module.get(SystemSettingsService), 'getSettings').mockImplementation(async () => settings as any);
    const llm = context.module.get(LlmService);
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llm, 'resolveSemanticModelPhaseConfig').mockResolvedValue({ config: {} } as any);
    const fake = {
      withStructuredOutput: () => ({
        invoke: async (messages: any[]) => {
          prompts.push(messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'));
          const next = answers.shift();
          if (next instanceof Error) throw next;
          return { parsed: next, raw: { content: '', usage_metadata: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } } };
        },
      }),
    };
    getChatModel = jest.spyOn(llm, 'getChatModel').mockResolvedValue(fake as any);

    user = await createMockContributorUser(context);
    // Seeded from a model without domains: every concept starts unassigned
    await request(server()).post(`${base}/seed`).set(authHeader(user.accessToken)).send({}).expect(201);
    refreshSpy.mockClear();
    context.prismaMock.auditEvent.create.mockClear();
  });

  afterEach(() => {
    refreshSpy.mockRestore();
    jest.restoreAllMocks();
  });

  const setModel = (assign: Record<string, string>) => {
    store.ontologies.get(ontologyId).semanticModel = { name: 'retail', model: retailModel(assign) };
  };
  const audits = (action?: string) =>
    context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data).filter((d: any) => !action || d.action === action);
  const suggest = (body: unknown = {}, who: TestUser = user) => request(server()).post(`${base}/domains/suggest`).set(authHeader(who.accessToken)).send(body as any);
  const snapshot = () => JSON.stringify({ models: store.models, concepts: store.concepts, relationships: store.relationships, mappings: store.mappings });
  const answer = (domains: Array<{ name: string; concepts: Array<{ name: string; reason: string }> }>, unassigned: string[] = []) => ({ domains, unassigned });

  describe('step (a): the semantic model, no model call', () => {
    it('suggests the dataset domain for concepts that read one dataset and calls no model, with no provider configured', async () => {
      setModel(allDatasetsDomains);
      getChatModel.mockRejectedValue(new Error('no provider'));
      const res = await suggest().expect(200);
      const data = res.body.data;
      expect(getChatModel).not.toHaveBeenCalled();
      expect(prompts).toEqual([]);
      expect(data.report).toEqual({ fromModel: 13, fromAi: 0, dropped: 0 });
      expect(data.suggestions).toHaveLength(13);
      expect(data.suggestions.every((s: any) => s.source === 'semantic_model' && s.reason === null && s.currentDomain === null)).toBe(true);
      expect(data.suggestions.find((s: any) => s.concept === 'Order')).toMatchObject({ domain: 'Sales', newDomain: true });
      expect(data.suggestions.find((s: any) => s.concept === 'Region')).toMatchObject({ domain: 'Reference' });
      expect(data.unassigned).toEqual([]);
      expect(data.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
      expect(data.layerVersion).toBe(1);
    });

    it('is sorted by concept name and groups the suggested domains with their counts', async () => {
      setModel(allDatasetsDomains);
      const data = (await suggest().expect(200)).body.data;
      const names = data.suggestions.map((s: any) => s.concept);
      expect(names).toEqual([...names].sort());
      expect(data.domains).toEqual([
        { name: 'Catalog', existing: false, concepts: 2 },
        { name: 'Operations', existing: false, concepts: 3 },
        { name: 'Reference', existing: false, concepts: 4 },
        { name: 'Sales', existing: false, concepts: 4 },
      ]);
    });

    it('does not suggest what a concept already has, and marks a domain of the layer as existing', async () => {
      setModel(allDatasetsDomains);
      await request(server())
        .post(`${base}/domains/assign`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send({ concepts: ['Order', 'Customer'], domain: 'Sales' })
        .expect(200);
      const data = (await suggest({ scope: 'all' }).expect(200)).body.data;
      expect(data.suggestions.map((s: any) => s.concept)).not.toEqual(expect.arrayContaining(['Order', 'Customer']));
      expect(data.suggestions.find((s: any) => s.concept === 'OrderItem')).toMatchObject({ domain: 'Sales', newDomain: false });
      expect(data.domains.find((d: any) => d.name === 'Sales')).toMatchObject({ existing: true, concepts: 2 });
    });
  });

  describe('step (b): one model call for the rest', () => {
    beforeEach(() => setModel(RETAIL_DATASET_DOMAINS));

    it('happy path: model suggestions, flags, dropped names, usage, and the answer shape', async () => {
      await request(server())
        .post(`${base}/domains/assign`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send({ concepts: ['Order'], domain: 'Sales' })
        .expect(200);
      refreshSpy.mockClear();
      context.prismaMock.auditEvent.create.mockClear();
      const before = snapshot();
      answers.push(
        answer(
          [
            { name: 'Reference', concepts: [{ name: 'Region', reason: 'REASON-SECRET-1' }, { name: 'State', reason: 'REASON-SECRET-2' }, { name: 'Ghost', reason: 'x' }] },
            { name: 'sales', concepts: [{ name: 'ProductPromotion', reason: 'REASON-SECRET-3' }] },
          ],
          ['DimDate', 'Nope'],
        ),
      );
      const res = await suggest().expect(200);
      const data = res.body.data;
      expect(prompts).toHaveLength(1);
      expect(data.report).toEqual({ fromModel: 8, fromAi: 3, dropped: 2 });
      expect(data.usage).toEqual({ promptTokens: 100, completionTokens: 20 });
      const byConcept = (n: string) => data.suggestions.find((s: any) => s.concept === n);
      expect(byConcept('Region')).toMatchObject({ domain: 'Reference', reason: 'REASON-SECRET-1', source: 'ai', newDomain: true, currentDomain: null });
      expect(byConcept('State')).toMatchObject({ domain: 'Reference', source: 'ai', newDomain: true });
      // "sales" is the existing domain "Sales": its spelling, not new
      expect(byConcept('ProductPromotion')).toMatchObject({ domain: 'Sales', newDomain: false, source: 'ai' });
      expect(byConcept('Store')).toMatchObject({ domain: 'Operations', source: 'semantic_model', newDomain: true });
      expect(data.unassigned).toEqual(['DimDate']);
      expect(data.domains).toEqual([
        { name: 'Catalog', existing: false, concepts: 2 },
        { name: 'Operations', existing: false, concepts: 3 },
        { name: 'Reference', existing: false, concepts: 2 },
        { name: 'Sales', existing: true, concepts: 4 }, // Customer, OrderItem, Promotion (model) + ProductPromotion (ai); Order has it already
      ]);
      expect(Object.keys(data).sort()).toEqual(['domains', 'layerVersion', 'report', 'suggestions', 'unassigned', 'usage']);
      // It writes nothing
      expect(snapshot()).toBe(before);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(audits().map((a: any) => a.action)).toEqual(['ontology.business_domains_suggested']);
    });

    it('only the entity concepts without a domain are asked about: no value type, none that has a domain', async () => {
      answers.push(answer([]));
      await suggest().expect(200);
      const prompt = prompts[0];
      const asked = prompt.slice(prompt.indexOf('## Concepts to place'), prompt.indexOf('## Links between'));
      expect(asked).toContain('Concepts to place (4)');
      for (const n of ['Region', 'State', 'DimDate', 'ProductPromotion']) expect(asked).toContain(`- ${n}`);
      for (const n of ['- Order\n', '- Order ', '- Customer', '- Store']) expect(asked).not.toContain(n);
      // Value types of the seed (e.g. OrderStatus, RegionName) are never placed
      expect(prompt).not.toMatch(/OrderStatus|RegionName|StateCode|OrderId/);
    });

    it('the prompt holds concept names, display names and first sentences: no dataset, column, expression or SQL', async () => {
      answers.push(answer([]));
      await suggest().expect(200);
      const prompt = prompts[0];
      for (const leak of [
        // Dataset identifiers (a concept display name is a humanised dataset label such as "dim date": by design)
        'product_promotions', 'dim_date', 'order_items', 'knecta_benchmark',
        'region_id', 'state_code', 'category_id', 'order_id', 'customer_id', 'unit_price',
        'regions.', 'orders.', 'SELECT', 'FROM ', 'JOIN',
      ]) {
        expect(prompt).not.toContain(leak);
      }
      // Each description is cut to its first sentence (at most 160 characters)
      for (const line of prompt.split('\n').filter((l) => l.startsWith('  '))) expect(line.trim().length).toBeLessThanOrEqual(160);
      expect(prompt).toContain('Retail');
    });

    it('a listed domain is offered by name only: its description never reaches the model (#1291)', async () => {
      await request(server())
        .post(`${base}/domains`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send({ name: 'Finance', description: 'DESCRIPTION-SECRET' })
        .expect(201);
      answers.push(answer([]));
      await suggest().expect(200);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain('Finance');
      expect(prompts[0]).not.toContain('DESCRIPTION-SECRET');
      expect(JSON.stringify(audits())).not.toContain('DESCRIPTION-SECRET');
    });

    it('scope all leaves out what is unchanged and includes concepts that have a domain', async () => {
      await request(server())
        .post(`${base}/domains/assign`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send({ concepts: ['Region'], domain: 'Reference' })
        .expect(200);
      answers.push(answer([{ name: 'Reference', concepts: [{ name: 'Region', reason: 'r' }, { name: 'State', reason: 'r' }] }]));
      const data = (await suggest({ scope: 'all' }).expect(200)).body.data;
      expect(prompts[0]).toContain('Concepts to place (4)'); // Region has a domain now, and is in scope with scope all (3 with scope unassigned)
      const names = data.suggestions.map((s: any) => s.concept);
      expect(names).not.toContain('Region');
      expect(names).toContain('State');
      expect(data.report.dropped).toBe(0);
    });

    it('drops names the model made up and counts them; a repeated name keeps the first placement', async () => {
      answers.push(
        answer(
          [
            { name: 'A', concepts: [{ name: 'Region', reason: 'r' }, { name: 'Order', reason: 'not in scope' }] },
            { name: 'B', concepts: [{ name: 'Region', reason: 'again' }, { name: 'State', reason: 'r' }] },
          ],
          ['Fiction'],
        ),
      );
      const data = (await suggest().expect(200)).body.data;
      expect(data.report.dropped).toBe(3);
      expect(data.suggestions.find((s: any) => s.concept === 'Region').domain).toBe('A');
      expect(data.suggestions.map((s: any) => s.concept)).not.toContain('Fiction');
    });

    it('caps the domains at semanticModel.domains.max counting the ones that exist', async () => {
      settings.semanticModel = { domains: { enabled: true, max: 4 } };
      // Catalog, Operations and Sales exist (3): one new domain may be added
      answers.push(
        answer([
          { name: 'Reference', concepts: [{ name: 'Region', reason: 'r' }, { name: 'State', reason: 'r' }] },
          { name: 'Time', concepts: [{ name: 'DimDate', reason: 'r' }] },
        ]),
      );
      const data = (await suggest().expect(200)).body.data;
      const fromAi = data.suggestions.filter((s: any) => s.source === 'ai');
      expect(fromAi.map((s: any) => s.domain)).toEqual(['Reference', 'Reference']);
      expect(data.report.dropped).toBe(1);
      expect(data.unassigned).toEqual(expect.arrayContaining(['DimDate']));
      expect(prompts[0]).toContain('at most 4 domains in total');
    });

    it('with more than 400 concepts left, 400 by name are sent and the rest is reported', async () => {
      const bulk = Array.from({ length: 450 }, (_, i) => ({ name: `Bulk${String(i).padStart(3, '0')}`, type: 'EntityType' }));
      await request(server()).post(`${base}/import`).set(authHeader(user.accessToken)).send({ mode: 'merge', ontology: { version: '0.3.0.dev0', name: 'Retail', concepts: bulk } }).expect(200);
      answers.push(answer([]));
      const data = (await suggest().expect(200)).body.data;
      expect(prompts[0]).toContain('Concepts to place (400)');
      expect(prompts[0]).toContain('- Bulk399');
      expect(prompts[0]).not.toContain('- Bulk400');
      expect(data.report).toMatchObject({ truncated: true, remaining: 54 });
      expect(data.unassigned).toHaveLength(454);
    });

    it('retries once with the validation error when the first answer is invalid', async () => {
      answers.push({ bogus: true }, answer([{ name: 'Reference', concepts: [{ name: 'Region', reason: 'r' }] }]));
      const data = (await suggest().expect(200)).body.data;
      expect(prompts).toHaveLength(2);
      expect(prompts[0]).not.toContain('Your previous answer was not valid');
      expect(prompts[1]).toContain('Your previous answer was not valid');
      expect(data.report.fallback).toBeUndefined();
      expect(data.report.fromAi).toBe(1);
      expect(data.usage).toEqual({ promptTokens: 200, completionTokens: 40 });
    });

    it('two invalid answers fall back to step (a) only and say so', async () => {
      answers.push({ bogus: true }, { bogus: 2 });
      const data = (await suggest().expect(200)).body.data;
      expect(data.report).toMatchObject({ fromModel: 9, fromAi: 0, fallback: 'invalid_response' });
      expect(data.suggestions.every((s: any) => s.source === 'semantic_model')).toBe(true);
      expect(data.unassigned).toEqual(['DimDate', 'ProductPromotion', 'Region', 'State']);
    });

    it('two failed calls fall back with llm_error', async () => {
      answers.push(new Error('provider down'), new Error('provider down'));
      const data = (await suggest().expect(200)).body.data;
      expect(data.report).toMatchObject({ fromAi: 0, fallback: 'llm_error' });
      expect(prompts).toHaveLength(2); // one attempt and one retry
      expect(data.suggestions.every((s: any) => s.source === 'semantic_model')).toBe(true);
    });

    it('switched off (semanticModel.domains.enabled false): no model call, skippedAi disabled, step (a) still answers', async () => {
      settings.semanticModel = { domains: { enabled: false, max: 12 } };
      const data = (await suggest().expect(200)).body.data;
      expect(getChatModel).not.toHaveBeenCalled();
      expect(data.report).toEqual({ fromModel: 9, fromAi: 0, dropped: 0, skippedAi: 'disabled' });
      expect(data.unassigned).toHaveLength(4);
    });

    it('409 LLM_NOT_CONFIGURED when a model call is needed and none can be built; nothing is written', async () => {
      getChatModel.mockRejectedValue(new Error('no provider'));
      const before = snapshot();
      const res = await suggest().expect(409);
      expect(res.body.code).toBe('LLM_NOT_CONFIGURED');
      expect(snapshot()).toBe(before);
    });
  });

  describe('request handling', () => {
    it('400 for an unknown field or scope; an empty body and no body mean scope unassigned', async () => {
      setModel(allDatasetsDomains);
      await suggest({ nope: 1 }).expect(400);
      await suggest({ scope: 'everything' }).expect(400);
      await request(server()).post(`${base}/domains/suggest`).set(authHeader(user.accessToken)).expect(200);
      await suggest({}).expect(200);
    });

    it('403 for a Viewer and 404 for an unknown ontology', async () => {
      const viewer = await createMockViewerUser(context);
      await suggest({}, viewer).expect(403);
      await request(server())
        .post('/api/ontologies/88888888-8888-4888-8888-888888888888/business/domains/suggest')
        .set(authHeader(user.accessToken))
        .send({})
        .expect(404);
    });

    it('429 with retryAfterSeconds after 10 suggestions in a minute', async () => {
      setModel(allDatasetsDomains);
      for (let i = 0; i < 10; i++) await suggest().expect(200);
      const res = await suggest().expect(429);
      expect(res.body.details?.retryAfterSeconds ?? res.body.error?.details?.retryAfterSeconds).toBeGreaterThan(0);
    });
  });

  describe('it writes nothing and audits counts only', () => {
    it('leaves the store, the layer version and the projection untouched, and the audit row holds counts and token numbers', async () => {
      setModel(RETAIL_DATASET_DOMAINS);
      answers.push(answer([{ name: 'Reference', concepts: [{ name: 'Region', reason: 'REASON-SECRET-9' }] }], ['State']));
      const before = snapshot();
      const version = store.models[0].version;
      await suggest().expect(200);
      expect(snapshot()).toBe(before);
      expect(store.models[0].version).toBe(version);
      expect(refreshSpy).not.toHaveBeenCalled();
      const rows = audits();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ action: 'ontology.business_domains_suggested', actorUserId: user.id, targetType: 'ontology', targetId: ontologyId });
      expect(rows[0].meta).toMatchObject({ ontologyId, layerVersion: 1, scope: 'unassigned', fromModel: 9, fromAi: 1, dropped: 0, llmCalls: 1, promptTokens: 100, completionTokens: 20 });
      for (const v of Object.values(rows[0].meta)) expect(['string', 'number', 'boolean']).toContain(typeof v);
      const text = JSON.stringify(rows);
      for (const secret of ['REASON-SECRET', 'Products sold by the stores', 'Region', 'Reference']) expect(text).not.toContain(secret);
    });
  });
});
