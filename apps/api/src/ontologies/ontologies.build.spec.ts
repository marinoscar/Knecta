/** OB.4 (#694) and OB.6 (#696): the five steps of a build, how each one can end, what a reader sees meanwhile, and the retry. */
import { capReached } from '../../test/helpers/budget-gate';
import { Logger, UnprocessableEntityException } from '@nestjs/common';
import { initialSteps, toBuildView, type BuildStatus, type BuildStep } from './build/build-steps';
import { OntologyBuildService } from './build/ontology-build.service';
import { embeddingOutcome } from './build/embedding-outcome';
import type { ProjectionHooks } from './business/business-projection.service';
import { OntologiesService } from './ontologies.service';
import { NeoOntologyService } from './neo-ontology.service';
import { setAiBudgetGate, startAiUsage } from '../ai-usage/ai-usage-context';
import { embedInBatches } from '../embedding/embed-in-batches';
import { recordingEmbeddings } from '../../test/helpers/recording-embeddings';
import { setDatasetQuery } from '../semantic-models/sources/dataset-source';
import { fakeGraphStore } from '../../test/helpers/neo-graph-load.fake';
import { GraphBusyTimeoutError } from './build/graph-fence';
import { fakeGraphFence } from '../../test/helpers/graph-fence';
import { openAccess } from '../../test/helpers/open-access';

const ID = 'ont-1';
const USER = 'user-1';
const SECRET = 'Salario de Valentina Ortiz';
const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a', description: SECRET }] }] };
const embedded = (total: number, over: object = {}) => ({ total, stored: total, failed: 0, noProvider: false, errorCode: null, ...over });
const NO_PROVIDER = { total: 9, stored: 0, failed: 0, noProvider: true, errorCode: null };
const neoError = (code: string) => Object.assign(new Error(SECRET), { code });

type Seen = { ontology: string; build: BuildStatus; steps: BuildStep[] };

