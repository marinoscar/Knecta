/** OB.4 (#694): the five steps of a build, how each one can end, and what a reader sees meanwhile. */
import { Logger, UnprocessableEntityException } from '@nestjs/common';
import { toBuildView, type BuildStatus, type BuildStep } from './build/build-steps';
import { OntologyBuildService } from './build/ontology-build.service';
import type { ProjectionHooks } from './business/business-projection.service';
import { OntologiesService } from './ontologies.service';

const ID = 'ont-1';
const USER = 'user-1';
const SECRET = 'Salario de Valentina Ortiz';
const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a', description: SECRET }] }] };
const embedded = (total: number, over: object = {}) => ({ total, stored: total, failed: 0, noProvider: false, errorCode: null, ...over });
const NO_PROVIDER = { total: 9, stored: 0, failed: 0, noProvider: true, errorCode: null };
const neoError = (code: string) => Object.assign(new Error(SECRET), { code });

type Seen = { ontology: string; build: BuildStatus; steps: BuildStep[] };

/** The two tables behind one Prisma, with a transaction that writes both or neither. */
function setup() {
  const row: any = {};
  const buildRow: any = {};
  /** What a reader sees after each committed write. */
  const seen: Seen[] = [];
  const commit = () => seen.push({ ontology: row.status, build: buildRow.status, steps: buildRow.steps ?? [] });
  /** Like a PrismaPromise: runs when awaited, or inside $transaction. */
  const lazy = (work: () => any, single = true) => ({
    run: work,
    then: (ok: any, no: any) =>
      Promise.resolve()
        .then(work)
        .then((r) => (single && commit(), r))
        .then(ok, no),
  });
  const failBuildWrite = jest.fn<Error | undefined, [any]>(() => undefined);
  const prisma: any = {
    ontology: {
      create: jest.fn(async ({ data }: any) => ({ ...Object.assign(row, { id: ID, nodeCount: 0 }, data) })),
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(({ data }: any) => lazy(() => ({ ...Object.assign(row, data) }))),
      updateMany: jest.fn(async ({ data }: any) => (Object.assign(row, data), { count: 1 })),
    },
    ontologyBuild: {
      upsert: jest.fn(({ update }: any) =>
        lazy(() => {
          const error = failBuildWrite(update);
          if (error) throw error;
          Object.assign(buildRow, JSON.parse(JSON.stringify(update)));
        }),
      ),
    },
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (statements: any[]) => {
      const before = [{ ...row }, { ...buildRow }];
      try {
        const results = statements.map((s) => s.run());
        commit();
        return results;
      } catch (error) {
        Object.assign(row, before[0]);
        Object.assign(buildRow, before[1]);
        throw error;
      }
    }),
  };
  const neo = {
    deleteGraph: jest.fn().mockResolvedValue(undefined),
    loadGraph: jest.fn(async (_id: string, _model: any, o: any) => {
      o.onProgress(10, 30);
      o.onProgress(30, 30);
      return { nodeCount: 30, relationshipCount: 20 };
    }),
    embedGraph: jest.fn(async (_id: string, _model: any, o: any): Promise<any> => {
      o.onProgress(0, 29);
      o.onProgress(29, 29);
      return embedded(29);
    }),
  };
  const seeder = {
    seedAtCreation: jest.fn(async (): Promise<any> => ({ status: 'seeded', conceptCount: 12 })),
    afterRebuild: jest.fn(async (): Promise<any> => ({ checked: true, concepts: 12, mappings: 3, gaps: [] })),
  };
  const projection = {
    refresh: jest.fn(async (_id: string, _names: undefined, hooks: ProjectionHooks): Promise<any> => {
      hooks.onProjectProgress!(12, 12);
      hooks.onProjected!();
      hooks.onEmbedProgress!(0, 40);
      hooks.onEmbedProgress!(40, 40);
      return { embedding: embedded(40) };
    }),
  };
  const valueIndex = { scheduleRefresh: jest.fn().mockResolvedValue(undefined) };
  const events = { emit: jest.fn() };
  const service = new OntologiesService(
    prisma,
    neo as any,
    { invalidate: jest.fn() } as any,
    undefined,
    valueIndex as any,
    undefined,
    seeder as any,
    projection as any,
    events as any,
    new OntologyBuildService(prisma),
  );
  const create = () => service.create({ name: 'Nómina', semanticModelId: 'sm-1' } as any, USER) as Promise<any>;
  const rebuild = async () => {
    Object.assign(row, { id: ID, name: 'Nómina', semanticModelId: 'sm-1', status: 'ready' });
    return (await service.rebuild(ID, USER)) as any;
  };
  const audit = () => prisma.auditEvent.create.mock.calls.map((c: any) => c[0].data);
  const states = () => buildRow.steps.map((s: BuildStep) => s.state);
  return { prisma, row, buildRow, seen, neo, seeder, projection, valueIndex, events, create, rebuild, audit, states, failBuildWrite, service };
}

