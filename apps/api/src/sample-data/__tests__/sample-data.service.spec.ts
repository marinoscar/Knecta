import { BadGatewayException, ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { assertAiBudgetForCall, currentAiUsage, setAiBudgetGate, type AiUsageContext } from '../../ai-usage/ai-usage-context';
import { TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { JobRunner } from '../../common/jobs/job-runner';
import { DownloadBlockedError } from '../../common/managed-database/verified-download';
import { writeFileSync } from 'fs';
import * as download from '../../common/managed-database/verified-download';
import { sampleQuestions } from '../adventure-works/kit';
import * as rows from '../adventure-works/rows';
import { TABLES } from '../adventure-works/tables';
import { SampleDatabase, type Owner } from '../sample-database';
import { SampleDataService } from '../sample-data.service';

jest.mock('../../common/managed-database/verified-download', () => ({ ...jest.requireActual('../../common/managed-database/verified-download'), downloadVerified: jest.fn() }));
jest.mock('../adventure-works/rows', () => ({ ...jest.requireActual('../adventure-works/rows'), batches: jest.fn() }));

const USER = 'u1';
const PERSON = { id: USER, roles: ['admin'] };
const NAME = 'Adventure Works (sample)';
const code = async (work: Promise<unknown>) => work.then(() => 'none', (error) => error.getResponse?.().code ?? error);

/** The service over one install row in memory, and other services that say yes. */
function setup(start: Record<string, any> | null = null) {
  let row: any = start && {
    id: 'r1', sampleKey: 'adventure-works', databaseName: 'knecta_sample_adventureworks', databaseOwned: true, dataLoadedAt: null,
    connectionId: null, semanticModelId: null, ontologyId: null, installedAt: null, kind: 'install', status: 'failed', jobStatus: 'failed',
    steps: [], errorCode: 'interrupted', startedByUserId: USER, startedAt: new Date(Date.now() - 60_000), finishedAt: new Date(), updatedAt: new Date(), ...start,
  };
  /** The steps of the last build of an ontology. */
  const builds: Record<string, object[]> = {};
  const ontologies: Record<string, string> = start?.ontologyId ? { [start.ontologyId]: 'ready' } : {};
  const named = (id: string | null, extra = {}) => id && { id, name: NAME, ...extra };
  const read = () =>
    row && {
      ...row, connection: named(row.connectionId), semanticModel: named(row.semanticModelId, { status: 'ready' }),
      ontology: named(row.ontologyId, { status: ontologies[row.ontologyId] }), startedByUser: null,
    };
  const audits: any[] = [];
  const questions: { question: string }[] = [];
  const prisma: any = {
    sampleDataInstall: {
      findUnique: jest.fn(async () => read()),
      findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }: any) => (row = { id: 'r1', databaseOwned: false, dataLoadedAt: null, installedAt: null, connectionId: null, semanticModelId: null, ontologyId: null, updatedAt: new Date(), ...data })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!row || (where.claimToken && where.claimToken !== row.claimToken)) return { count: 0 };
        if (where.jobStatus?.not === row.jobStatus) return { count: 0 };
        row = { ...row, ...data };
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }: any) => (row = { ...row, ...data })),
      delete: jest.fn(async () => (row = null)),
    },
    dataConnection: { findFirst: jest.fn(async () => null) },
    semanticModel: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    semanticModelRun: { count: jest.fn(async () => 0) },
    ontology: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []), findUnique: jest.fn(async ({ where }: any) => ({ status: ontologies[where.id], build: { steps: builds[where.id] ?? [] } })) },
    benchmark: { count: jest.fn(async () => 0) },
    dataAgentVerifiedQuery: { findMany: jest.fn(async () => questions) },
    auditEvent: { create: jest.fn(async ({ data }: any) => void audits.push(data)) },
  };
  prisma.$transaction = jest.fn(async (work: any) => work(prisma));

  const found = { database: (row ? 'ours' : 'absent') as Owner, role: 'absent' as Owner, missing: [] as string[] };
  jest.spyOn(SampleDatabase.prototype, 'inspect').mockImplementation(async () => ({
    check: { databaseExists: false, roleExists: false, databaseComment: null, roleComment: null, adminSql: found.missing.length ? ['SQL'] : [], missing: found.missing },
    database: found.database,
    role: found.role,
  }));
  const db = {
    prepare: jest.spyOn(SampleDatabase.prototype, 'prepare').mockImplementation(async (_, recordOwned) => recordOwned(true)),
    load: jest.spyOn(SampleDatabase.prototype, 'load').mockResolvedValue(1),
    prepareLogin: jest.spyOn(SampleDatabase.prototype, 'prepareLogin').mockResolvedValue(undefined),
    drop: jest.spyOn(SampleDatabase.prototype, 'drop').mockResolvedValue(true),
  };
  const fetched = jest.mocked(download.downloadVerified).mockImplementation(async (_url, dest) => {
    writeFileSync(dest, '');
    return { sha256: '', bytes: 0, reused: false };
  });
  jest.mocked(rows.batches).mockImplementation(function* () {});

  const connections = { create: jest.fn(async () => ({ id: 'c1' })), update: jest.fn(async () => ({ id: 'c1' })), delete: jest.fn(), testExisting: jest.fn(async () => ({ success: true })) };
  const semanticModels = { assertNameFree: jest.fn() };
  const modelFromFile = { create: jest.fn(async (): Promise<any> => ({ semanticModel: { id: 'm1' } })) };
  const modelDeletions = { removeSemanticModelAndWait: jest.fn() };
  const built = (id: string) => async () => ((ontologies[id] = 'ready'), { id, status: 'ready' });
  const ontologyService = { create: jest.fn(built('o1')), rebuild: jest.fn(built('o1')), deleteAndWait: jest.fn() };
  const graph = { getGroundingCatalog: jest.fn(async () => catalog) };
  const catalog = { datasets: [{ embedded: true }], fieldCount: 1, embeddedFieldCount: 1 };
  const embeddings = { getEnabledProviders: jest.fn(() => [{ name: 'openai' }]), getDefaultProvider: () => 'openai' };
  const writer = { create: jest.fn(async (_id: string, { question }: any) => void questions.push({ question })) };
  const runner = new JobRunner();
  const started = jest.spyOn(runner, 'start');
  const service = new SampleDataService(
    prisma, { get: () => undefined } as any, connections as any, semanticModels as any, modelFromFile as any, modelDeletions as any,
    ontologyService as any, graph as any, embeddings as any, { get: () => writer } as any, runner,
  );
  const finished = async () => {
    await started.mock.results[started.mock.results.length - 1].value.done;
    return row;
  };
  const stepsOf = () => Object.fromEntries((row?.steps ?? []).map((s: any) => [s.key, s.errorCode ?? s.state]));
  return { service, prisma, found, db, fetched, connections, semanticModels, modelFromFile, modelDeletions, ontologyService, graph, catalog, embeddings, writer, questions, audits, started, finished, stepsOf, ontologies, builds, row: () => row };
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