/** The two tables behind one Prisma, with transactions that write both or neither. */
function setup() {
  const row: any = {};
  const buildRow: any = {};
  /** What a reader sees after each committed write. */
  const seen: Seen[] = [];
  const db = { inTransaction: false, gone: false };
  const commit = () => {
    if (!db.inTransaction) seen.push({ ontology: row.status, build: buildRow.status, steps: buildRow.steps ?? [] });
  };
  /** Called with the data of every write to the build row; what it returns fails the write. */
  const failBuildWrite = jest.fn<Error | undefined, [any]>(() => undefined);
  const matches = (stored: any, where: any) =>
    ['status', 'claimToken'].every((key) => where[key] === undefined || where[key] === stored[key]);
  const writeBuild = (data: any) => {
    const error = failBuildWrite(data);
    if (error) throw error;
    Object.assign(buildRow, JSON.parse(JSON.stringify(data)));
    commit();
  };
  const prisma: any = {
    ontology: {
      create: jest.fn(async ({ data: { build, ...data } }: any) => {
        Object.assign(row, { id: ID, nodeCount: 0 }, data);
        writeBuild(build.create);
        return { ...row };
      }),
      findUnique: jest.fn(async () => (db.gone ? null : { ...row, build: buildRow.status ? { ...buildRow } : null })),
      update: jest.fn(async ({ data }: any) => (Object.assign(row, data), commit(), { ...row })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(row, where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
    ontologyBuild: {
      upsert: jest.fn(async ({ update }: any) => writeBuild(update)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (db.gone || !matches(buildRow, where)) return { count: 0 };
        writeBuild(data);
        return { count: 1 };
      }),
    },
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn(async () => []),
    $queryRaw: jest.fn(async () => [{ status: 'ready' }]),
    $transaction: jest.fn(async (work: any): Promise<any> => {
      const before = [{ ...row }, { ...buildRow }];
      db.inTransaction = true;
      try {
        return await work(prisma);
      } catch (error) {
        Object.assign(row, before[0]);
        Object.assign(buildRow, before[1]);
        throw error;
      } finally {
        db.inTransaction = false;
        commit();
      }
    }),
  };
  /** Another process ended the build, or took it: its token is gone. */
  const takeAway = (status = 'failed') => {
    Object.assign(buildRow, { status: 'failed', claimToken: null });
    row.status = status;
  };
  const neo = {
    fence: fakeGraphFence(),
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
  const verifiedQueries = {
    revalidateForOntology: jest.fn(async (): Promise<any> => ({ checked: 4, disabled: [{ id: 'vq-2', question: SECRET, error: SECRET }] })),
  };
  const grounding = { invalidate: jest.fn() };
  const joinPaths = { invalidate: jest.fn() };
  const valueIndex = { scheduleRefresh: jest.fn().mockResolvedValue(undefined) };
  const events = { emit: jest.fn() };
  const service = new OntologiesService(
    prisma,
    neo as any,
    joinPaths as any,
    grounding as any,
    valueIndex as any,
    verifiedQueries as any,
    seeder as any,
    projection as any,
    events as any,
    new OntologyBuildService(prisma),
  );
  Object.assign(service, { access: openAccess(prisma) });
  const create = () => service.create({ name: 'Nómina', semanticModelId: 'sm-1' } as any, { id: USER, roles: [] }) as Promise<any>;
  /** An ontology as an earlier build left it. */
  const stored = (status: string, build?: { status: string; steps: BuildStep[]; kind?: string; report?: unknown }) => {
    Object.assign(row, { id: ID, name: 'Nómina', semanticModelId: 'sm-1', status });
    if (build) Object.assign(buildRow, { kind: 'create', report: null, ...build });
  };
  const idle = async () => {
    while ((service as any).runningBuilds.size > 0) await new Promise((r) => setImmediate(r));
  };
  const rebuild = async () => {
    stored('ready');
    return (await service.rebuild(ID, USER)) as any;
  };
  const audit = () => prisma.auditEvent.create.mock.calls.map((c: any) => c[0].data);
  const states = () => buildRow.steps.map((s: BuildStep) => s.state);
  return { prisma, db, row, buildRow, takeAway, seen, neo, seeder, projection, verifiedQueries, grounding, joinPaths, valueIndex, events, stored, idle, create, rebuild, audit, states, failBuildWrite, service };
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
    // Part of the job of its caller (#830); one of its own names the person
    expect(t.buildRow).toMatchObject({ status: 'completed', startedByUserId: null, finishedAt: expect.any(String) });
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

    expect(result).toMatchObject({ status: 'ready', build: { kind: 'rebuild', status: 'completed' } });
    expect(result).not.toHaveProperty('business');
    expect(result).not.toHaveProperty('verifiedQueries');
    expect(t.verifiedQueries.revalidateForOntology).toHaveBeenCalledTimes(1);
    expect(t.joinPaths.invalidate).toHaveBeenCalledTimes(1);
    expect(t.grounding.invalidate).toHaveBeenCalledTimes(1);
    expect(t.neo.deleteGraph.mock.invocationCallOrder[0]).toBeLessThan(t.neo.loadGraph.mock.invocationCallOrder[0]);
    expect(t.seeder.seedAtCreation).not.toHaveBeenCalled();
    expect(t.events.emit).toHaveBeenCalledTimes(1);
    expect(t.valueIndex.scheduleRefresh).toHaveBeenCalledTimes(1);
    expect(t.audit()).toEqual([expect.objectContaining({ action: 'ontology.rebuilt', meta: expect.objectContaining({ buildStatus: 'completed' }) })]);
  });

  describe('usage of the embedding calls (#990)', () => {
    /** Both steps that embed make one real call each. */
    const embedding = () => {
      const t = setup();
      const { embeddings, rows } = recordingEmbeddings();
      const embed = () =>
        embedInBatches({ provider: embeddings.getProvider(), items: ['a'], textOf: (x) => x, batchSize: 1, storeBatch: async () => undefined });
      t.neo.embedGraph.mockImplementation(async () => (await embed(), embedded(1)));
      t.projection.refresh.mockImplementation(async (_id, _names, hooks) => {
        hooks.onProjected!();
        await embed();
        return { embedding: embedded(1) };
      });
      return { t, rows };
    };
    const theirs = { kind: 'embedding', userId: USER, feature: 'ontology_build', sourceType: 'ontology_build', sourceId: ID, countsTowardCap: true };
    const failedStep = initialSteps().map((s, i): BuildStep => ({ ...s, state: i === 0 ? 'done' : i === 1 ? 'failed' : 'waiting' }));

    it.each<[string, (t: Setup) => Promise<unknown>]>([
      ['a creation', (t) => t.service.createInBackground({ name: 'Nómina', semanticModelId: 'sm-1' } as any, { id: USER, roles: [] })],
      ['a rebuild', (t) => (t.stored('ready'), t.service.rebuildInBackground(ID, USER))],
      ['a retry', (t) => (t.stored('ready', { status: 'partial', steps: failedStep }), t.service.retryBuild(ID, USER))],
    ])('%s belongs to the person who started it, whatever the request ran as', async (_name, start) => {
      const { t, rows } = embedding();
      await startAiUsage({ userId: 'someone-else', feature: 'business_search' }, () => start(t));
      await t.idle();
      expect(t.buildRow.status).toBe('completed');
      expect(rows).toEqual([expect.objectContaining(theirs), expect.objectContaining(theirs)]);
    });

    it.each(['create', 'rebuild'] as const)('%s with a wait, as part of a benchmark, is benchmark work', async (kind) => {
      const { t, rows } = embedding();
      await startAiUsage({ userId: USER, feature: 'benchmarks', countsTowardCap: false }, () => t[kind]());
      expect(rows.map((r) => [r.feature, r.countsTowardCap])).toEqual([['benchmarks', false], ['benchmarks', false]]);
    });
  });

  describe('at the daily cap of the person (#991)', () => {
    afterEach(() => setAiBudgetGate(null));
    const failed = initialSteps().map((s, i): BuildStep => ({ ...s, state: i === 0 ? 'done' : i === 1 ? 'failed' : 'waiting' }));
    const refused = { status: 429, response: { code: 'TOKEN_BUDGET_EXCEEDED' } };

    it.each<[string, (t: Setup) => Promise<unknown>]>([
      ['a creation', (t) => t.service.createInBackground({ name: 'Nómina', semanticModelId: 'sm-1' } as any, { id: USER, roles: [] })],
      ['a rebuild', (t) => t.service.rebuildInBackground(ID, USER)],
      ['a retry', (t) => t.service.retryBuild(ID, USER)],
    ])('%s is refused and changes nothing', async (_name, start) => {
      const gate = capReached();
      const t = setup();
      t.stored('ready', { status: 'partial', steps: failed });
      await expect(start(t)).rejects.toMatchObject(refused);
      expect(gate.mock.calls).toEqual([[USER]]);
      expect(t.seen).toEqual([]);
      expect(t.prisma.ontology.create).not.toHaveBeenCalled();
      expect(t.neo.deleteGraph).not.toHaveBeenCalled();
      expect(t.row.status).toBe('ready');
    });

    it('one that reaches it while running ends partial with the code, the work before kept', async () => {
      // The start and the first request pass
      capReached(2);
      const t = setup();
      const { embeddings, rows } = recordingEmbeddings();
      const embed = async (items: string[]) =>
        embeddingOutcome(await embedInBatches({ provider: embeddings.getProvider(), items, textOf: (x) => x, batchSize: 1, storeBatch: async () => undefined }));
      t.neo.embedGraph.mockImplementation(async () => embed(['a', 'b']));
      t.projection.refresh.mockImplementation(async (_id, _names, hooks) => {
        hooks.onProjected!();
        return { embedding: await embed(['c']) };
      });
      await t.service.createInBackground({ name: 'Nómina', semanticModelId: 'sm-1' } as any, { id: USER, roles: [] });
      await t.idle();
      expect(t.row.status).toBe('ready');
      expect(t.buildRow.status).toBe('partial');
      expect(t.buildRow.steps.map((s: BuildStep) => [s.state, s.errorCode ?? null])).toEqual([
        ['done', null], ['failed', 'TOKEN_BUDGET_EXCEEDED'], ['done', null], ['done', null], ['failed', 'TOKEN_BUDGET_EXCEEDED'],
      ]);
      expect(rows).toHaveLength(1);
    });

    it.each(['create', 'rebuild'] as const)('%s with a wait, as part of a benchmark, is not refused', async (kind) => {
      const gate = capReached();
      const t = setup();
      await startAiUsage({ userId: USER, feature: 'benchmarks', countsTowardCap: false }, () => t[kind]());
      expect(t.buildRow.status).toBe('completed');
      expect(gate).not.toHaveBeenCalled();
    });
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
      const written = JSON.stringify([t.failBuildWrite.mock.calls, t.audit(), logs.map((l) => l.mock.calls.map((c) => c.map((x: any) => x?.message ?? x)))]);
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
    // The row of the claim is there; its progress and its end are never written
    t.failBuildWrite.mockImplementation((data) => (data.kind && t.buildRow.kind ? new Error(SECRET) : undefined));
    await expect(t.create()).resolves.toMatchObject({ status: 'ready', build: { status: 'completed' } });
    expect(t.row.status).toBe('ready');
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(SECRET);
  });

  it('createInBackground answers with the build that has just started', async () => {
    const t = setup();
    const answer = await t.service.createInBackground({ name: 'Nómina', semanticModelId: 'sm-1' } as any, { id: USER, roles: [] });
    expect(answer).toMatchObject({ status: 'creating', build: { kind: 'create', status: 'running', percent: 0, stepIndex: 1, stepCount: 5 } });
    while ((t.service as any).runningBuilds.size > 0) await new Promise((r) => setImmediate(r));
    expect(t.row.status).toBe('ready');
    expect(t.buildRow.startedByUserId).toBe(USER);
  });

  it('rebuild: the report holds counts, ids and concept names, never a question or an error', async () => {
    const t = setup();
    t.seeder.afterRebuild.mockResolvedValue({
      checked: true,
      concepts: 12,
      mappings: 3,
      gaps: [{ concept: 'Bodega', path: 'x', message: SECRET }],
    });
    const result = await t.rebuild();
    const report = { verifiedQueries: { checked: 4, disabled: ['vq-2'] }, concepts: { checked: 12, gaps: ['Bodega'] } };
    expect(result.build.report).toEqual(report);
    expect(t.buildRow.report).toEqual(report);
    expect(JSON.stringify([result, t.audit()])).not.toContain(SECRET);
  });

  it.each([0, 3])('rebuild: the report says how many descriptions are behind the semantic model (%i)', async (descriptionsBehind) => {
    const t = setup();
    t.seeder.afterRebuild.mockResolvedValue({ checked: true, concepts: 12, mappings: 3, gaps: [], descriptionsBehind });
    const result = await t.rebuild();
    expect(result.build.report.concepts).toEqual({ checked: 12, gaps: [], descriptionsBehind });
    expect(t.buildRow.report.concepts).toEqual({ checked: 12, gaps: [], descriptionsBehind });
  });

  it('rebuildInBackground answers creating at once, and the build ends ready', async () => {
    const t = setup();
    t.stored('ready');
    const answer = await t.service.rebuildInBackground(ID, USER);
    expect(answer).toMatchObject({ status: 'creating', build: { kind: 'rebuild', status: 'running', percent: 0, report: null } });
    await t.idle();
    expect(t.row.status).toBe('ready');
    expect(t.buildRow).toMatchObject({ status: 'completed', startedByUserId: USER });
  });

  it('a rebuild that throws outside its steps never stays creating', async () => {
    const t = setup();
    t.stored('ready');
    t.verifiedQueries.revalidateForOntology.mockRejectedValue(new Error('down'));
    await t.service.rebuildInBackground(ID, USER);
    await t.idle();
    expect(t.row.status).toBe('failed');
    expect(t.buildRow.status).toBe('failed');
  });

  it('rebuild: queries whose connection cannot be told are listed by id only, and not counted as checked', async () => {
    const t = setup();
    t.verifiedQueries.revalidateForOntology.mockResolvedValue({
      checked: 4,
      disabled: [],
      notChecked: [{ id: 'vq-7', question: SECRET, reason: 'source_ambiguous' }],
    });
    const result = await t.rebuild();

    const verifiedQueries = { checked: 4, disabled: [], notChecked: ['vq-7'] };
    expect(result.build.report.verifiedQueries).toEqual(verifiedQueries);
    expect(t.buildRow.report.verifiedQueries).toEqual(verifiedQueries);
    expect(t.audit()[0].meta).toMatchObject({ verifiedQueriesChecked: 4, verifiedQueriesNotChecked: ['vq-7'] });
    expect(JSON.stringify([result, t.buildRow, t.audit()])).not.toMatch(new RegExp(`${SECRET}|source_ambiguous`));
  });

  it('rebuild: without such queries neither the report nor the audit row has the list', async () => {
    const t = setup();
    const result = await t.rebuild();

    expect(result.build.report.verifiedQueries).not.toHaveProperty('notChecked');
    expect(t.audit()[0].meta).not.toHaveProperty('verifiedQueriesNotChecked');
  });

  describe('a model over two connections (#648)', () => {
    const rows = ['shop', 'ops'].map((key) => ({
      key,
      connectionId: `connection-${key}`,
      databaseName: key,
      connection: { name: `Conexión ${key}`, dbType: 'postgresql' },
    }));
    const sources = rows.map(({ connection, ...row }) => ({ ...row, connectionName: connection.name, dbType: connection.dbType }));
    const twoSources = () => {
      const t = setup();
      t.prisma.semanticModel.findUnique.mockResolvedValue({ id: 'sm-1', status: 'ready', model, sources: rows });
      return t;
    };
    const failedAt = (...states: BuildStep['state'][]) => initialSteps().map((s, i) => ({ ...s, state: states[i] }));

    it.each(['rebuildInBackground', 'retryBuild'] as const)('%s of a failed ontology gives both to the graph load', async (method) => {
      const t = twoSources();
      t.stored('failed', { status: 'failed', steps: failedAt('failed', 'waiting', 'waiting', 'waiting', 'waiting') });

      await t.service[method](ID, USER);
      await t.idle();

      expect(t.neo.loadGraph).toHaveBeenCalledTimes(1);
      expect(t.neo.loadGraph.mock.calls[0][2].sources).toEqual(sources);
      expect(t.row.status).toBe('ready');
    });

    it('retry of a later step on a ready ontology does not load the graph again', async () => {
      const t = twoSources();
      t.stored('ready', { status: 'partial', steps: failedAt('done', 'done', 'done', 'failed', 'waiting') });

      await t.service.retryBuild(ID, USER);
      await t.idle();

      expect(t.neo.loadGraph).not.toHaveBeenCalled();
      expect(t.neo.deleteGraph).not.toHaveBeenCalled();
      expect(t.buildRow.status).toBe('completed');
    });
  });

  describe('retry', () => {
    const LATER = ['embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts'];
    const steps = (...states: BuildStep['state'][]): BuildStep[] =>
      initialSteps().map((s, i) => ({
        ...s,
        state: states[i],
        done: states[i] === 'done' ? 10 : 0,
        total: 10,
        errorCode: states[i] === 'failed' ? 'graph_unavailable' : null,
      }));
    const retry = async (t: Setup) => {
      const answer = (await t.service.retryBuild(ID, USER)) as any;
      await t.idle();
      return answer;
    };
    const percentsOf = (t: Setup) =>
      t.seen.map((s) => toBuildView({ kind: 'retry', status: s.build, steps: s.steps, startedAt: new Date(), finishedAt: null })!.percent);

    it.each([
      ['embed_graph', steps('done', 'failed', 'done', 'done', 'done'), 80, ['embed_graph']],
      ['seed_concepts', steps('done', 'done', 'failed', 'waiting', 'waiting'), 35, LATER.slice(1)],
      ['project_concepts', steps('done', 'done', 'done', 'failed', 'waiting'), 45, LATER.slice(2)],
      ['embed_concepts', steps('done', 'done', 'done', 'done', 'failed'), 60, LATER.slice(3)],
    ] as const)('from %s: only what is not done runs, and the ontology stays ready', async (step, before, percent, runs) => {
      const t = setup();
      t.stored('ready', { status: 'partial', steps: before });
      const answer = await retry(t);

      expect(answer).toMatchObject({ status: 'ready', build: { kind: 'retry', status: 'running', percent } });
      expect(new Set(t.seen.map((s) => s.ontology))).toEqual(new Set(['ready']));
      const ran = new Set(t.seen.flatMap((s) => s.steps.filter((x) => x.state === 'running').map((x) => x.key)));
      expect([...ran]).toEqual(runs);
      expect(t.buildRow.status).toBe('completed');
      expect(t.states()).toEqual(['done', 'done', 'done', 'done', 'done']);

      const percents = percentsOf(t);
      expect(percents[0]).toBe(percent);
      expect(percents).toEqual([...percents].sort((a, b) => a - b));
      expect(percents.filter((p) => p === 100)).toHaveLength(1);

      expect(t.neo.loadGraph).not.toHaveBeenCalled();
      expect(t.neo.embedGraph).toHaveBeenCalledTimes(step === 'embed_graph' ? 1 : 0);
      if (step === 'embed_graph') expect(t.neo.embedGraph.mock.calls[0][2]).toMatchObject({ onlyMissing: true });
      expect(t.projection.refresh).toHaveBeenCalledTimes(step === 'embed_graph' ? 0 : 1);
      // What follows a new graph does not happen: the graph is the same one
      expect(t.verifiedQueries.revalidateForOntology).not.toHaveBeenCalled();
      expect(t.events.emit).not.toHaveBeenCalled();
      expect(t.valueIndex.scheduleRefresh).not.toHaveBeenCalled();
      expect(t.grounding.invalidate).toHaveBeenCalledTimes(1);
      expect(t.audit()).toEqual([
        expect.objectContaining({ action: 'ontology.build_retried', targetId: ID, meta: { step, outcome: 'completed' } }),
      ]);
    });

    it('from load_graph: a full build, creating meanwhile, with everything that follows once', async () => {
      const t = setup();
      t.stored('failed', { status: 'failed', steps: steps('failed', 'waiting', 'waiting', 'waiting', 'waiting') });
      const answer = await retry(t);
      expect(answer).toMatchObject({ status: 'creating', errorMessage: null, build: { kind: 'retry', status: 'running', percent: 0 } });
      expect(t.seen.at(-1)).toMatchObject({ ontology: 'ready', build: 'completed' });
      expect(t.seeder.afterRebuild).toHaveBeenCalledTimes(1);
      expect(t.verifiedQueries.revalidateForOntology).toHaveBeenCalledTimes(1);
      expect(t.events.emit).toHaveBeenCalledTimes(1);
      expect(t.valueIndex.scheduleRefresh).toHaveBeenCalledTimes(1);
      expect(t.audit().map((a: any) => a.action)).toEqual(['ontology.rebuilt', 'ontology.build_retried']);
      expect(t.audit()[1].meta).toEqual({ step: 'load_graph', outcome: 'completed' });
    });

    it.each([
      ['a creation interrupted after step 1', { status: 'failed', steps: steps('done', 'failed', 'waiting', 'waiting', 'waiting') }],
      ['a failed creation without a build row', undefined],
    ])('%s is built again from step 1 and ends ready', async (_name, build) => {
      const t = setup();
      t.stored('failed', build);
      await retry(t);
      expect(t.neo.loadGraph).toHaveBeenCalledTimes(1);
      expect(t.row.status).toBe('ready');
      expect(t.buildRow).toMatchObject({ kind: 'retry', status: 'completed' });
    });

    it('that fails again ends partial, keeps the ontology ready, and can be retried', async () => {
      const t = setup();
      t.stored('ready', { status: 'partial', steps: steps('done', 'done', 'done', 'failed', 'waiting') });
      const works = t.projection.refresh.getMockImplementation()!;
      t.projection.refresh.mockImplementationOnce(refreshFails(neoError('ServiceUnavailable'), false));
      await retry(t);
      expect(t.row.status).toBe('ready');
      expect(t.buildRow.status).toBe('partial');
      expect(t.audit()[0].meta).toEqual({ step: 'project_concepts', outcome: 'partial' });
      t.projection.refresh.mockImplementation(works);
      await retry(t);
      expect(t.buildRow.status).toBe('completed');
    });

    it('of the last step alone records an error of the projection there, so it can be tried again', async () => {
      const t = setup();
      t.stored('ready', { status: 'partial', steps: steps('done', 'done', 'done', 'done', 'failed') });
      t.projection.refresh.mockImplementation(refreshFails(neoError('ServiceUnavailable'), false));
      await retry(t);
      expect(t.states()).toEqual(['done', 'done', 'done', 'done', 'failed']);
      expect(t.buildRow.status).toBe('partial');
    });

    it('keeps the report of the rebuild it continues', async () => {
      const t = setup();
      const report = { verifiedQueries: { checked: 4, disabled: ['vq-2'] }, concepts: { checked: 12, gaps: [] } };
      t.stored('ready', { status: 'partial', steps: steps('done', 'done', 'done', 'done', 'failed'), report });
      const answer = await retry(t);
      expect(answer.build.report).toEqual(report);
      expect(t.buildRow.report).toEqual(report);
    });

    it.each([
      ['no build row', undefined],
      ['a completed build', { status: 'completed', steps: steps('done', 'done', 'done', 'done', 'done') }],
      ['a completed build with skipped steps', { status: 'completed', steps: steps('done', 'skipped', 'done', 'done', 'skipped') }],
    ])('409 NOTHING_TO_RETRY on a ready ontology with %s', async (_name, build) => {
      const t = setup();
      t.stored('ready', build);
      await expect(t.service.retryBuild(ID, USER)).rejects.toMatchObject({ status: 409, response: { code: 'NOTHING_TO_RETRY' } });
      expect(t.prisma.ontologyBuild.upsert).not.toHaveBeenCalled();
      expect(t.audit()).toEqual([]);
    });

    it.each([
      ['a build that keeps it creating', 'creating', { kind: 'rebuild', status: 'running', steps: steps('running', 'waiting', 'waiting', 'waiting', 'waiting') }],
      ['a retry on a ready ontology', 'ready', { kind: 'retry', status: 'running', steps: steps('done', 'done', 'done', 'running', 'waiting') }],
    ])('409 ONTOLOGY_BUILDING for retry and rebuild during %s', async (_name, status, build) => {
      const t = setup();
      t.stored(status, build);
      const busy = { status: 409, response: { code: 'ONTOLOGY_BUILDING' } };
      await expect(t.service.retryBuild(ID, USER)).rejects.toMatchObject(busy);
      await expect(t.service.rebuildInBackground(ID, USER)).rejects.toMatchObject(busy);
      expect(t.neo.deleteGraph).not.toHaveBeenCalled();
    });

    it('a build whose last write was lost blocks nothing: the retry goes on from the step it reached', async () => {
      const t = setup();
      t.stored('ready', { kind: 'rebuild', status: 'running', steps: steps('done', 'done', 'done', 'running', 'waiting') });
      const answer = await retry(t);
      expect(answer).toMatchObject({ status: 'ready', build: { percent: 45 } });
      expect(t.buildRow.status).toBe('completed');
    });

    it('404 without the ontology, 400 when its semantic model cannot be built from', async () => {
      const t = setup();
      t.prisma.ontology.findUnique.mockResolvedValueOnce(null);
      await expect(t.service.retryBuild(ID, USER)).rejects.toMatchObject({ status: 404 });
      t.stored('failed');
      t.prisma.semanticModel.findUnique.mockResolvedValue({ id: 'sm-1', status: 'draft', model });
      await expect(t.service.retryBuild(ID, USER)).rejects.toMatchObject({ status: 400 });
    });
  });
});

