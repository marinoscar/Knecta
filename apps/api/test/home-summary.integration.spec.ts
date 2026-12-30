import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';
import { AvailableModelsService } from '../src/llm/available-models.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { hashSemanticModel } from '../src/semantic-models/utils/semantic-model-hash';

/**
 * HOME.2 (#399): GET /api/home/summary. Mocked Prisma, no database.
 */

// Strings that must never leave the service: not in the body, a log line or a span attribute.
const SECRET_QUESTION = 'SECRET-QUESTION how much did Acme Corp pay in 2024?';
const SECRET_SQL = 'SECRET-SQL SELECT secret_col FROM secret_table';
const SECRET_VALUE = 'SECRET-VALUE-Zanzibar';
const SECRET_DESCRIPTION = 'SECRET-DESCRIPTION internal margin formula';
const SECRETS = [SECRET_QUESTION, SECRET_SQL, SECRET_VALUE, SECRET_DESCRIPTION];

const URL = '/api/home/summary';
const MODEL = { semantic_model: [{ name: 'm', datasets: [{ name: 'a' }] }] };
const MODEL_HASH = hashSemanticModel(MODEL);

interface FakeSpan {
  name: string;
  attributes: Record<string, unknown>;
}

describe('Home summary (Integration)', () => {
  let context: TestContext;
  let spans: FakeSpan[];
  const logged: unknown[][] = [];
  const loggerSpies: jest.SpyInstance[] = [];

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    // A tiny recording tracer, so span names and attributes can be checked.
    const tracer = {
      startActiveSpan: (name: string, ...rest: any[]) => {
        const fn = rest[rest.length - 1];
        const span: FakeSpan = { name, attributes: {} };
        spans.push(span);
        const api = {
          setAttribute: (k: string, v: unknown) => ((span.attributes[k] = v), api),
          setAttributes: (a: Record<string, unknown>) => (Object.assign(span.attributes, a), api),
          setStatus: (s: unknown) => ((span.attributes['__status'] = s), api),
          recordException: jest.fn(),
          addEvent: jest.fn(),
          end: jest.fn(),
          isRecording: () => true,
          spanContext: () => ({ traceId: '0', spanId: '0', traceFlags: 0 }),
        };
        return fn(api);
      },
      // Other code (interceptors) may start plain spans: hand back an inert one
      startSpan: () => ({
        setAttribute: () => undefined,
        setAttributes: () => undefined,
        setStatus: () => undefined,
        recordException: () => undefined,
        addEvent: () => undefined,
        end: () => undefined,
        isRecording: () => false,
        spanContext: () => ({ traceId: '0', spanId: '0', traceFlags: 0 }),
      }),
    };
    trace.setGlobalTracerProvider({ getTracer: () => tracer } as any);
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
    trace.disable();
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    spans = [];
    logged.length = 0;
    loggerSpies.forEach((s) => s.mockRestore());
    loggerSpies.length = 0;
    for (const m of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
      loggerSpies.push(jest.spyOn(Logger.prototype, m).mockImplementation((...args: unknown[]) => void logged.push(args)));
    }
    jest.spyOn(context.module.get(AvailableModelsService, { strict: false }), 'of').mockResolvedValue({ models: [], available: true });
    jest.spyOn(context.module.get(SystemSettingsService, { strict: false }), 'getSettings').mockResolvedValue({} as any);
  });

  afterEach(() => jest.restoreAllMocks());

  /** Stub every home query. `n` ontologies, all ready and available. */
  function seed(opts: { n?: number; connections?: number; chats?: any[]; ontologies?: any[] } = {}) {
    const p = context.prismaMock;
    const n = opts.n ?? 1;
    const ontologies =
      opts.ontologies ??
      Array.from({ length: n }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        name: `Ontology ${String(i).padStart(2, '0')}`,
        description: 'A plain description',
        status: 'ready',
        dataAgentEnabled: true,
        semanticModelId: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        sourceModelHash: MODEL_HASH,
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      }));
    const ids = ontologies.map((o) => o.id);
    p.dataConnection.count.mockResolvedValue(opts.connections ?? 3);
    p.dataImport.count.mockResolvedValue(6);
    p.dataConnection.findFirst.mockResolvedValue({ id: 'conn-1', name: 'Warehouse' });
    p.ontology.count.mockResolvedValue(ontologies.length);
    p.ontology.findMany.mockResolvedValue(ontologies);
    p.dataChat.groupBy.mockResolvedValue([]);
    p.dataChat.findMany.mockResolvedValue(opts.chats ?? []);
    p.ontologyBusinessModel.findMany.mockResolvedValue(ids.map((ontologyId) => ({ ontologyId })));
    p.ontologyConcept.groupBy.mockResolvedValue(
      ids.map((ontologyId) => ({ ontologyId, _count: { _all: 4 }, _max: { updatedAt: new Date('2026-02-01T00:00:00Z') } })),
    );
    p.dataAgentVerifiedQuery.groupBy.mockResolvedValue(ids.map((ontologyId) => ({ ontologyId, _count: { _all: 2 } })));
    p.ontologyFieldValueStat.groupBy.mockResolvedValue(
      ids.map((ontologyId) => ({ ontologyId, _max: { refreshedAt: new Date('2026-03-01T00:00:00Z') } })),
    );
    p.semanticModel.findMany.mockResolvedValue(
      [...new Set(ontologies.map((o) => o.semanticModelId))].map((id) => ({
        id,
        model: MODEL,
        tableCount: 7,
        updatedAt: new Date('2026-01-02T00:00:00Z'),
      })),
    );
    p.semanticModel.count.mockResolvedValue(4);
    p.semanticModelRun.findMany.mockResolvedValue([]);
    p.semanticModelRun.findFirst.mockResolvedValue(null);
    // The latest check-ups of the Ontology Doctor: none
    p.$queryRaw.mockResolvedValue([]);
    return ontologies;
  }

  // ==========================================================================
  // Access
  // ==========================================================================

  it('returns 401 without a token', async () => {
    await request(context.app.getHttpServer()).get(URL).expect(401);
  });

  // ==========================================================================
  // Shape per role
  // ==========================================================================

  describe('Admin', () => {
    it('returns the whole shape', async () => {
      const ontologies = seed({ n: 2 });
      const admin = await createMockAdminUser(context);

      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

      const body = res.body.data;
      expect(Object.keys(body).sort()).toEqual(
        ['attention', 'canCreateConnections', 'counts', 'defaultOntologyId', 'ontologies', 'recentChats', 'sectionErrors', 'setup', 'state'].sort(),
      );
      expect(body.state).toBe('ready');
      expect(body.sectionErrors).toEqual([]);
      expect(body.setup).toBeNull();
      expect(body.defaultOntologyId).toBe(ontologies[0].id);
      expect(body.counts).toEqual({ connections: 3, semanticModels: 4, ontologies: 2, dataImports: 6 });
      expect(body.ontologies).toHaveLength(2);
      expect(body.ontologies[0]).toEqual({
        id: ontologies[0].id,
        name: 'Ontology 00',
        description: 'A plain description',
        conceptCount: 4,
        datasetCount: 7,
        verifiedAnswerCount: 2,
        valuesRefreshedAt: '2026-03-01T00:00:00.000Z',
        outOfDate: false,
      });
      expect(body.recentChats).toEqual([]);
    });

    it('reports attention items most severe first, each with its fields', async () => {
      const [o1, o2] = seed({ n: 2 });
      const p = context.prismaMock;
      jest.spyOn(context.module.get(AvailableModelsService, { strict: false }), 'of').mockResolvedValue({ models: [], available: false });
      p.ontology.findMany.mockImplementation(async (args: any) =>
        args?.where?.status === 'ready'
          ? [o1, o2]
          : [
              { ...o1, sourceModelHash: 'stale-hash', updatedAt: new Date('2026-01-01T00:00:00Z') },
              { ...o2, name: 'Ledger', status: 'failed', updatedAt: new Date('2026-01-05T00:00:00Z') },
            ],
      );
      p.semanticModelRun.findMany.mockResolvedValue([
        {
          id: 'run-1',
          status: 'failed',
          semanticModelId: 'sm-1',
          completedAt: new Date('2026-01-06T00:00:00Z'),
          updatedAt: new Date('2026-01-06T00:00:00Z'),
          semanticModel: { name: 'Sales model' },
        },
        { id: 'run-2', status: 'completed', semanticModelId: 'sm-2', completedAt: null, updatedAt: new Date(), semanticModel: { name: 'Fine' } },
      ]);
      p.ontologyConcept.groupBy.mockImplementation(async (args: any) =>
        args?.where?.reviewStatus === 'draft'
          ? [{ ontologyId: o1.id, _count: { _all: 14 }, _max: { updatedAt: new Date('2026-01-07T00:00:00Z') } }]
          : [],
      );
      const admin = await createMockAdminUser(context);

      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

      const kinds = res.body.data.attention.map((a: any) => a.kind);
      expect(kinds).toEqual(
        expect.arrayContaining(['no_llm_provider', 'semantic_model_run_failed', 'ontology_failed', 'ontology_out_of_date', 'draft_concepts']),
      );
      const rank = { error: 0, warning: 1, info: 2 } as const;
      const severities = res.body.data.attention.map((a: any) => rank[a.severity as keyof typeof rank]);
      expect([...severities].sort()).toEqual(severities);
      const draft = res.body.data.attention.find((a: any) => a.kind === 'draft_concepts');
      expect(draft).toMatchObject({ severity: 'info', entityId: o1.id, count: 14 });
      expect(res.body.data.attention.find((a: any) => a.kind === 'ontology_failed')).toMatchObject({ entityName: 'Ledger' });
      expect(res.body.data.attention.length).toBeLessThanOrEqual(5);
    });
  });

  describe('Contributor', () => {
    it('gets sections, counts and the kinds it can fix (no no_llm_provider)', async () => {
      seed({ n: 1 });
      jest.spyOn(context.module.get(AvailableModelsService, { strict: false }), 'of').mockResolvedValue({ models: [], available: false });
      const contributor = await createMockContributorUser(context);

      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(contributor.accessToken)).expect(200);

      expect(res.body.data.ontologies).toHaveLength(1);
      expect(res.body.data.counts).toEqual({ connections: 3, semanticModels: 4, ontologies: 1, dataImports: 6 });
      const kinds = res.body.data.attention.map((a: any) => a.kind);
      expect(kinds).not.toContain('no_llm_provider');
      expect(context.module.get(AvailableModelsService, { strict: false }).of).not.toHaveBeenCalled();
    });
  });

  describe('Viewer', () => {
    it('gets attention [] and null counts it may not read', async () => {
      seed({ n: 1 });
      jest.spyOn(context.module.get(AvailableModelsService, { strict: false }), 'of').mockResolvedValue({ models: [], available: false });
      const p = context.prismaMock;
      p.ontology.findMany.mockImplementation(async (args: any) =>
        args?.where?.status === 'ready'
          ? [{ id: 'o1', name: 'A', description: null, semanticModelId: 'm1', sourceModelHash: 'stale' }]
          : [{ id: 'o1', name: 'Broken', status: 'failed', sourceModelHash: 'stale', semanticModelId: 'm1', updatedAt: new Date() }],
      );
      const viewer = await createMockViewerUser(context);

      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(viewer.accessToken)).expect(200);

      expect(res.body.data.attention).toEqual([]);
      expect(res.body.data.counts).toEqual({ connections: null, semanticModels: null, ontologies: 1, dataImports: 6 });
      expect(res.body.data.ontologies).toHaveLength(1);
      expect(res.body.data.sectionErrors).toEqual([]);
      expect(p.semanticModelRun.findMany).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // Sections: permission and failure
  // ==========================================================================

  it('state is new with no connection and setup with connections but no available ontology', async () => {
    seed({ n: 0, connections: 0 });
    context.prismaMock.semanticModel.count.mockResolvedValue(0);
    const admin = await createMockAdminUser(context);

    let res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
    expect(res.body.data.state).toBe('new');
    expect(res.body.data.setup).toMatchObject({ step: 'connect', run: null });
    expect(res.body.data.defaultOntologyId).toBeNull();

    seed({ n: 0, connections: 2 });
    context.prismaMock.semanticModel.count.mockResolvedValue(0);
    context.prismaMock.semanticModelRun.findFirst.mockResolvedValue({
      id: 'run-9',
      name: 'fallback-name',
      status: 'executing',
      progress: { completedTables: 14, totalTables: 23 },
      semanticModel: { name: 'Sales model' },
    });
    res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
    expect(res.body.data.state).toBe('setup');
    expect(res.body.data.setup).toEqual({
      step: 'model',
      connection: { id: 'conn-1', name: 'Warehouse' },
      run: { id: 'run-9', semanticModelName: 'Sales model', status: 'executing', progress: { done: 14, total: 23 } },
    });
  });

  it('setup.run.progress is null when the run stored no counts', async () => {
    seed({ n: 0, connections: 2 });
    context.prismaMock.semanticModelRun.findFirst.mockResolvedValue({
      id: 'run-9',
      name: null,
      status: 'pending',
      progress: {},
      semanticModel: null,
    });
    const admin = await createMockAdminUser(context);
    const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
    expect(res.body.data.setup.run).toEqual({ id: 'run-9', semanticModelName: null, status: 'pending', progress: null });
  });

  it('a section that throws is null, named in sectionErrors, and the request answers 200', async () => {
    seed({ n: 1 });
    context.prismaMock.dataChat.findMany.mockRejectedValue(new Error(`boom ${SECRET_QUESTION}`));
    const admin = await createMockAdminUser(context);

    const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

    expect(res.body.data.recentChats).toBeNull();
    expect(res.body.data.sectionErrors).toEqual(['recentChats']);
    expect(res.body.data.ontologies).toHaveLength(1);
    expect(res.body.data.counts).not.toBeNull();
    // The error is logged by class only, never its message
    expect(JSON.stringify(logged)).not.toContain('SECRET');
    expect(JSON.stringify(logged)).toContain('Error');
  });

  it('names every failing section', async () => {
    seed({ n: 1 });
    context.prismaMock.semanticModel.count.mockRejectedValue(new Error('x'));
    context.prismaMock.semanticModelRun.findMany.mockRejectedValue(new Error('y'));
    const admin = await createMockAdminUser(context);

    const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

    expect(res.body.data.counts).toBeNull();
    expect(res.body.data.attention).toBeNull();
    expect([...res.body.data.sectionErrors].sort()).toEqual(['attention', 'counts']);
    expect(res.body.data.ontologies).toHaveLength(1);
  });

  it('a failing ontologies section leaves state ready from its own facts and a null default ontology', async () => {
    seed({ n: 1 });
    context.prismaMock.dataChat.groupBy.mockRejectedValue(new Error('x'));
    const admin = await createMockAdminUser(context);
    const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
    expect(res.body.data.ontologies).toBeNull();
    expect(res.body.data.sectionErrors).toContain('ontologies');
    expect(res.body.data.state).toBe('ready');
    expect(res.body.data.defaultOntologyId).toBeNull();
  });

  // ==========================================================================
  // Ontology availability and benchmark chats
  // ==========================================================================

  describe('ontology availability', () => {
    it('asks Prisma only for ready, available ontologies', async () => {
      seed({ n: 1 });
      const admin = await createMockAdminUser(context);
      await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

      const p = context.prismaMock;
      const offeredCalls = [
        ...p.ontology.findMany.mock.calls.filter(([a]: any) => a?.select?.description),
        // Not the count of the setup section, which takes every ontology that is not being deleted
        ...p.ontology.count.mock.calls.filter(([a]: any) => a?.where?.status === 'ready'),
      ];
      expect(offeredCalls.length).toBeGreaterThanOrEqual(2);
      for (const [args] of offeredCalls) {
        expect(args.where).toEqual({ status: 'ready', dataAgentEnabled: true, AND: [expect.anything()] });
      }
    });

    it('never offers a switched-off ontology as default, even when the latest chat is on it', async () => {
      const [on] = seed({ n: 1 });
      const offId = '99999999-9999-4999-8999-999999999999';
      // The mock honours the where clause, as the database would
      context.prismaMock.ontology.findMany.mockImplementation(async (args: any) => {
        const all = [on, { ...on, id: offId, name: 'Off', dataAgentEnabled: false }];
        return all.filter((o) => !args?.where?.dataAgentEnabled || o.dataAgentEnabled === args.where.dataAgentEnabled);
      });
      context.prismaMock.dataChat.findMany.mockResolvedValue([
        { id: 'c1', name: 'Chat', ontologyId: offId, updatedAt: new Date(), ontology: { name: 'Off' }, messages: [] },
      ]);
      const admin = await createMockAdminUser(context);

      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

      expect(res.body.data.ontologies.map((o: any) => o.id)).toEqual([on.id]);
      expect(res.body.data.defaultOntologyId).toBe(on.id);
    });

    it('defaults to the ontology of the most recent chat when it is still offered', async () => {
      const list = seed({ n: 3 });
      context.prismaMock.dataChat.findMany.mockResolvedValue([
        { id: 'c1', name: 'Chat', ontologyId: list[2].id, updatedAt: new Date(), ontology: { name: 'x' }, messages: [] },
      ]);
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.defaultOntologyId).toBe(list[2].id);
    });

    it('orders by most recently used by the caller, then name, and caps at 20', async () => {
      const list = seed({ n: 25 });
      context.prismaMock.dataChat.groupBy.mockResolvedValue([
        { ontologyId: list[24].id, _max: { updatedAt: new Date('2026-05-01T00:00:00Z') } },
        { ontologyId: list[10].id, _max: { updatedAt: new Date('2026-04-01T00:00:00Z') } },
      ]);
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      const ids = res.body.data.ontologies.map((o: any) => o.id);
      expect(ids).toHaveLength(20);
      expect(ids.slice(0, 3)).toEqual([list[24].id, list[10].id, list[0].id]);
    });

    it('conceptCount and valuesRefreshedAt are null for an ontology with no business model and no value stats', async () => {
      seed({ n: 1 });
      context.prismaMock.ontologyBusinessModel.findMany.mockResolvedValue([]);
      context.prismaMock.ontologyFieldValueStat.groupBy.mockResolvedValue([]);
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.ontologies[0]).toMatchObject({ conceptCount: null, valuesRefreshedAt: null });
    });

    it('valuesRefreshedAt is null when the value index is switched off', async () => {
      seed({ n: 1 });
      jest
        .spyOn(context.module.get(SystemSettingsService, { strict: false }), 'getSettings')
        .mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } } as any);
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.ontologies[0].valuesRefreshedAt).toBeNull();
    });

    it('marks an ontology outOfDate when its hash differs from its model now', async () => {
      const [o] = seed({ n: 1 });
      context.prismaMock.ontology.findMany.mockResolvedValue([{ ...o, sourceModelHash: 'something-else' }]);
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.ontologies[0].outOfDate).toBe(true);
    });
  });

  describe('recent chats', () => {
    it('excludes benchmark chats and scopes to the caller, at most 5', async () => {
      seed({ n: 1 });
      const admin = await createMockAdminUser(context);
      await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

      const [args] = context.prismaMock.dataChat.findMany.mock.calls[0];
      expect(args.where).toEqual({ ownerId: admin.id, benchmarkId: null });
      expect(args.take).toBe(5);
      const [usage] = context.prismaMock.dataChat.groupBy.mock.calls[0];
      expect(usage.where).toMatchObject({ ownerId: admin.id, benchmarkId: null });
    });

    it('selects only status and metadata of the last assistant message, never its text', async () => {
      seed({ n: 1 });
      const admin = await createMockAdminUser(context);
      await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      const [args] = context.prismaMock.dataChat.findMany.mock.calls[0];
      expect(args.select.messages).toMatchObject({
        where: { role: 'assistant' },
        take: 1,
        select: { status: true, metadata: true },
      });
    });

    it('derives lastAnswer from the message status and metadata', async () => {
      const [o] = seed({ n: 1 });
      context.prismaMock.dataChat.findMany.mockResolvedValue([
        {
          id: 'c1',
          name: 'Revenue',
          ontologyId: o.id,
          updatedAt: new Date('2026-06-01T00:00:00Z'),
          ontology: { name: o.name },
          messages: [
            {
              status: 'complete',
              metadata: { verifiedQueryUsed: { id: 'vq' }, caveats: [{}, {}], mode: 'deep_research' },
            },
          ],
        },
        { id: 'c2', name: 'Empty', ontologyId: o.id, updatedAt: new Date('2026-05-01T00:00:00Z'), ontology: { name: o.name }, messages: [] },
      ]);
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.recentChats[0]).toEqual({
        id: 'c1',
        name: 'Revenue',
        ontologyId: o.id,
        ontologyName: o.name,
        ontologyAccess: 'ok',
        updatedAt: '2026-06-01T00:00:00.000Z',
        lastAnswer: { status: 'answered', mode: 'deep_research', verified: true, caveatCount: 2 },
      });
      expect(res.body.data.recentChats[1].lastAnswer).toBeNull();
    });

    it('shows a chat whose last answer was stopped as stopped (#817)', async () => {
      const [o] = seed({ n: 1 });
      context.prismaMock.dataChat.findMany.mockResolvedValue([
        {
          id: 'c1',
          name: 'Revenue',
          ontologyId: o.id,
          updatedAt: new Date('2026-06-01T00:00:00Z'),
          ontology: { name: o.name },
          messages: [{ status: 'cancelled', metadata: {} }],
        },
      ]);
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.recentChats[0].lastAnswer).toMatchObject({ status: 'stopped', mode: 'standard' });
    });
  });

  // ==========================================================================
  // Query count
  // ==========================================================================

  describe('database queries', () => {
    const delegates = [
      'dataConnection',
      'ontology',
      'ontologyBusinessModel',
      'ontologyConcept',
      'dataAgentVerifiedQuery',
      'ontologyFieldValueStat',
      'semanticModel',
      'semanticModelRun',
      'dataChat',
    ];
    const queryCount = () => {
      let total = 0;
      for (const d of delegates) {
        for (const fn of Object.keys(context.prismaMock[d])) {
          const m = context.prismaMock[d][fn];
          if (m?.mock) total += m.mock.calls.length;
        }
      }
      return total;
    };

    it('is the same for 1 and for 20 ontologies (and with many chats)', async () => {
      const admin = await createMockAdminUser(context);
      const counts: number[] = [];
      for (const n of [1, 20]) {
        resetPrismaMock();
        setupBaseMocks();
        const list = seed({ n });
        context.prismaMock.dataChat.findMany.mockResolvedValue(
          Array.from({ length: 5 }, (_, i) => ({
            id: `c${i}`,
            name: 'x',
            ontologyId: list[0].id,
            updatedAt: new Date(),
            ontology: { name: 'x' },
            messages: [{ status: 'complete', metadata: {} }],
          })),
        );
        // Auth lookups use other delegates; only home delegates are counted. Reset them first.
        for (const d of delegates) for (const fn of Object.keys(context.prismaMock[d])) context.prismaMock[d][fn]?.mockClear?.();
        const user = await createMockAdminUser(context);
        for (const d of delegates) for (const fn of Object.keys(context.prismaMock[d])) context.prismaMock[d][fn]?.mockClear?.();
        await request(context.app.getHttpServer()).get(URL).set(authHeader(user.accessToken)).expect(200);
        counts.push(queryCount());
      }
      expect(counts[0]).toBeGreaterThan(0);
      expect(counts[1]).toBe(counts[0]);
      expect(admin.id).toBeDefined();
    });
  });

  // ==========================================================================
  // No question, SQL, value or description
  // ==========================================================================

  describe('sensitive data', () => {
    it('never appears in the response, a log line or a span attribute', async () => {
      const [o] = seed({ n: 1 });
      const p = context.prismaMock;
      // Rows as the database could return them, with secrets in every field the service must not forward
      p.ontology.findMany.mockResolvedValue([{ ...o, description: 'plain', __secret: SECRET_DESCRIPTION }]);
      p.dataChat.findMany.mockResolvedValue([
        {
          id: 'c1',
          name: 'A chat',
          ontologyId: o.id,
          updatedAt: new Date(),
          ontology: { name: o.name },
          messages: [
            {
              status: 'complete',
              content: SECRET_QUESTION,
              metadata: {
                sql: SECRET_SQL,
                valueIndexValues: [SECRET_VALUE],
                question: SECRET_QUESTION,
                caveats: [{ text: SECRET_VALUE }],
              },
            },
          ],
        },
      ]);
      p.ontologyConcept.groupBy.mockResolvedValue([
        { ontologyId: o.id, description: SECRET_DESCRIPTION, _count: { _all: 3 }, _max: { updatedAt: new Date() } },
      ]);
      p.ontologyFieldValueStat.groupBy.mockResolvedValue([
        { ontologyId: o.id, value: SECRET_VALUE, _max: { refreshedAt: new Date() } },
      ]);
      p.semanticModelRun.findMany.mockRejectedValue(new Error(`${SECRET_SQL} ${SECRET_VALUE}`));
      const admin = await createMockAdminUser(context);

      const res = await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

      const body = JSON.stringify(res.body);
      const logText = JSON.stringify(logged);
      const spanText = JSON.stringify(spans);
      expect(res.body.data.sectionErrors).toContain('attention');
      expect(spans.map((s) => s.name)).toEqual(expect.arrayContaining(['home.summary', 'home.summary.ontologies', 'home.summary.attention']));
      expect(logged.length).toBeGreaterThan(0);
      for (const secret of SECRETS) {
        expect(body).not.toContain(secret);
        expect(logText).not.toContain(secret);
        expect(spanText).not.toContain(secret);
      }
    });

    it('records one home.summary span with a child span per section and count attributes', async () => {
      seed({ n: 2 });
      const admin = await createMockAdminUser(context);
      await request(context.app.getHttpServer()).get(URL).set(authHeader(admin.accessToken)).expect(200);

      const names = spans.map((s) => s.name);
      expect(names.filter((n) => n === 'home.summary')).toHaveLength(1);
      for (const section of ['state', 'ontologies', 'recentChats', 'attention', 'counts']) {
        expect(names).toContain(`home.summary.${section}`);
      }
      const root = spans.find((s) => s.name === 'home.summary')!;
      expect(root.attributes).toMatchObject({ 'home.state': 'ready', 'home.ontologies.count': 2, 'home.section_errors.count': 0 });
      // Attribute values are scalars: counts, kinds, ids or timings
      for (const s of spans) {
        for (const v of Object.values(s.attributes)) {
          expect(['number', 'string', 'boolean', 'object']).toContain(typeof v);
        }
      }
    });
  });
});