describe('install', () => {
  it('goes through every step and records what each made', async () => {
    const t = setup();
    expect(await t.service.install(PERSON)).toMatchObject({ state: 'installing', complete: false });
    expect(await t.finished()).toMatchObject({
      status: 'ready', jobStatus: 'completed', databaseOwned: true, connectionId: 'c1', semanticModelId: 'm1', ontologyId: 'o1',
      dataLoadedAt: expect.any(Date), installedAt: expect.any(Date), errorCode: null,
    });
    expect(new Set(Object.values(t.stepsOf()))).toEqual(new Set(['done']));
    expect(t.fetched).toHaveBeenCalledTimes(TABLES.length);
    expect(t.writer.create).toHaveBeenCalledTimes(40);
    expect(t.audits).toEqual([expect.objectContaining({ action: 'sample_data.installed', meta: expect.objectContaining({ questionsAdded: 40 }) })]);
    expect(await t.service.getView()).toMatchObject({ state: 'ready', complete: true, questionsAdded: 40 });

    // Complete: nothing to do
    await t.service.install(PERSON);
    expect(t.started).toHaveBeenCalledTimes(1);
  });

  it('builds the ontology as the person who asked, so that their access to the model is checked (#1380)', async () => {
    const t = setup();
    await t.service.install(PERSON);
    await t.finished();
    expect(t.ontologyService.create).toHaveBeenCalledWith(expect.objectContaining({ semanticModelId: 'm1' }), PERSON);
  });

  it('is refused, with nothing written, when it is not possible', async () => {
    const t = setup();
    t.found.database = 'foreign';
    expect(await code(t.service.install(PERSON))).toBe('DATABASE_EXISTS');
    t.found.database = 'absent';
    t.found.missing = ['create the sample database (CREATEDB)'];
    expect(await code(t.service.install(PERSON))).toBe('INSUFFICIENT_PRIVILEGE');
    t.found.missing = [];
    t.semanticModels.assertNameFree.mockRejectedValue(new ConflictException({ code: 'SEMANTIC_MODEL_NAME_TAKEN' }));
    expect(await code(t.service.install(PERSON))).toBe('SEMANTIC_MODEL_NAME_TAKEN');
    expect(t.row()).toBeNull();
    expect(t.started).not.toHaveBeenCalled();
  });

  it('is refused while an operation runs, and when another request was faster', async () => {
    expect(await code(setup({ jobStatus: 'running', status: 'installing' }).service.install(PERSON))).toBe('SAMPLE_DATA_BUSY');
    const t = setup({});
    t.prisma.sampleDataInstall.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await code(t.service.install(PERSON))).toBe('SAMPLE_DATA_BUSY');
    const first = setup();
    first.prisma.sampleDataInstall.create.mockRejectedValue(Object.assign(new Error(), { code: 'P2002' }));
    expect(await code(first.service.install(PERSON))).toBe('SAMPLE_DATA_BUSY');
  });

  it('goes on with what is missing, and leaves what is there', async () => {
    const t = setup({ dataLoadedAt: new Date(), connectionId: 'c1', semanticModelId: 'm1', ontologyId: 'o1' });
    t.questions.push(...sampleQuestions().slice(0, 38));
    await t.service.install(PERSON);
    await t.finished();
    expect(t.stepsOf()).toEqual({
      download: 'unchanged', verify: 'unchanged', create_database: 'unchanged', load_data: 'unchanged',
      create_connection: 'done', create_model: 'unchanged', build_ontology: 'unchanged', add_questions: 'done',
    });
    expect(t.fetched).not.toHaveBeenCalled();
    expect(t.db.load).not.toHaveBeenCalled();
    expect(t.semanticModels.assertNameFree).not.toHaveBeenCalled();
    expect(t.connections.update).toHaveBeenCalledWith('c1', expect.not.objectContaining({ name: expect.anything() }), expect.objectContaining({ id: USER }));
    expect(t.writer.create).toHaveBeenCalledTimes(2);
  });

  it('takes over a model and an ontology that a cut-off install made and did not record', async () => {
    const t = setup({ dataLoadedAt: new Date() });
    t.prisma.dataConnection.findFirst.mockResolvedValue({ id: 'c1' });
    t.prisma.semanticModel.findFirst.mockResolvedValue({ id: 'm1' });
    t.prisma.ontology.findFirst.mockResolvedValue({ id: 'o1', status: 'failed' });
    t.ontologies.o1 = 'failed';
    await t.service.install(PERSON);
    expect(await t.finished()).toMatchObject({ connectionId: 'c1', semanticModelId: 'm1', ontologyId: 'o1', status: 'ready' });
    expect(t.prisma.semanticModel.findFirst.mock.calls[0][0].where).toMatchObject({ name: NAME, createdByUserId: USER, status: { not: 'deleting' } });
    expect(t.modelFromFile.create).not.toHaveBeenCalled();
    expect(t.connections.create).not.toHaveBeenCalled();
    expect(t.ontologyService.rebuild).toHaveBeenCalledWith('o1', USER);
  });

  it('waits for an ontology that is still being built', async () => {
    const t = setup({ dataLoadedAt: new Date(), connectionId: 'c1', semanticModelId: 'm1', ontologyId: 'o1' });
    t.ontologies.o1 = 'creating';
    expect(await code(t.service.install(PERSON))).toBe('SAMPLE_DATA_BUSY');
    expect(await code(t.service.remove(USER))).toBe('SAMPLE_DATA_BUSY');
  });

  it('ends partial without embeddings', async () => {
    const t = setup();
    t.embeddings.getEnabledProviders.mockReturnValue([]);
    await t.service.install(PERSON);
    expect(await t.finished()).toMatchObject({ status: 'ready', jobStatus: 'partial', ontologyId: null });
    expect(t.stepsOf()).toMatchObject({ build_ontology: 'embeddings_unavailable', add_questions: 'embeddings_unavailable' });
    expect(await t.service.getView()).toMatchObject({ state: 'ready', complete: false, embeddingsAvailable: false });
  });

  type Setup = ReturnType<typeof setup>;
  it.each<[string, string, (t: Setup) => void]>([
    ['download_failed', 'download', (t) => t.fetched.mockRejectedValue(new DownloadBlockedError('h', 'secret'))],
    ['checksum_mismatch', 'download', (t) => t.fetched.mockRejectedValue(new download.ChecksumMismatchError('f', 'a', 'b'))],
    ['row_count_mismatch', 'verify', () => jest.mocked(rows.batches).mockImplementation(() => { throw new rows.SampleRowsError('x'); })],
    ['model_name_taken', 'create_model', (t) => t.modelFromFile.create.mockRejectedValue(new ConflictException({ code: 'SEMANTIC_MODEL_NAME_TAKEN' }))],
    ['model_refused', 'create_model', (t) => t.modelFromFile.create.mockRejectedValue(new UnprocessableEntityException({ code: 'IMPORT_INVALID' }))],
    ['ontology_failed', 'build_ontology', (t) => t.ontologyService.create.mockResolvedValue({ id: 'o1', status: 'failed' })],
    ['embeddings_incomplete', 'build_ontology', (t) => void (t.catalog.embeddedFieldCount = 0)],
    ['embeddings_incomplete', 'add_questions', (t) => t.writer.create.mockRejectedValue(new BadGatewayException())],
    ['questions_refused', 'add_questions', (t) => t.writer.create.mockRejectedValue(new UnprocessableEntityException())],
    ['internal', 'load_data', (t) => t.db.load.mockRejectedValue(new Error('SELECT secret'))],
  ])('fails with %s in %s', async (errorCode, key, arrange) => {
    const t = setup();
    arrange(t);
    await t.service.install(PERSON);
    expect(await t.finished()).toMatchObject({ status: 'failed', jobStatus: 'failed', errorCode });
    expect(t.stepsOf()[key]).toBe(errorCode);
    expect(t.audits).toEqual([expect.objectContaining({ action: 'sample_data.install_failed', meta: expect.objectContaining({ errorCode }) })]);
    expect(JSON.stringify([t.row(), t.audits])).not.toContain('secret');
    if (key === 'download' || key === 'verify') expect(t.db.prepare).not.toHaveBeenCalled();
  });
});