describe('OntologiesService: a build that lost its claim (#772)', () => {
  type Setup = ReturnType<typeof setup>;
  const LOST = 'no longer holds it';
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  /** Takes the build away in the middle of what `mock` does, then lets it go on to its next batch. */
  const during = (t: Setup, mock: jest.Mock, status?: string, hooksAt = 2) =>
    mock.mockImplementation(async (...args: any[]) => {
      t.takeAway(status);
      await args[hooksAt]?.beforeBatch?.();
    });

  const places: Array<[string, (t: Setup, status?: string) => void]> = [
    ['a deletion batch of the old graph', (t, status) => during(t, t.neo.deleteGraph, status, 1)],
    ['a graph batch', (t, status) => during(t, t.neo.loadGraph, status)],
    ['a batch of graph vectors', (t, status) => during(t, t.neo.embedGraph as any, status)],
    ['the check of the concepts', (t, status) =>
      t.seeder.afterRebuild.mockImplementation(async () => (t.takeAway(status), { checked: true, concepts: 1, mappings: 0, gaps: [] }))],
    ['a batch of the projection', (t, status) => during(t, t.projection.refresh as any, status)],
    ['the end of the projection', (t, status) => t.projection.refresh.mockImplementation(async () => (t.takeAway(status), null))],
    ['the verified queries', (t, status) =>
      (t.verifiedQueries.revalidateForOntology as jest.Mock).mockImplementation(async (_id: string, _user: string, stillWanted: () => Promise<boolean>) => {
        t.takeAway(status);
        expect(await stillWanted()).toBe(false);
        return { checked: 0, disabled: [] };
      })],
  ];

  it.each(places)('during %s: it stops, writes nothing more and says so once', async (_name, lose) => {
    const t = setup();
    t.stored('ready');
    lose(t);
    const taken = jest.fn();
    const takeAway = t.takeAway;
    t.takeAway = (status) => (takeAway(status), t.failBuildWrite.mockClear(), taken({ ...t.row }, { ...t.buildRow }));

    await expect(t.service.rebuild(ID, USER)).rejects.toThrow(LOST);

    expect(taken).toHaveBeenCalledTimes(1);
    expect([t.row, t.buildRow]).toEqual(taken.mock.calls[0]);
    expect(t.failBuildWrite).not.toHaveBeenCalled();
    expect(t.audit()).toEqual([]);
    expect(t.valueIndex.scheduleRefresh).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([[expect.stringContaining(LOST)]]);
    expect(error).not.toHaveBeenCalled();
    // The ontology is still there: the graph may be a newer build's
    expect(t.neo.deleteGraph).toHaveBeenCalledTimes(1);
  });

  it.each(places)('during %s, by a deletion: it removes the graph it wrote', async (_name, lose) => {
    const t = setup();
    t.stored('ready');
    lose(t, 'deleting');
    await expect(t.service.rebuild(ID, USER)).rejects.toThrow(LOST);
    expect(t.neo.deleteGraph.mock.calls.at(-1)).toEqual([ID]);
    expect(t.neo.deleteGraph).toHaveBeenCalledTimes(2);
    expect(t.row.status).toBe('deleting');
  });

  it.each([
    ['create', (t: Setup) => t.create()],
    ['rebuild', (t: Setup) => t.rebuild()],
  ] as const)('%s: takes the fence with its claim token before the first write, and gives the check to everything that writes', async (_kind, run) => {
    const t = setup();
    await run(t);
    const { claimToken } = t.buildRow;
    expect(t.neo.fence.take.mock.calls.map((c) => c.slice(0, 2))).toEqual(t.neo.fence.take.mock.calls.map(() => [ID, claimToken]));
    const [taken] = t.neo.fence.take.mock.invocationCallOrder;
    for (const write of [t.neo.deleteGraph, t.neo.loadGraph]) {
      for (const order of write.mock.invocationCallOrder) expect(taken).toBeLessThan(order);
    }
    const hooks = [t.neo.loadGraph.mock.calls[0][2], t.neo.embedGraph.mock.calls[0][2], t.projection.refresh.mock.calls[0][2]];
    const tx = {} as any;
    for (const { inWrite } of hooks) await inWrite(tx);
    expect(t.neo.fence.check.mock.calls).toEqual(hooks.map(() => [tx, ID, claimToken]));
  });

  it('an earlier write that stays open fails the build as a timeout, which a retry repairs', async () => {
    const t = setup();
    t.stored('ready');
    t.neo.fence.take.mockRejectedValueOnce(new GraphBusyTimeoutError(new Error(SECRET)));
    await t.service.rebuild(ID, USER);
    expect(t.row).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('still open') });
    expect(t.buildRow.steps[0]).toMatchObject({ state: 'failed', errorCode: 'timeout' });
    expect(t.neo.deleteGraph).not.toHaveBeenCalled();
    expect(t.neo.loadGraph).not.toHaveBeenCalled();
    await t.service.retryBuild(ID, USER);
    await t.idle();
    expect(t.row.status).toBe('ready');
  });

  it('a retry of the later steps takes the fence before it reads what is missing', async () => {
    const t = setup();
    const steps = initialSteps().map((s, i): BuildStep => ({ ...s, state: i === 0 ? 'done' : i === 1 ? 'failed' : 'waiting' }));
    t.stored('ready', { status: 'partial', steps });
    await t.service.retryBuild(ID, USER);
    await t.idle();
    expect(t.neo.fence.take.mock.invocationCallOrder[0]).toBeLessThan(t.neo.embedGraph.mock.invocationCallOrder[0]);
  });

  it('create: a seed that is refused ends the build', async () => {
    const t = setup();
    t.seeder.seedAtCreation.mockImplementation((async (_id: string, _user: string, { confirm }: any) => (t.takeAway(), confirm(t.prisma))) as any);
    await expect(t.create()).rejects.toThrow(LOST);
    expect(t.projection.refresh).not.toHaveBeenCalled();
    expect(t.audit()).toEqual([]);
  });

  it('create: rejects, and removes the graph of an ontology that is gone', async () => {
    const t = setup();
    t.neo.loadGraph.mockImplementation(async () => ((t.db.gone = true), { nodeCount: 1, relationshipCount: 0 }));
    await expect(t.create()).rejects.toThrow(LOST);
    expect(t.neo.deleteGraph.mock.calls).toEqual([[ID]]);
    expect(t.audit()).toEqual([]);
  });

  it('at its very end: the ontology does not become ready', async () => {
    const t = setup();
    t.verifiedQueries.revalidateForOntology.mockImplementation(async () => (t.takeAway(), { checked: 1, disabled: [] }));
    await expect(t.rebuild()).rejects.toThrow(LOST);
    expect(t.row.status).toBe('failed');
    expect(t.audit()).toEqual([]);
  });

  it('between the failed last writes and the status alone: the ontology does not become ready', async () => {
    const t = setup();
    let ends = 0;
    t.failBuildWrite.mockImplementation((data) => (data.status === 'completed' ? (ends++, new Error('down')) : undefined));
    const lock = t.prisma.$executeRaw.getMockImplementation()!;
    // The transaction after the third failed try is the one of the status alone
    t.prisma.$executeRaw.mockImplementation(async () => (ends === 3 ? (t.takeAway(), lock()) : lock()));
    await expect(t.create()).rejects.toThrow(LOST);
    expect(ends).toBe(3);
    expect(t.row.status).not.toBe('ready');
    expect(t.audit()).toEqual([]);
  });

  it('in the background, by an error outside the steps: the ontology of the newer build is not marked failed', async () => {
    const t = setup();
    t.stored('ready');
    t.verifiedQueries.revalidateForOntology.mockImplementation(async () => {
      t.takeAway('creating');
      throw new Error('down');
    });
    await t.service.rebuildInBackground(ID, USER);
    await t.idle();
    expect(t.row.status).toBe('creating');
    expect(t.neo.deleteGraph).toHaveBeenCalledTimes(1);
  });

  it('a retry of the later steps: no audit, and the ontology stays ready', async () => {
    const t = setup();
    const steps = initialSteps().map((s, i): BuildStep => ({ ...s, state: i < 3 ? 'done' : i === 3 ? 'failed' : 'waiting' }));
    t.stored('ready', { status: 'partial', steps });
    during(t, t.projection.refresh as any, 'ready');
    await t.service.retryBuild(ID, USER);
    await t.idle();
    expect(t.row.status).toBe('ready');
    expect(t.audit()).toEqual([]);
    expect(t.neo.deleteGraph).not.toHaveBeenCalled();
  });

  it('a status that cannot be read is logged by its error class, and the graph is left', async () => {
    const t = setup();
    t.neo.loadGraph.mockImplementation(async () => {
      t.takeAway();
      t.prisma.ontology.findUnique.mockRejectedValue(new TypeError(SECRET));
      return { nodeCount: 1, relationshipCount: 0 };
    });
    await expect(t.create()).rejects.toThrow(LOST);
    expect(t.neo.deleteGraph).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).toContain('TypeError');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
  });
});

