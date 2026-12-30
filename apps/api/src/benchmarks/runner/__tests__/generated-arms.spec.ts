/**
 * BM.19 (#256): benchmark arms with semantics `generated`. The runner needs a
 * current generated variant, records `generated` as the semantics state when
 * every ontology arm uses it, and folds the generated model into the
 * semantics fingerprint. A schema_only arm cannot ask for it.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { BenchmarksService } from '../benchmarks.service';
import { FakePrisma } from './fake-prisma';
import type { StartBenchmarkInput } from '../start-benchmark.schema';
import { benchmarkConfigSchema } from '../../benchmarks.schemas';

jest.spyOn(metrics, 'getMeter').mockReturnValue({ createCounter: () => ({ add: () => undefined }) } as any);

const QUESTIONS = [{ id: 'q1', question: 'How many?', category: 'simple', referenceSql: 'SELECT 1 AS n' }];
const USER = { id: '00000000-0000-0000-0000-000000000001' };

function makeService(prisma: FakePrisma, generated: any, outOfDate: string | null = null) {
  const settings = {
    getSettings: jest.fn().mockResolvedValue({
      dataAgent: {},
      agentConfigs: { dataAgent: {} },
      benchmarks: { enabled: true, defaultTrials: 1, defaultBudgetUsd: 5, trialTimeoutSeconds: 60, healthMaxErrorRate: 0.05, maxArms: 6 },
    }),
  };
  const registry = { load: jest.fn().mockReturnValue({ manifest: { key: 'knecta-fixture', version: 3 }, questions: QUESTIONS }) };
  const suites = {
    get: jest.fn().mockResolvedValue({
      state: 'factory',
      install: { status: 'ready', suiteVersion: '3', dataFingerprint: 'data-1' },
      versionMismatch: false,
      semantics: { state: 'factory', currentModelHash: 'model-1', currentExamplesHash: 'ex-1' },
      ontology: { outOfDate },
    }),
  };
  const llm = { modelFacts: jest.fn().mockResolvedValue([]), getEnabledProviders: jest.fn().mockResolvedValue([{ type: 'openai', name: 'OpenAI' }]) };
  // An executor that never finishes: these tests look at the start only
  const executor = { run: () => new Promise(() => undefined) };
  return new BenchmarksService(prisma as any, registry as any, suites as any, executor as any, settings as any, llm as any, generated);
}

const input = (arms: StartBenchmarkInput['arms']): StartBenchmarkInput => ({ name: 'Gen', suiteKey: 'knecta-fixture', arms, orderSeed: 1 });
const current = { ontologyId: 'gen-onto', semanticModelId: 'gen-model', modelHash: 'sha256:gen', cacheKey: 'sha256:key' };

describe('BenchmarksService.start on a suite over several connections (#649)', () => {
  const start = async (arms: StartBenchmarkInput['arms']) => {
    const prisma = new FakePrisma();
    const generated = { requireCurrent: jest.fn() };
    const service = makeService(prisma, generated);
    (service as any).registry.load.mockReturnValue({ manifest: { key: 'knecta-two-sources', version: 3, sources: { list: [], crossingRelationships: [] } }, questions: QUESTIONS });
    try {
      await service.start({ ...input(arms), suiteKey: 'knecta-two-sources' }, USER);
    } finally {
      service.onModuleDestroy();
      expect(generated.requireCurrent).not.toHaveBeenCalled();
    }
    return prisma.benchmark.rows;
  };
  it('refuses schema_only and generated arms', async () => {
    await expect(start([{ label: 'Control', provider: 'openai', mode: 'schema_only' }])).rejects.toMatchObject({ response: { code: 'INVALID_BENCHMARK' } });
    await expect(start([{ label: 'Gen', provider: 'openai', semantics: 'generated' }])).rejects.toMatchObject({ response: { code: 'INVALID_BENCHMARK' } });
  });
  it('starts gold arms in both agent modes', async () => {
    const rows = await start([
      { label: 'Standard', provider: 'openai' },
      { label: 'Research', provider: 'openai', agentMode: 'deep_research' },
    ]);
    expect(rows).toHaveLength(1);
  });
});

describe('BenchmarksService.start with generated semantics', () => {
  it('needs a current generated variant: the 409 of requireCurrent reaches the caller', async () => {
    const generated = {
      requireCurrent: jest.fn().mockRejectedValue(new ConflictException({ code: 'GENERATED_SEMANTICS_STALE', message: 'regenerate' })),
    };
    const prisma = new FakePrisma();
    await expect(
      makeService(prisma, generated).start(input([{ label: 'Gen', provider: 'openai', semantics: 'generated' }]), USER),
    ).rejects.toMatchObject({ response: { code: 'GENERATED_SEMANTICS_STALE' } });
    expect(generated.requireCurrent).toHaveBeenCalledWith('knecta-fixture');
    expect(prisma.benchmark.rows).toHaveLength(0);
  });

  it('without the generated service, a generated arm is refused', async () => {
    const prisma = new FakePrisma();
    await expect(
      makeService(prisma, undefined).start(input([{ label: 'Gen', provider: 'openai', semantics: 'generated' }]), USER),
    ).rejects.toMatchObject({ response: { code: 'GENERATED_SEMANTICS_NOT_READY' } });
  });

  it('records semantics state "generated" when every ontology arm uses it, and stores the arm semantics', async () => {
    const generated = { requireCurrent: jest.fn().mockResolvedValue(current) };
    const prisma = new FakePrisma();
    // A gold ontology out of date does not block a benchmark that does not use it
    const service = makeService(prisma, generated, 'model_changed');
    await service.start(
      input([
        { label: 'Gen', provider: 'openai', semantics: 'generated' },
        { label: 'Control', provider: 'openai', mode: 'schema_only' },
      ]),
      USER,
    );
    const row = prisma.benchmark.rows[0];
    expect(row.semanticsState).toBe('generated');
    const config = benchmarkConfigSchema.parse(row.config);
    expect(config.arms.map((a) => [a.ref, a.mode, a.semantics ?? 'gold'])).toEqual([
      ['arm-1', 'ontology', 'generated'],
      ['arm-2', 'schema_only', 'gold'],
    ]);
    service.onModuleDestroy();
  });

  it('a mixed benchmark (gold and generated) keeps the gold state and a different fingerprint', async () => {
    const generated = { requireCurrent: jest.fn().mockResolvedValue(current) };
    const mixedPrisma = new FakePrisma();
    const mixed = makeService(mixedPrisma, generated);
    await mixed.start(
      input([
        { label: 'Gold', provider: 'openai' },
        { label: 'Gen', provider: 'openai', semantics: 'generated' },
      ]),
      USER,
    );
    mixed.onModuleDestroy();
    const goldPrisma = new FakePrisma();
    const goldOnly = makeService(goldPrisma, generated);
    await goldOnly.start(input([{ label: 'Gold', provider: 'openai' }]), USER);
    goldOnly.onModuleDestroy();

    expect(mixedPrisma.benchmark.rows[0].semanticsState).toBe('factory');
    expect(goldPrisma.benchmark.rows[0].semanticsState).toBe('factory');
    expect(mixedPrisma.benchmark.rows[0].semanticsFingerprint).not.toBe(goldPrisma.benchmark.rows[0].semanticsFingerprint);
    // gold only: the generated variant is not consulted
    expect(generated.requireCurrent).toHaveBeenCalledTimes(1);
  });

  it('a gold arm still needs an up-to-date gold ontology', async () => {
    const generated = { requireCurrent: jest.fn().mockResolvedValue(current) };
    await expect(
      makeService(new FakePrisma(), generated, 'model_changed').start(
        input([
          { label: 'Gold', provider: 'openai' },
          { label: 'Gen', provider: 'openai', semantics: 'generated' },
        ]),
        USER,
      ),
    ).rejects.toMatchObject({ response: { code: 'ONTOLOGY_OUT_OF_DATE' } });
  });

  it('a schema_only arm cannot use generated semantics', async () => {
    const generated = { requireCurrent: jest.fn() };
    await expect(
      makeService(new FakePrisma(), generated).start(
        input([{ label: 'Control', provider: 'openai', mode: 'schema_only', semantics: 'generated' }]),
        USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(generated.requireCurrent).not.toHaveBeenCalled();
    expect(
      benchmarkConfigSchema.safeParse({
        questionIds: ['q1'],
        arms: [{ ref: 'a', label: 'A', provider: 'openai', mode: 'schema_only', semantics: 'generated' }],
        trialsPerQuestion: 1,
        budgetUsd: 1,
        trialTimeoutSeconds: 60,
        orderSeed: 1,
      }).success,
    ).toBe(false);
  });
});