describe('at the daily token cap (#1043)', () => {
  const CAP = 'TOKEN_BUDGET_EXCEEDED';
  const part = { dataLoadedAt: new Date(), connectionId: 'c1', semanticModelId: 'm1', ontologyId: 'o1' };
  /** Model calls the person can still make; the checks at the start of an install are counted apart. */
  let left: number;
  const gate = jest.fn(async () => {
    if (left <= 0) throw new TokenBudgetExceededException({ limit: 1000, used: 1000, resetsAt: '2026-12-27T00:00:00.000Z' });
  });
  const contexts: (AiUsageContext | undefined)[] = [];
  /** One embedding call, refused as `RecordingEmbeddingProvider` does. */
  const embed = async () => {
    contexts.push(currentAiUsage());
    await assertAiBudgetForCall();
    left -= 1;
  };
  /** Builds that embed once in `key`, and record a refusal as `OntologiesService` does: `ready`, with a failed step. */
  function embedding(t: ReturnType<typeof setup>, key = 'embed_graph') {
    const build = async () => {
      const refused = await embed().then(() => false, () => true);
      t.ontologies.o1 = 'ready';
      t.builds.o1 = [{ key, state: refused ? 'failed' : 'done', done: 0, total: 1, errorCode: refused ? CAP : null }];
      if (key === 'embed_graph') t.catalog.embeddedFieldCount = refused ? 0 : 1;
      return { id: 'o1', status: 'ready', build: { steps: t.builds.o1 } };
    };
    t.ontologyService.create.mockImplementation(build);
    t.ontologyService.rebuild.mockImplementation(build);
    t.writer.create.mockImplementation(async (_id, { question }) => {
      await embed();
      t.questions.push({ question });
    });
    return t;
  }

  beforeEach(() => {
    left = 1000;
    contexts.length = 0;
    setAiBudgetGate(gate);
  });
  afterEach(() => setAiBudgetGate(null));

  it('does not start, and writes nothing', async () => {
    left = 0;
    const t = setup();
    expect(await code(t.service.install(PERSON))).toBe(CAP);
    expect(t.row()).toBeNull();
    const rest = setup({ ...part });
    rest.questions.push(...sampleQuestions().slice(0, 39));
    expect(await code(rest.service.install(PERSON))).toBe(CAP);
    expect(rest.prisma.sampleDataInstall.updateMany).not.toHaveBeenCalled();
    for (const { started } of [t, rest]) expect(started).not.toHaveBeenCalled();
  });

  it('says first what would stop the install on any day', async () => {
    left = 0;
    const t = setup();
    t.found.database = 'foreign';
    expect(await code(t.service.install(PERSON))).toBe('DATABASE_EXISTS');
  });

  it('starts when no model would be called', async () => {
    left = 0;
    const noKey = setup();
    noKey.embeddings.getEnabledProviders.mockReturnValue([]);
    await noKey.service.install(PERSON);
    expect(await noKey.finished()).toMatchObject({ jobStatus: 'partial' });
    // Everything is embedded: only the connection is made again
    const whole = setup({ ...part });
    whole.questions.push(...sampleQuestions());
    await whole.service.install(PERSON);
    expect(await whole.finished()).toMatchObject({ jobStatus: 'completed' });
    expect(gate).not.toHaveBeenCalled();
  });

  it('is checked when the graph cannot be read before the install', async () => {
    left = 0;
    const t = setup({ ...part });
    t.questions.push(...sampleQuestions());
    t.graph.getGroundingCatalog.mockRejectedValue(new Error('down'));
    expect(await code(t.service.install(PERSON))).toBe(CAP);
  });

  it('checks each call of the person who started it, under the features of the work', async () => {
    const t = embedding(setup());
    await t.service.install(PERSON);
    await t.finished();
    const mine = { userId: USER, sourceType: 'sample_data_install', sourceId: 'r1', checkEachCall: true };
    expect(contexts).toHaveLength(41);
    expect(contexts[0]).toEqual({ ...mine, feature: 'ontology_build' });
    for (const context of contexts.slice(1)) expect(context).toEqual({ ...mine, feature: 'verified_queries' });
  });

  // `embed_concepts`: every table and field is embedded, and the business concepts are not
  it.each(['embed_graph', 'embed_concepts'])('stops during the build (%s), and a retry completes it', async (key) => {
    const t = embedding(setup(), key);
    await t.service.install(PERSON);
    left = 0;
    expect(await t.finished()).toMatchObject({ status: 'failed', jobStatus: 'failed', errorCode: CAP, ontologyId: 'o1' });
    expect(t.stepsOf()).toMatchObject({ create_model: 'done', build_ontology: CAP, add_questions: 'waiting' });
    expect(t.audits).toEqual([expect.objectContaining({ action: 'sample_data.install_failed', meta: expect.objectContaining({ errorCode: CAP }) })]);
    expect((await t.service.getView()).progress).toMatchObject({ errorCode: CAP, canRetry: true });
    expect(await code(t.service.install(PERSON))).toBe(CAP);

    left = 1000;
    await t.service.install(PERSON);
    expect(await t.finished()).toMatchObject({ status: 'ready', jobStatus: 'completed', errorCode: null });
    expect(t.ontologyService.create).toHaveBeenCalledTimes(1);
    expect(t.ontologyService.rebuild).toHaveBeenCalledTimes(1);
    expect(await t.service.getView()).toMatchObject({ complete: true });
  });

  it('stops during the questions, and a retry adds the rest', async () => {
    const t = embedding(setup());
    left = 6;
    await t.service.install(PERSON);
    expect(await t.finished()).toMatchObject({ status: 'failed', errorCode: CAP, ontologyId: 'o1' });
    expect(t.stepsOf()).toMatchObject({ build_ontology: 'done', add_questions: CAP });
    expect(t.questions).toHaveLength(5);

    left = 35;
    await t.service.install(PERSON);
    expect(await t.finished()).toMatchObject({ status: 'ready', errorCode: null });
    expect(t.stepsOf()).toMatchObject({ build_ontology: 'unchanged', add_questions: 'done' });
    expect(t.questions).toHaveLength(40);
  });

  it('does not stop a removal', async () => {
    left = 0;
    const t = setup({ ...part, status: 'failed', errorCode: CAP });
    await t.service.remove(USER);
    expect(await t.finished()).toBeNull();
  });
});

