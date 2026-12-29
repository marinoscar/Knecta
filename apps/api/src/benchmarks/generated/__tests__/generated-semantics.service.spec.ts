/**
 * BM.19 (#256): the generated-semantics service with mocks: cache reuse,
 * permissions and readiness, staleness, the estimate, restart recovery; and
 * the trial executor's choice of ontology per arm.
 */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { GeneratedSemanticsService, generationCacheKey, GENERATED_INTERRUPTED } from '../generated-semantics.service';
import { fakeSuiteJobs } from '../../../../test/helpers/suite-jobs.fake';
import { JobRunner } from '../../../common/jobs/job-runner';
import { SuiteRegistry } from '../../suites/suite-registry';
import { ontologyForArm } from '../../trials/trial-executor.service';
import { SuiteInstallService } from '../../suites/suite-install.service';

const KEY = 'knecta-fixture';
const registry = new SuiteRegistry();
const VERSION = String(registry.load(KEY).manifest.version);
const admin = { id: 'u1', email: 'a@x', roles: ['Admin'], isActive: true, permissions: ['benchmarks:run', 'ontologies:write'] };

function settingsFor(model = 'claude-sonnet-5-5') {
  return { suiteKey: KEY, suiteVersion: VERSION, dataFingerprint: 'data-1', provider: 'anthropic', model, agentConfig: null };
}

function make(row: any, opts: { model?: string; lastRun?: any } = {}) {
  const prisma: any = {
    benchmarkSuiteJob: fakeSuiteJobs().table,
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
    benchmarkSuiteInstall: {
      findUnique: jest.fn().mockResolvedValue(row),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    ontology: { findUnique: jest.fn().mockResolvedValue({ id: 'gen-onto', status: 'ready', dataAgentEnabled: false, updatedAt: new Date() }) },
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ model: { semantic_model: [] } }) },
    semanticModelRun: { findUnique: jest.fn().mockResolvedValue(null), findFirst: jest.fn().mockResolvedValue(opts.lastRun ?? null) },
    auditEvent: { create: jest.fn() },
  };
  const suites = { isBusy: jest.fn().mockReturnValue(false), assertNoLiveBenchmark: jest.fn(), assertNotGenerating: jest.fn(), leftoverGeneration: jest.fn().mockResolvedValue(null) };
  const runner = new JobRunner();
  const semanticModels = { startRun: jest.fn() };
  const agent = { modelFacts: jest.fn().mockResolvedValue([] as unknown[]), describeLlm: jest.fn().mockResolvedValue({ provider: 'anthropic', model: opts.model ?? 'claude-sonnet-5-5' }) };
  const systemSettings = { getSettings: jest.fn().mockResolvedValue({ agentConfigs: {}, benchmarks: { prices: [] } }) };
  const service = new GeneratedSemanticsService(
    prisma as any,
    registry,
    suites as any,
    semanticModels as any,
    agent as any,
    {} as any,
    {} as any,
    systemSettings as any,
    runner,
  );
  return { runner, service, prisma, suites, semanticModels, agent };
}

const readyRow = (over: any = {}) => ({
  id: 'r1',
  suiteKey: KEY,
  suiteVersion: VERSION,
  status: 'ready',
  connectionId: 'c1',
  databaseName: 'knecta_benchmark',
  dataFingerprint: 'data-1',
  generatedStatus: 'ready',
  generatedOntologyId: 'gen-onto',
  generatedSemanticModelId: 'gen-model',
  generatedRunId: 'run-1',
  generatedCacheKey: generationCacheKey(settingsFor()),
  generatedSettings: { ...settingsFor(), cost: { usd: 0.25, known: true, unpricedModels: [] } },
  generatedScore: null,
  ...over,
});