describe('OntologiesService: a build of a model with a query dataset (#674, #690)', () => {
  /** Only in the text of the query: a literal and a comment. */
  const MARKER = 'zz_marker_7f3';
  const queryModel = () => {
    const dataset = { name: 'big', fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }] };
    setDatasetQuery(dataset, `SELECT c.id -- ${MARKER}\nFROM sales.customers_raw c WHERE c.note <> '${MARKER}'`, ['main']);
    return { semantic_model: [{ name: 'M', datasets: [dataset] }] };
  };

  afterEach(() => jest.restoreAllMocks());

  it.each(['create', 'rebuild'] as const)('%s: the query is in no statement, step, report, answer, audit event or log line', async (kind) => {
    const logs = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
    const t = setup();
    t.prisma.semanticModel.findUnique.mockResolvedValue({ id: 'sm-1', status: 'ready', model: queryModel() });
    // The real graph writer, over a fake Neo4j
    const store = fakeGraphStore();
    const texts: string[] = [];
    const provider = {
      getDimensions: () => 1,
      generateEmbeddings: async (batch: string[]) => (texts.push(...batch), batch.map(() => [1])),
    };
    const vectors = { updateNodeEmbeddings: jest.fn(), updateFieldEmbeddings: jest.fn(), ensureVectorIndex: jest.fn() };
    const graph = new NeoOntologyService(store.neoGraph as any, { getProvider: () => provider } as any, vectors as any);
    t.neo.loadGraph.mockImplementation((id: string, m: any, o: any) => graph.loadGraph(id, m, o));
    t.neo.embedGraph.mockImplementation((id: string, m: any, o: any) => graph.embedGraph(id, m, o));

    const answer = await t[kind]();

    expect(t.buildRow.status).toBe('completed');
    const sent = store.transactions.flat();
    expect(sent.find((s) => s.params?.datasets)!.params.datasets).toEqual([expect.objectContaining({ source: '', sourceKind: 'query' })]);
    expect(texts.length).toBeGreaterThan(0);
    const out = JSON.stringify([sent, texts, t.seen, t.row, t.buildRow, answer, t.audit(), t.events.emit.mock.calls, logs.flatMap((s) => s.mock.calls)]);
    expect(out).not.toContain(MARKER);
  });
});