describe('remove', () => {
  const whole = { status: 'ready', jobStatus: 'completed', errorCode: null, dataLoadedAt: new Date(), connectionId: 'c1', semanticModelId: 'm1', ontologyId: 'o1' };

  it('removes everything, from the top down, and then its row', async () => {
    const t = setup(whole);
    expect(await t.service.remove(USER)).toMatchObject({ state: 'removing' });
    expect(await t.finished()).toBeNull();
    const order = [t.ontologyService.deleteAndWait, t.modelDeletions.removeSemanticModelAndWait, t.connections.delete, t.db.drop].map((f: jest.Mock | jest.SpyInstance) => f.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(t.audits.map((a) => a.action)).toEqual(['sample_data.removed']);
  });

  it('goes on after a failure with what is left', async () => {
    const t = setup({ ...whole, kind: 'remove', status: 'failed', jobStatus: 'failed', connectionId: null, semanticModelId: null, ontologyId: null });
    t.db.drop.mockResolvedValue(false);
    await t.service.remove(USER);
    expect(await t.finished()).toBeNull();
    expect(t.connections.delete).not.toHaveBeenCalled();
    // After a removal, nothing of that name is taken for ours
    expect(t.prisma.semanticModel.findFirst).not.toHaveBeenCalled();
  });

  it('is refused, with nothing removed, while something uses it', async () => {
    expect(await code(setup().service.remove(USER))).toBe('SAMPLE_DATA_NOT_INSTALLED');
    const t = setup(whole);
    t.prisma.ontology.findMany.mockResolvedValueOnce([{ id: 'o2', name: 'Ventas' }]);
    await expect(t.service.remove(USER)).rejects.toMatchObject({ response: { code: 'SAMPLE_DATA_IN_USE', details: { semanticModels: [], ontologies: [{ id: 'o2', name: 'Ventas' }] } } });
    t.prisma.semanticModelRun.count.mockResolvedValueOnce(1);
    expect(await code(t.service.remove(USER))).toBe('RUN_IN_PROGRESS');
    t.prisma.benchmark.count.mockResolvedValueOnce(1);
    expect(await code(t.service.remove(USER))).toBe('BENCHMARK_RUNNING');
    expect(t.started).not.toHaveBeenCalled();
    expect(t.row()).toMatchObject({ status: 'ready' });
  });

  it('that fails keeps its row, says so, and lets nobody be told it is removed', async () => {
    const t = setup(whole);
    t.connections.delete.mockRejectedValue(new ConflictException({ code: 'CONNECTION_IN_USE' }));
    await t.service.remove(USER);
    expect(await t.finished()).toMatchObject({ status: 'failed', errorCode: 'in_use', kind: 'remove' });
    expect(t.db.drop).not.toHaveBeenCalled();
    expect(t.audits).toEqual([]);
  });
});