describe('generationCacheKey', () => {
  it('changes with any of its inputs and ignores key order', () => {
    const base = settingsFor();
    expect(generationCacheKey(base)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(generationCacheKey({ ...base, agentConfig: { b: 1, a: 2 } })).toBe(generationCacheKey({ ...base, agentConfig: { a: 2, b: 1 } }));
    expect(generationCacheKey({ ...base, model: 'other' })).not.toBe(generationCacheKey(base));
    expect(generationCacheKey({ ...base, dataFingerprint: 'data-2' })).not.toBe(generationCacheKey(base));
    expect(generationCacheKey({ ...base, suiteVersion: '99' })).not.toBe(generationCacheKey(base));
  });
});

describe('GeneratedSemanticsService', () => {
  it('creates its run trusting the connection the suite install made (#638), under the name of the variant it replaces (#643)', async () => {
    const { service, semanticModels, suites } = make(readyRow());
    Object.assign(suites, { assertEmbeddingsAvailable: jest.fn(), deleteGeneratedArtifacts: jest.fn().mockResolvedValue(undefined) });
    semanticModels.startRun.mockRejectedValue(new Error('stop after the run request'));

    await expect(
      service.runGeneration(registry.load(KEY), readyRow() as any, settingsFor() as any, 'key', admin.id, { stepStarted: jest.fn() } as any),
    ).rejects.toThrow('stop after the run request');

    expect(semanticModels.startRun).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'c1', databaseName: 'knecta_benchmark' }),
      admin.id,
      { trustedConnections: true, allowTakenName: true, partOfJob: true },
    );
  });

  describe('the agent run of a generation (#821, #829)', () => {
    /** A generation up to its agent run, which ends when `cancelRun` or `finish` is called. */
    function running() {
      const made = make(readyRow());
      Object.assign(made.suites, { assertEmbeddingsAvailable: jest.fn(), deleteGeneratedArtifacts: jest.fn().mockResolvedValue(undefined) });
      let finish!: (result?: unknown) => void;
      const done = new Promise((resolve) => (finish = resolve));
      const state = { status: 'executing' };
      const runs: any = made.semanticModels;
      runs.startRun.mockResolvedValue({ run: { id: 'run-2' }, done });
      runs.cancelRun = jest.fn(async () => {
        state.status = 'cancelled';
        finish();
      });
      runs.getRun = jest.fn(async () => ({ id: 'run-2', status: state.status, errorMessage: null, semanticModelId: null }));
      const stop = new AbortController();
      const job = { stepStarted: jest.fn(), advance: jest.fn(), signal: stop.signal };
      const work = made.service.runGeneration(registry.load(KEY), readyRow() as any, settingsFor() as any, 'key', admin.id, job as any);
      return { ...made, runs, work, stop, state, finish };
    }

    it('is stopped when the job is stopped, and again when the first try does not get through', async () => {
      const { work, stop, runs } = running();
      const failed = expect(work).rejects.toMatchObject({ code: 'agent_failed' });
      runs.cancelRun.mockRejectedValueOnce(new Error('no database'));
      stop.abort(new Error('claim lost'));
      await failed;
      expect(runs.cancelRun).toHaveBeenCalledTimes(2);
      expect(runs.cancelRun).toHaveBeenCalledWith('run-2', admin.id);
    }, 20000);

    it('is stopped when its id cannot be recorded: nobody would find its model', async () => {
      const made = make(readyRow());
      Object.assign(made.suites, { assertEmbeddingsAvailable: jest.fn(), deleteGeneratedArtifacts: jest.fn().mockResolvedValue(undefined) });
      const runs: any = made.semanticModels;
      runs.startRun.mockResolvedValue({ run: { id: 'run-2' }, done: new Promise(() => undefined) });
      runs.cancelRun = jest.fn();
      made.prisma.benchmarkSuiteInstall.update.mockRejectedValue(new Error('no database'));
      const job = { stepStarted: jest.fn(), advance: jest.fn(), signal: new AbortController().signal };
      await expect(
        made.service.runGeneration(registry.load(KEY), readyRow() as any, settingsFor() as any, 'key', admin.id, job as any),
      ).rejects.toThrow('no database');
      expect(runs.cancelRun).toHaveBeenCalledWith('run-2', admin.id);
    });

    it('that a person cancels fails the generation, with no second cancel', async () => {
      const { work, state, finish, runs } = running();
      state.status = 'cancelled';
      finish();
      await expect(work).rejects.toMatchObject({ code: 'agent_failed' });
      expect(runs.cancelRun).not.toHaveBeenCalled();
    });
  });

  it('reuses a variant generated with the current settings: no agent run, nothing spent', async () => {
    const { service, semanticModels, prisma } = make(readyRow());
    const res = await service.generate(KEY, admin);
    expect(res).toMatchObject({ reused: true, status: 'ready', stale: false });
    expect(semanticModels.startRun).not.toHaveBeenCalled();
    expect(prisma.benchmarkSuiteInstall.updateMany).not.toHaveBeenCalled();
  });

  it('refuses without ontologies:write (403) and on a suite that is not ready (409)', async () => {
    await expect(make(readyRow()).service.generate(KEY, { ...admin, permissions: ['benchmarks:run'] })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(make(readyRow({ status: 'restoring' })).service.generate(KEY, admin)).rejects.toMatchObject({
      response: { code: 'SUITE_NOT_READY' },
    });
    await expect(make(readyRow({ suiteVersion: '0' })).service.generate(KEY, admin)).rejects.toMatchObject({
      response: { code: 'SUITE_VERSION_MISMATCH' },
    });
  });

  it('refuses a suite over several connections (#649)', async () => {
    const { service, prisma } = make(readyRow());
    await expect(service.generate('knecta-two-sources', admin)).rejects.toMatchObject({ response: { code: 'GENERATED_SEMANTICS_NOT_SUPPORTED' } });
    expect(prisma.benchmarkSuiteInstall.updateMany).not.toHaveBeenCalled();
  });

  it('requireCurrent: not generated, stale, or ready', async () => {
    await expect(make(readyRow({ generatedStatus: 'none', generatedOntologyId: null })).service.requireCurrent(KEY)).rejects.toMatchObject({
      response: { code: 'GENERATED_SEMANTICS_NOT_READY' },
    });
    await expect(make(readyRow(), { model: 'claude-opus-5-5' }).service.requireCurrent(KEY)).rejects.toMatchObject({
      response: { code: 'GENERATED_SEMANTICS_STALE' },
    });
    const ok = await make(readyRow()).service.requireCurrent(KEY);
    expect(ok).toMatchObject({ ontologyId: 'gen-onto', semanticModelId: 'gen-model', cacheKey: readyRow().generatedCacheKey });
    expect(ok.modelHash).toMatch(/^sha256:/);
  });

  it('status reports a variant made with other settings as stale', async () => {
    const status = await make(readyRow(), { model: 'claude-opus-5-5' }).service.status(KEY);
    expect(status).toMatchObject({ status: 'ready', stale: true, cost: { usd: 0.25, known: true } });
  });

  it('estimate: zero when cached, else the last run priced today, else unknown', async () => {
    expect(await make(readyRow()).service.estimate(KEY)).toMatchObject({ cached: true, usd: 0, basis: 'cached', lastCost: { usd: 0.25 } });

    const lastRun = { promptTokens: 1_000_000, completionTokens: 100_000, llmProvider: 'anthropic', llmModel: 'claude-sonnet-5-5' };
    const priced = await make(readyRow(), { model: 'claude-opus-5-5', lastRun }).service.estimate(KEY);
    expect(priced).toMatchObject({ cached: false, needsGeneration: true, basis: 'last_generation', known: true });
    expect(priced.usd).toBeCloseTo(2 + 1, 6); // $2/M in, $10/M out

    const unpriced = await make(readyRow(), { model: 'x', lastRun: { ...lastRun, llmModel: 'no-such-model' } }).service.estimate(KEY);
    expect(unpriced).toMatchObject({ known: false, basis: 'last_generation' });

    const own = make(readyRow(), { model: 'x', lastRun: { ...lastRun, llmModel: 'no-such-model' } });
    own.agent.modelFacts.mockResolvedValue([{ provider: 'anthropic', model: 'no-such-model', contextWindow: null, prices: { inputPerMTok: 7, outputPerMTok: 0 } }]);
    expect(await own.service.estimate(KEY)).toMatchObject({ known: true, usd: 7 });
    expect(own.agent.modelFacts.mock.calls).toEqual([['anthropic']]);

    const none = await make(readyRow({ generatedStatus: 'none', generatedRunId: null, generatedSettings: null })).service.estimate(KEY);
    expect(none).toMatchObject({ cached: false, needsGeneration: true, usd: null, known: false, basis: 'none', lastCost: null });
  });

  it.each([
    ['ready', { id: 'gen-onto', status: 'ready' }],
    ['failed', null],
  ])('a generation cut off without a job is %s again depending on the variant before it (#829)', async (status, ontology) => {
    const { runner, prisma } = make(readyRow());
    prisma.benchmarkSuiteInstall.findMany.mockResolvedValue([{ id: 'r1' }]);
    prisma.ontology.findUnique.mockResolvedValue(ontology);
    await runner.sweep('benchmark_generated');
    expect(prisma.benchmarkSuiteInstall.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', generatedStatus: { in: ['generating', 'uninstalling'] } },
      data: { generatedStatus: status, generatedErrorMessage: GENERATED_INTERRUPTED },
    });
  });
});

