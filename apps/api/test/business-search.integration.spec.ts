import request from 'supertest';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { currentAiUsage } from '../src/ai-usage/ai-usage-context';
import { AiUsageRecorder } from '../src/ai-usage/ai-usage-recorder';
import { RecordingEmbeddingProvider } from '../src/ai-usage/recording-embedding-provider';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { fakeEmbeddingProvider } from './helpers/recording-embeddings';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { BusinessSearchService } from '../src/ontologies/business/business-search.service';

/**
 * GET /api/ontologies/:id/business/search (BO.8) through the HTTP stack:
 * auth, query validation, rate limit, the response shape, and that the query
 * text reaches no log line (the HTTP logging interceptor and the exception
 * filter included). No embedding provider: lexical mode.
 */
describe('Business search API (Integration)', () => {
  let context: TestContext;
  const ontologyId = '66666666-6666-4666-8666-666666666666';
  const url = (qs: string) => `/api/ontologies/${ontologyId}/business/search?${qs}`;
  const server = () => context.app.getHttpServer();

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    await context.module.get(BusinessSearchService).limiter.reset();
    jest.spyOn(context.module.get(EmbeddingService), 'getEnabledProviders').mockReturnValue([]);
    // KPI candidates are read from the graph: no Metric nodes here.
    const tx = { run: jest.fn().mockResolvedValue({ records: [] }) };
    (context.module.get(NeoGraphService) as any).readTransaction = jest.fn(async (work: (t: unknown) => unknown) => work(tx));
    const pm = context.prismaMock;
    pm.ontology.findUnique.mockImplementation(async ({ where }: any) => (where.id === ontologyId ? { id: ontologyId } : null));
    pm.ontologyBusinessModel.findUnique.mockResolvedValue({ requires: [], projectionStale: false });
    pm.ontologyConcept.findMany.mockResolvedValue([
      {
        id: 'c1',
        name: 'Well',
        type: 'entity',
        displayName: 'Well',
        domain: 'Operations',
        description: 'A drilled hole.',
        synonyms: ['borehole'],
        requires: ['Well.depth > 0'],
      },
      { id: 'c2', name: 'Product', type: 'entity', displayName: null, domain: null, description: null, synonyms: [], requires: [] },
    ]);
    pm.ontologyConceptRelationship.findMany.mockResolvedValue([
      { id: 'r1', conceptId: 'c1', name: 'produces', description: null, verbalizes: ['{Well} produces {Product}'], requires: [], annotations: null },
    ]);
  });

  afterEach(() => jest.restoreAllMocks());

  it('requires authentication', async () => {
    await request(server()).get(url('q=well')).expect(401);
  });

  it('answers a viewer with ranked results in lexical mode', async () => {
    const viewer = await createMockViewerUser(context);
    const res = await request(server())
      .get(url('q=which%20well%20produces%20product&types=concept,relationship'))
      .set(authHeader(viewer.accessToken))
      .expect(200);
    expect(res.body.data.mode).toBe('lexical');
    expect(typeof res.body.data.tookMs).toBe('number');
    expect(res.body.data.results[0]).toEqual({
      type: 'relationship',
      key: 'Well.produces',
      title: 'Well produces Product',
      subtitle: 'Well · produces',
      snippet: null,
      score: expect.any(Number),
      matchedBy: 'sentence',
      concept: 'Well',
    });
    expect(res.body.data.results.map((r: any) => r.key)).toContain('Well');
  });

  it('records the embedding call for the signed-in person (#990)', async () => {
    const viewer = await createMockViewerUser(context);
    const embeddings = context.module.get(EmbeddingService);
    jest.spyOn(embeddings, 'getEnabledProviders').mockReturnValue([{ name: 'openai', enabled: true, dimensions: 2, isDefault: true }]);
    jest
      .spyOn(embeddings, 'getProvider')
      .mockReturnValue(new RecordingEmbeddingProvider(fakeEmbeddingProvider(), context.module.get(AiUsageRecorder, { strict: false })));
    await request(server()).get(url('q=well')).set(authHeader(viewer.accessToken)).expect(200);
    expect(context.prismaMock.aiUsageEvent.create.mock.calls.map(([arg]: any) => arg.data)).toEqual([
      expect.objectContaining({
        kind: 'embedding',
        userId: viewer.id,
        feature: 'business_search',
        sourceType: 'ontology',
        sourceId: ontologyId,
        embeddingTokens: 1,
        totalTokens: 1,
        countsTowardCap: true,
      }),
    ]);
  });

  it('a route of the business layer that embeds a stale layer again does it as the signed-in person (#990)', async () => {
    const viewer = await createMockViewerUser(context);
    let usage: unknown;
    jest.spyOn(context.module.get(BusinessProjectionService), 'retryIfStale').mockImplementation(async () => {
      usage = currentAiUsage();
      return true;
    });
    const pm = context.prismaMock;
    pm.ontology.findUnique.mockResolvedValue({ id: ontologyId, name: 'Sales', description: null } as any);
    pm.ontologyBusinessModel.findUnique.mockResolvedValue({ requires: [], projectionStale: true } as any);
    (pm.ontologyConcept.groupBy as jest.Mock).mockResolvedValue([]);
    await request(server()).get(`/api/ontologies/${ontologyId}/business`).set(authHeader(viewer.accessToken)).expect(200);
    expect(usage).toEqual({ userId: viewer.id, feature: 'ontology_build', sourceType: 'ontology', sourceId: ontologyId, countOnly: true });
  });

  it('validates q, limit and types', async () => {
    const viewer = await createMockViewerUser(context);
    const auth = authHeader(viewer.accessToken);
    await request(server()).get(url('q=w')).set(auth).expect(400);
    await request(server()).get(url(`q=${'x'.repeat(201)}`)).set(auth).expect(400);
    await request(server()).get(url('q=well&limit=51')).set(auth).expect(400);
    await request(server()).get(url('q=well&types=dataset')).set(auth).expect(400);
    await request(server()).get(url('q=well&limit=50')).set(auth).expect(200);
  });

  it('404 for an unknown ontology', async () => {
    const viewer = await createMockViewerUser(context);
    await request(server())
      .get('/api/ontologies/77777777-7777-4777-8777-777777777777/business/search?q=well')
      .set(authHeader(viewer.accessToken))
      .expect(404);
  });

  it('rate limits each user (429 after 60 searches a minute)', async () => {
    const viewer = await createMockViewerUser(context);
    const auth = authHeader(viewer.accessToken);
    for (let i = 0; i < 60; i++) await request(server()).get(url('q=well')).set(auth).expect(200);
    const res = await request(server()).get(url('q=well')).set(auth).expect(429);
    expect(res.body.code).toBe('TOO_MANY_REQUESTS');
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('never writes the query text to a log, on success or on error', async () => {
    const secret = 'zebracorn moonshine';
    const captured: string[] = [];
    const collect = (...args: unknown[]) => {
      captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '));
    };
    for (const m of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, m).mockImplementation(collect);
    }
    const viewer = await createMockViewerUser(context);
    const auth = authHeader(viewer.accessToken);
    const encoded = encodeURIComponent(secret);
    await request(server()).get(url(`q=${encoded}`)).set(auth).expect(200);
    // 400 (validation) and 404 go through the exception filter, which logs the URL.
    await request(server()).get(url(`q=${encoded}&limit=99`)).set(auth).expect(400);
    await request(server())
      .get(`/api/ontologies/77777777-7777-4777-8777-777777777777/business/search?q=${encoded}`)
      .set(auth)
      .expect(404);

    const all = captured.join('\n');
    expect(all).toContain('/business/search');
    expect(all).toContain('q=[redacted]');
    expect(all).not.toContain('zebracorn');
    expect(all).not.toContain('moonshine');
  });
});