describe('OntologiesService: held-back relationships in a build (#1345)', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const elements = [{ key: 'orders_customer', checkStatus: 'inconclusive', reviewStatus: 'needs_review', decidedAt: null }];
  const withUnproven = () => {
    const t = setup();
    t.prisma.semanticModel.findUnique.mockResolvedValue({ id: 'sm-1', status: 'ready', model, elements });
    t.neo.loadGraph.mockResolvedValue({ nodeCount: 30, relationshipCount: 20, heldBackCount: 1 } as never);
    return t;
  };

  it.each(['create', 'rebuild'] as const)('%s: hands the names to the graph and reports how many there are', async (kind) => {
    const t = withUnproven();
    await t[kind]();
    await t.idle();
    expect((t.neo.loadGraph.mock.calls[0][2] as { heldBack: Set<string> }).heldBack).toEqual(new Set(['orders_customer']));
    expect(t.buildRow.report).toMatchObject({ relationships: { heldBack: 1 } });
    if (kind === 'rebuild') expect(t.audit()[0].meta).toMatchObject({ relationshipsHeldBack: 1 });
  });

  it('says nothing when there is none', async () => {
    const t = setup();
    await t.rebuild();
    await t.idle();
    expect(t.buildRow.report?.relationships).toBeUndefined();
    expect(t.audit()[0].meta).not.toHaveProperty('relationshipsHeldBack');
  });
});