describe('OntologiesService: the steps of a build', () => {
  let logs: jest.SpyInstance[];
  beforeEach(() => {
    logs = (['log', 'warn', 'error'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
  });
  afterEach(() => jest.restoreAllMocks());

  it('create: all five done, the counts are real, and it answers with the build', async () => {
    const t = setup();
    const result = await t.create();

    expect(result).toMatchObject({ status: 'ready', nodeCount: 30, build: { kind: 'create', status: 'completed', percent: 100 } });
    expect(t.buildRow).toMatchObject({ status: 'completed', startedByUserId: USER, finishedAt: expect.any(String) });
    expect(t.buildRow.steps.map((s: BuildStep) => [s.key, s.state, s.done, s.total])).toEqual([
      ['load_graph', 'done', 30, 30],
      ['embed_graph', 'done', 29, 29],
      ['seed_concepts', 'done', 12, 12],
      ['project_concepts', 'done', 12, 12],
      ['embed_concepts', 'done', 40, 40],
    ]);
    expect(t.audit()).toEqual([
      expect.objectContaining({
        action: 'ontology.created',
        meta: expect.objectContaining({ status: 'ready', buildStatus: 'completed', failedStep: null, failedStepCode: null }),
      }),
    ]);
  });

  it.each(['create', 'rebuild'] as const)('%s: creating during every step, ready together with the end, and the percentage never goes down', async (kind) => {
    const t = setup();
    await t[kind]();

    const during = t.seen.filter((s) => s.build === 'running');
    expect(new Set(during.map((s) => s.ontology))).toEqual(new Set(['creating']));
    for (const key of ['seed_concepts', 'project_concepts', 'embed_concepts']) {
      expect(during.some((s) => s.steps.some((step) => step.key === key && step.state === 'running'))).toBe(true);
    }
    expect(t.seen.at(-1)).toMatchObject({ ontology: 'ready', build: 'completed' });

    const percents = t.seen.map((s) => toBuildView({ kind, status: s.build, steps: s.steps, startedAt: new Date(), finishedAt: null })!.percent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.filter((p) => p === 100)).toHaveLength(1);
  });

  it('rebuild: replaces the graph, checks the concepts, and announces once after ready', async () => {
    const t = setup();
    t.events.emit.mockImplementation(() => expect(t.row.status).toBe('ready'));
    t.valueIndex.scheduleRefresh.mockImplementation(async () => expect(t.row.status).toBe('ready'));

    const result = await t.rebuild();

    expect(result).toMatchObject({ status: 'ready', build: { kind: 'rebuild', status: 'completed' }, business: { checked: true, concepts: 12 } });
    expect(t.neo.deleteGraph.mock.invocationCallOrder[0]).toBeLessThan(t.neo.loadGraph.mock.invocationCallOrder[0]);
    expect(t.seeder.seedAtCreation).not.toHaveBeenCalled();
    expect(t.events.emit).toHaveBeenCalledTimes(1);
    expect(t.valueIndex.scheduleRefresh).toHaveBeenCalledTimes(1);
    expect(t.audit()).toEqual([expect.objectContaining({ action: 'ontology.rebuilt', meta: expect.objectContaining({ buildStatus: 'completed' }) })]);
  });

  const refreshFails = (error: Error, projected: boolean) => async (_id: string, _names: undefined, hooks: ProjectionHooks) => {
    if (projected) hooks.onProjected!();
    throw error;
  };
  type Setup = ReturnType<typeof setup>;
  const failures: Array<[string, string, string, string[], (t: Setup) => void]> = [
    ['load_graph', 'failed', 'graph_out_of_memory', ['failed', 'waiting', 'waiting', 'waiting', 'waiting'],
      (t) => t.neo.loadGraph.mockRejectedValue(neoError('Neo.TransientError.General.MemoryPoolOutOfMemoryError'))],
    ['embed_graph', 'partial', 'timeout', ['done', 'failed', 'done', 'done', 'done'],
      (t) => t.neo.embedGraph.mockResolvedValue(embedded(29, { stored: 5, failed: 24, errorCode: 'timeout' }))],
    ['embed_graph', 'partial', 'embedding_failed', ['done', 'failed', 'done', 'done', 'done'],
      (t) => t.neo.embedGraph.mockRejectedValue(new Error(SECRET))],
    ['seed_concepts', 'partial', 'invalid_model', ['done', 'done', 'failed', 'waiting', 'waiting'],
      (t) => {
        t.seeder.seedAtCreation.mockResolvedValue({ status: 'failed', conceptCount: 0, errorCode: 'invalid_model', reason: SECRET });
        t.seeder.afterRebuild.mockResolvedValue({ checked: false, concepts: 0, mappings: 0, gaps: [], errorCode: 'invalid_model' });
      }],
    ['seed_concepts', 'partial', 'invalid_model', ['done', 'done', 'failed', 'waiting', 'waiting'],
      (t) => {
        t.seeder.seedAtCreation.mockRejectedValue(new UnprocessableEntityException(SECRET));
        t.seeder.afterRebuild.mockRejectedValue(new UnprocessableEntityException(SECRET));
      }],
    ['project_concepts', 'partial', 'graph_unavailable', ['done', 'done', 'done', 'failed', 'waiting'],
      (t) => t.projection.refresh.mockImplementation(refreshFails(neoError('ServiceUnavailable'), false))],
    ['embed_concepts', 'partial', 'embedding_failed', ['done', 'done', 'done', 'done', 'failed'],
      (t) =>
        t.projection.refresh.mockImplementation(async (_id, _names, hooks) => {
          hooks.onProjected!();
          hooks.onEmbedProgress!(0, 40);
          return { embedding: embedded(40, { stored: 30, failed: 10, errorCode: 'embedding_failed' }) };
        })],
    ['embed_concepts', 'partial', 'embedding_failed', ['done', 'done', 'done', 'done', 'failed'],
      (t) => t.projection.refresh.mockImplementation(refreshFails(new Error(SECRET), true))],
  ];

  describe.each(['create', 'rebuild'] as const)('%s', (kind) => {
    it.each(failures)('a failed %s ends the build %s with %s', async (step, status, code, states, fail) => {
      const t = setup();
      fail(t);
      const result = await t[kind]();

      const ready = status === 'partial';
      expect(t.row.status).toBe(ready ? 'ready' : 'failed');
      expect(t.buildRow.status).toBe(status);
      expect(t.states()).toEqual(states);
      expect(result.build).toMatchObject({ status, steps: expect.arrayContaining([expect.objectContaining({ key: step, state: 'failed', errorCode: code })]) });
      expect(result.build.percent).toBeLessThan(100);
      expect(t.audit()[0].meta).toMatchObject({ buildStatus: status, failedStep: step, failedStepCode: code });
      expect(t.valueIndex.scheduleRefresh).toHaveBeenCalledTimes(ready ? 1 : 0);
      expect(t.events.emit).toHaveBeenCalledTimes(ready && kind === 'rebuild' ? 1 : 0);

      // No description or provider message in the build, the logs or the audit.
      const written = JSON.stringify([t.prisma.ontologyBuild.upsert.mock.calls, t.audit(), logs.map((l) => l.mock.calls.map((c) => c.map((x: any) => x?.message ?? x)))]);
      expect(written).not.toContain(SECRET);
    });
  });

  it('no embedding provider: both embedding steps are skipped and the build is completed', async () => {
    const t = setup();
    t.neo.embedGraph.mockResolvedValue(NO_PROVIDER);
    t.projection.refresh.mockImplementation(async (_id, _names, hooks) => {
      hooks.onProjected!();
      return { embedding: { ...NO_PROVIDER, total: 0 } };
    });
    await t.create();
    expect(t.buildRow.status).toBe('completed');
    expect(t.buildRow.steps.map((s: BuildStep) => s.errorCode)).toEqual([null, 'no_embedding_provider', null, null, 'no_embedding_provider']);
  });

  it('a model without datasets skips the last three steps', async () => {
    const t = setup();
    t.seeder.seedAtCreation.mockResolvedValue({ status: 'skipped', conceptCount: 0, reason: 'no_datasets' });
    await t.create();
    expect(t.states()).toEqual(['done', 'done', 'skipped', 'skipped', 'skipped']);
    expect(t.buildRow).toMatchObject({ status: 'completed' });
    expect(t.projection.refresh).not.toHaveBeenCalled();
  });

  it('progress that cannot be written does not fail the build; the status is then written alone', async () => {
    const t = setup();
    t.failBuildWrite.mockReturnValue(new Error(SECRET));
    await expect(t.create()).resolves.toMatchObject({ status: 'ready', build: { status: 'completed' } });
    expect(t.row.status).toBe('ready');
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(SECRET);
  });

  it('createInBackground answers with the build that has just started', async () => {
    const t = setup();
    const answer = await t.service.createInBackground({ name: 'Nómina', semanticModelId: 'sm-1' } as any, USER);
    expect(answer).toMatchObject({ status: 'creating', build: { kind: 'create', status: 'running', percent: 0, stepIndex: 1, stepCount: 5 } });
    while ((t.service as any).runningBuilds.size > 0) await new Promise((r) => setImmediate(r));
    expect(t.row.status).toBe('ready');
  });
});
