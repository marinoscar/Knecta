import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createMockSemanticModelRun } from './fixtures/test-data.factory';

/** GET /api/semantic-models/runs/:runId/traces (SMQ.3, #311). */
describe('Semantic model run traces (Integration)', () => {
  let context: TestContext;
  const runId = '123e4567-e89b-12d3-a456-426614174021';
  const url = `/api/semantic-models/runs/${runId}/traces`;

  const trace = (callIndex: number, phase: string, purpose: string) => ({
    id: `00000000-0000-4000-8000-00000000000${callIndex}`,
    messageId: null,
    semanticModelRunId: runId,
    phase,
    callIndex,
    stepId: null,
    purpose,
    provider: 'openai',
    model: 'gpt-5.2',
    temperature: null,
    reasoningEffort: null,
    structuredOutput: phase === 'relationships',
    promptMessages: [{ role: 'human', content: 'prompt' }],
    responseContent: '{}',
    toolCalls: null,
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    startedAt: new Date('2026-12-21T10:00:00Z'),
    completedAt: new Date('2026-12-21T10:00:01Z'),
    durationMs: 1000,
    timeToFirstTokenMs: null,
    error: null,
    createdAt: new Date('2026-12-21T10:00:01Z'),
  });

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
  });

  it('returns 401 without a session', async () => {
    await request(context.app.getHttpServer()).get(url).expect(401);
  });

  it('returns 403 without semantic_models:read', async () => {
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer()).get(url).set(authHeader(viewer.accessToken)).expect(403);
    expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown run', async () => {
    const contributor = await createMockContributorUser(context);
    context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(null);
    await request(context.app.getHttpServer()).get(url).set(authHeader(contributor.accessToken)).expect(404);
    expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
  });

  it('returns every trace of the run in call order', async () => {
    const contributor = await createMockContributorUser(context);
    context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(
      createMockSemanticModelRun({ id: runId, createdByUserId: contributor.id }) as any,
    );
    const rows = [
      trace(0, 'describe', 'discover_and_generate'),
      trace(1, 'describe', 'discover_and_generate'),
      trace(2, 'relationships', 'generate_relationships'),
      trace(3, 'verifier', 'validate_model'),
    ];
    context.prismaMock.llmTrace.findMany.mockResolvedValue(rows as any);

    const response = await request(context.app.getHttpServer())
      .get(url)
      .set(authHeader(contributor.accessToken))
      .expect(200);

    expect(context.prismaMock.llmTrace.findMany).toHaveBeenCalledWith({
      where: { semanticModelRunId: runId },
      orderBy: { callIndex: 'asc' },
    });
    expect(response.body.data).toHaveLength(4);
    expect(response.body.data.map((t: any) => t.callIndex)).toEqual([0, 1, 2, 3]);
    expect(response.body.data.map((t: any) => t.phase)).toEqual(['describe', 'describe', 'relationships', 'verifier']);
    expect(response.body.data[2]).toMatchObject({ structuredOutput: true, totalTokens: 15, semanticModelRunId: runId });
  });

  it('rejects a run id that is not a UUID', async () => {
    const contributor = await createMockContributorUser(context);
    await request(context.app.getHttpServer())
      .get('/api/semantic-models/runs/not-a-uuid/traces')
      .set(authHeader(contributor.accessToken))
      .expect(400);
  });
});