describe('ontologyForArm', () => {
  const suite = { connectionId: 'c', ontologyId: 'gold-onto', generatedOntologyId: 'gen-onto' };
  it('answers a generated arm on the generated ontology, others on the suite ontology', () => {
    expect(ontologyForArm({ semantics: 'generated' }, suite)).toBe('gen-onto');
    expect(ontologyForArm({ semantics: 'gold' }, suite)).toBe('gold-onto');
    expect(ontologyForArm({}, suite)).toBe('gold-onto');
  });
  it('never falls back to gold for a generated arm', () => {
    expect(() => ontologyForArm({ semantics: 'generated' }, { ...suite, generatedOntologyId: null })).toThrow(/no generated ontology/);
  });
});

describe('SuiteInstallService while generating', () => {
  const service = new SuiteInstallService(
    {
      benchmarkSuiteInstall: {
        findUnique: jest.fn().mockResolvedValue({ id: 'r', suiteKey: KEY, status: 'ready', ontologyId: 'o', semanticModelId: 's', connectionId: 'c', generatedStatus: 'generating' }),
      },
      benchmark: { count: jest.fn().mockResolvedValue(0) },
    } as any,
    { get: jest.fn() } as any,
    registry,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { getProvider: () => ({}) } as any,
    {} as any,
  );
  it('refuses restore, reload and uninstall with 409 SUITE_BUSY', async () => {
    for (const op of [() => service.restore(KEY, admin), () => service.reloadData(KEY, admin), () => service.uninstall(KEY, admin)]) {
      await expect(op()).rejects.toBeInstanceOf(ConflictException);
      await expect(op()).rejects.toMatchObject({ response: { code: 'SUITE_BUSY' } });
    }
  });
});
