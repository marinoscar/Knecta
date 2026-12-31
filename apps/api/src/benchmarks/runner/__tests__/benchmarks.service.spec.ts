/**
 * BM.9 (#246): the benchmark runner with a fake trial executor and an
 * in-memory Prisma that applies the runner's conditional writes for real.
 */
import { ConflictException, BadRequestException } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { BenchmarksService, CONSECUTIVE_ERROR_LIMIT } from '../benchmarks.service';
import { FakePrisma } from './fake-prisma';
import { isScorecardCurrent } from '../../scorecard';
import { computeSemanticsFingerprint } from '../../suites/semantics-fingerprint';
import type { StartBenchmarkInput } from '../start-benchmark.schema';

type Verdict = 'pass' | 'fail' | 'error';
interface Behaviour {
  verdict?: Verdict;
  reason?: string | null;
  cost?: number;
  /** Return a promise to delay (or never finish) the trial. */
  wait?: () => Promise<void>;
  /** Called after the trial's result is written. */
  after?: () => void;
}

const QUESTIONS = [
  { id: 'q1', question: 'How many?', category: 'simple', referenceSql: 'SELECT 1 AS n' },
  { id: 'q2', question: 'By region?', category: 'join_2', referenceSql: 'SELECT 1 AS n' },
  { id: 'f1', question: 'And last year?', category: 'follow_up', followUpOf: 'q2', referenceSql: 'SELECT 1 AS n' },
  { id: 'c1', question: 'Weather?', category: 'cannot_answer', expect: 'cannot_answer' },
];

const counters: Array<{ name: string; n: number; attrs?: Record<string, unknown> }> = [];
jest.spyOn(metrics, 'getMeter').mockReturnValue({
  createCounter: (name: string) => ({ add: (n: number, attrs?: Record<string, unknown>) => counters.push({ name, n, attrs }) }),
} as any);

/** Writes like the real executor: conditional on the trial still running. */
class FakeExecutor {
  calls: Array<{ trialId: string; questionId: string; armRef: string; trialIndex: number; timeoutMs: number }> = [];
  constructor(
    private readonly prisma: FakePrisma,
    private readonly behave: (callNo: number, trial: any) => Behaviour = () => ({}),
  ) {}

  async run(trial: any, ctx: any) {
    this.calls.push({ trialId: trial.id, questionId: trial.questionId, armRef: trial.armRef, trialIndex: trial.trialIndex, timeoutMs: ctx.timeoutMs });
    const b = this.behave(this.calls.length, trial);
    await this.prisma.benchmarkTrial.updateMany({ where: { id: trial.id, status: { in: ['pending', 'running'] } }, data: { status: 'running' } });
    if (b.wait) await b.wait();
    const verdict = b.verdict ?? 'pass';
    const failureReason = b.reason ?? (verdict === 'error' ? 'provider_error' : verdict === 'fail' ? 'wrong_result' : null);
    await this.prisma.benchmarkTrial.updateMany({
      where: { id: trial.id, status: 'running' },
      data: { status: 'completed', verdict, failureReason, costUsd: b.cost ?? 0.1, costKnown: true, durationMs: 1000, llmCalls: 3 },
    });
    b.after?.();
    return { trialId: trial.id, grade: { verdict, failureReason, checks: [] }, costUsd: b.cost ?? 0.1, costKnown: true } as any;
  }
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => new Promise((r) => setImmediate(r));
async function until(cond: () => boolean | Promise<boolean>, ms = 2000) {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('condition not met');
    await tick();
  }
}

function deps(opts: { outOfDate?: string | null; maxArms?: number; research?: Record<string, unknown> } = {}) {
  const settings = {
    getSettings: jest.fn().mockResolvedValue({
      dataAgent: {
        fastPath: { enabled: true },
        ...(opts.research ? { research: opts.research } : {}),
      },
      agentConfigs: { dataAgent: { openai: { model: 'gpt-5' } } },
      benchmarks: {
        enabled: true,
        defaultTrials: 2,
        defaultBudgetUsd: 20,
        trialTimeoutSeconds: 180,
        healthMaxErrorRate: 0.05,
        maxArms: opts.maxArms ?? 6,
      },
    }),
  };
  const registry = { load: jest.fn().mockReturnValue({ manifest: { key: 'knecta-fixture', version: 3 }, questions: QUESTIONS }) };
  const suites = {
    get: jest.fn().mockResolvedValue({
      state: 'modified',
      install: { status: 'ready', suiteVersion: '3', dataFingerprint: 'data-1' },
      versionMismatch: false,
      semantics: { state: 'modified', currentModelHash: 'model-1', currentExamplesHash: 'ex-1' },
      ontology: { outOfDate: opts.outOfDate ?? null },
    }),
  };
  const llm = { modelFacts: jest.fn().mockResolvedValue([]), getEnabledProviders: jest.fn().mockResolvedValue([{ type: 'openai', name: 'OpenAI' }, { type: 'anthropic', name: 'Anthropic' }]) };
  return { settings, registry, suites, llm };
}

function makeService(prisma: FakePrisma, executor: FakeExecutor, d = deps()) {
  const service = new BenchmarksService(prisma as any, d.registry as any, d.suites as any, executor as any, d.settings as any, d.llm as any);
  service.retryDelayMs = 1;
  return service;
}

const USER = { id: '00000000-0000-0000-0000-000000000001' };
const input = (over: Partial<StartBenchmarkInput> = {}): StartBenchmarkInput => ({
  name: 'Nightly',
  suiteKey: 'knecta-fixture',
  arms: [
    { label: 'GPT', provider: 'openai', model: 'gpt-5-mini' },
    { label: 'Claude', provider: 'anthropic' },
  ],
  trialsPerQuestion: 2,
  orderSeed: 11,
  ...over,
});
const TOTAL = QUESTIONS.length * 2 * 2; // questions × arms × trials

const trials = (prisma: FakePrisma) => [...prisma.benchmarkTrial.rows].sort((a, b) => a.slot - b.slot);

beforeEach(() => {
  counters.length = 0;
});

describe('BenchmarksService.start', () => {
  it('records config, snapshot, semantics and commit, creates every trial and audits', async () => {
    process.env.KNECTA_GIT_SHA = 'abc1234';
    const prisma = new FakePrisma();
    const gate = deferred();
    const service = makeService(prisma, new FakeExecutor(prisma, () => ({ wait: () => gate.promise })));

    const b = await service.start(input(), USER);
    expect(b.status).toBe('queued');
    const row = prisma.benchmark.rows[0];
    expect(row.config).toMatchObject({ questionIds: ['q1', 'q2', 'f1', 'c1'], trialsPerQuestion: 2, budgetUsd: 20, trialTimeoutSeconds: 180, orderSeed: 11 });
    expect(row.config.arms.map((a: any) => a.ref)).toEqual(['arm-1', 'arm-2']);
    expect(row.settingsSnapshot).toMatchObject({
      dataAgent: { fastPath: { enabled: true } },
      agentConfigs: { dataAgent: { openai: { model: 'gpt-5' } } },
      benchmarks: { healthMaxErrorRate: 0.05 },
    });
    expect(row.semanticsState).toBe('modified');
    expect(row.semanticsFingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    // The same helper the component checks use (BM.11)
    expect(row.semanticsFingerprint).toBe(
      computeSemanticsFingerprint({
        suiteKey: 'knecta-fixture',
        suiteVersion: '3',
        modelHash: 'model-1',
        examplesHash: 'ex-1',
        dataFingerprint: 'data-1',
      }),
    );
    expect(row.commit).toBe('abc1234');
    expect(row.suiteVersion).toBe('3');
    expect(prisma.benchmarkTrial.rows).toHaveLength(TOTAL);
    expect(prisma.benchmarkTrial.rows.find((t) => t.questionId === 'c1')!.expectedOutcome).toBe('cannot_answer');
    expect(prisma.benchmarkTrial.rows.find((t) => t.questionId === 'q1')!.expectedOutcome).toBe('answer');
    expect(prisma.auditEvent.rows).toEqual([
      expect.objectContaining({ action: 'benchmark.started', targetType: 'benchmark', targetId: b.id, actorUserId: USER.id }),
    ]);
    expect(JSON.stringify(prisma.auditEvent.rows[0].meta)).not.toMatch(/How many/);
    expect(counters).toContainEqual({ name: 'app.benchmarks.started', n: 1, attrs: undefined });

    gate.resolve();
    await service.waitForIdle(b.id);
    delete process.env.KNECTA_GIT_SHA;
  });

  it('keeps the stated prices of the arms\' models in the snapshot, and nothing without any (#1390)', async () => {
    const d = deps();
    const started = async () => {
      const prisma = new FakePrisma();
      const service = makeService(prisma, new FakeExecutor(prisma), d);
      await service.waitForIdle((await service.start(input(), USER)).id);
      return prisma.benchmark.rows[0].settingsSnapshot.benchmarks;
    };
    expect(await started()).not.toHaveProperty('modelPrices');
    const prices = { inputPerMTok: 3, outputPerMTok: 4 };
    d.llm.modelFacts.mockImplementation(async (provider: string) => (provider === 'openai' ? [{ provider, model: 'gpt-5-mini', contextWindow: 9, prices }] : []));
    expect((await started()).modelPrices).toEqual([{ provider: 'openai', model: 'gpt-5-mini', ...prices }]);
  });

  it('keeps the registered models of the arms in the snapshot, and their id and name on the arm (#1395)', async () => {
    const d = deps();
    const modelId = '7d3c4e8a-0b0e-4a43-9d3c-2f8a5a7c1e01';
    const pinned = { model: 'gpt-5-mini', name: 'Fast model', provider: { id: 'p1', type: 'openai', name: 'Main account' }, prices: null, facts: [] };
    const readModelToPin = jest.fn().mockResolvedValue(pinned);
    Object.assign(d.llm, { readModelToPin });
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma), d);
    const arms = [
      { label: 'Fast', modelId },
      { label: 'Fast (control)', modelId, mode: 'schema_only' as const },
      { label: 'Named', provider: 'openai', model: 'gpt-5-mini' },
    ];
    const { id } = await service.start(input({ arms } as any), USER);
    await service.waitForIdle(id);
    const row = prisma.benchmark.rows[0];
    expect(row.config.arms[0]).toMatchObject({ ref: 'arm-1', provider: 'openai', model: 'gpt-5-mini', modelId, modelName: 'Fast model' });
    expect(row.config.arms[2]).not.toHaveProperty('modelId');
    expect(row.settingsSnapshot.models).toEqual({ [modelId]: pinned });
    expect(readModelToPin).toHaveBeenCalledTimes(1);
    // The control arm is the twin of the arm on the same registered model, not of the one that names it by hand
    const { ontologyLift } = (await service.getScorecard(id)) as any;
    expect(ontologyLift.map((l: any) => [l.controlArmRef, l.ontologyArmRef])).toEqual([['arm-2', 'arm-1']]);

    readModelToPin.mockResolvedValue(null);
    await expect(service.start(input({ arms } as any), USER)).rejects.toMatchObject({ response: { code: 'MODEL_NOT_FOUND' } });
    readModelToPin.mockResolvedValue('provider_off');
    await expect(service.start(input({ arms } as any), USER)).rejects.toMatchObject({ response: { code: 'PROVIDER_NOT_CONFIGURED' } });
    await expect(service.start(input({ arms: [{ label: 'Both', modelId, provider: 'openai' }] } as any), USER)).rejects.toMatchObject({ response: { code: 'INVALID_BENCHMARK' } });
    expect(prisma.benchmark.rows).toHaveLength(1);
  });

  it.each([
    ['no stored block', undefined, true, true],
    ['the switch off', { openaiResponsesApi: { enabled: false } }, false, true],
    ['the Azure OpenAI switch off', { azureOpenaiResponsesApi: { enabled: false } }, true, false],
  ])('keeps the APIs OpenAI and Azure OpenAI were called through in the snapshot: %s (#1562, #1563)', async (_name, llm, openai, azure) => {
    const d = deps();
    d.settings.getSettings.mockResolvedValue({ ...(await d.settings.getSettings()), llm });
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma), d);
    await service.waitForIdle((await service.start(input(), USER)).id);
    expect(prisma.benchmark.rows[0].settingsSnapshot.llm).toEqual({ openaiResponsesApi: { enabled: openai }, azureOpenaiResponsesApi: { enabled: azure } });
  });

  it('returns 409 BENCHMARK_RUNNING while another benchmark is queued or running', async () => {
    const prisma = new FakePrisma();
    const gate = deferred();
    const service = makeService(prisma, new FakeExecutor(prisma, () => ({ wait: () => gate.promise })));
    const first = await service.start(input(), USER);

    const second = service.start(input({ name: 'Second' }), USER);
    await expect(second).rejects.toBeInstanceOf(ConflictException);
    await expect(second).rejects.toMatchObject({ response: { code: 'BENCHMARK_RUNNING' } });
    expect(prisma.benchmark.rows).toHaveLength(1);

    gate.resolve();
    await service.waitForIdle(first.id);
    // Once it has ended, a new one may start.
    await expect(service.start(input({ name: 'Third' }), USER)).resolves.toMatchObject({ status: 'queued' });
    await service.waitForIdle(prisma.benchmark.rows[1].id);
  });

  it('two concurrent starts: exactly one wins', async () => {
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma));
    const results = await Promise.allSettled([service.start(input(), USER), service.start(input(), USER)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(prisma.benchmark.rows).toHaveLength(1);
    await service.waitForIdle(prisma.benchmark.rows[0].id);
  });

  it('refuses an out-of-date ontology, an unknown provider, too many arms, duplicate labels and unknown questions', async () => {
    const prisma = new FakePrisma();
    const ex = new FakeExecutor(prisma);
    await expect(makeService(prisma, ex, deps({ outOfDate: 'model_changed' })).start(input(), USER)).rejects.toMatchObject({
      response: { code: 'ONTOLOGY_OUT_OF_DATE' },
    });
    const service = makeService(prisma, ex, deps({ maxArms: 2 }));
    await expect(service.start(input({ arms: [{ label: 'X', provider: 'mistral' }] }), USER)).rejects.toMatchObject({
      response: { code: 'PROVIDER_NOT_CONFIGURED' },
    });
    await expect(
      service.start(input({ arms: [1, 2, 3].map((i) => ({ label: `A${i}`, provider: 'openai' })) }), USER),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.start(input({ arms: [{ label: 'Same', provider: 'openai' }, { label: 'same', provider: 'anthropic' }] }), USER),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.start(input({ questionIds: ['nope'] }), USER)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.benchmark.rows).toHaveLength(0);
  });

  it('refuses deep_research on a schema_only arm with 400 (DA4.15)', async () => {
    const prisma = new FakePrisma();
    await expect(
      makeService(prisma, new FakeExecutor(prisma)).start(
        input({ arms: [{ label: 'Control', provider: 'openai', mode: 'schema_only', agentMode: 'deep_research' }] }),
        USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.benchmark.rows).toHaveLength(0);
  });

  it.each([
    ['default settings', undefined],
    ['a stored research.enabled: false (#540)', { enabled: false }],
  ])('stores a deep_research arm with %s; an arm with no agentMode stays standard (DA4.15)', async (_name, research) => {
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma), deps({ research }));
    const b = await service.start(
      input({ arms: [{ label: 'GPT', provider: 'openai' }, { label: 'GPT research', provider: 'openai', agentMode: 'deep_research' }] }),
      USER,
    );
    const arms = prisma.benchmark.rows[0].config.arms;
    expect(arms[0]).not.toHaveProperty('agentMode');
    expect(arms[1].agentMode).toBe('deep_research');
    await service.waitForIdle(b.id);
  });

  describe('trial timeout per arm (DRD.2, #448)', () => {
    const arms = [
      { label: 'GPT', provider: 'openai' },
      { label: 'GPT research', provider: 'openai', agentMode: 'deep_research' as const },
    ];

    it('a deep_research arm records and gets max(trialTimeoutSeconds, maxDurationSeconds + 60); a standard arm keeps trialTimeoutSeconds', async () => {
      const prisma = new FakePrisma();
      const executor = new FakeExecutor(prisma);
      const service = makeService(prisma, executor, deps({ research: { maxDurationSeconds: 300 } }));
      const b = await service.start(input({ arms, trialTimeoutSeconds: 180 }), USER);
      const config = prisma.benchmark.rows[0].config;
      expect(config.trialTimeoutSeconds).toBe(180);
      expect(config.arms[0]).not.toHaveProperty('trialTimeoutSeconds');
      expect(config.arms[1].trialTimeoutSeconds).toBe(360);
      await service.waitForIdle(b.id);
      const byArm = new Map(executor.calls.map((c) => [c.armRef, c.timeoutMs]));
      expect(byArm.get('arm-1')).toBe(180_000);
      expect(byArm.get('arm-2')).toBe(360_000);
    });

    it('keeps a longer trialTimeoutSeconds for a deep_research arm', async () => {
      const prisma = new FakePrisma();
      const executor = new FakeExecutor(prisma);
      const service = makeService(prisma, executor, deps({ research: { maxDurationSeconds: 60 } }));
      const b = await service.start(input({ arms, trialTimeoutSeconds: 600 }), USER);
      expect(prisma.benchmark.rows[0].config.arms[1].trialTimeoutSeconds).toBe(600);
      await service.waitForIdle(b.id);
      expect(new Set(executor.calls.map((c) => c.timeoutMs))).toEqual(new Set([600_000]));
    });
  });

  it('adds the parent of a selected follow-up', async () => {
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma));
    const b = await service.start(input({ questionIds: ['f1'] }), USER);
    expect(prisma.benchmark.rows[0].config.questionIds).toEqual(['q2', 'f1']);
    await service.waitForIdle(b.id);
  });
});

describe('BenchmarksService advance loop', () => {
  it('runs every trial once, in slot order, and completes with a cached scorecard', async () => {
    const prisma = new FakePrisma();
    const executor = new FakeExecutor(prisma, (n) => ({ verdict: n % 4 === 0 ? 'fail' : 'pass', cost: 0.25 }));
    const service = makeService(prisma, executor);
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);

    const row = prisma.benchmark.rows[0];
    expect(row.status).toBe('completed');
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(row.completedAt).toBeInstanceOf(Date);
    expect(Number(row.spentUsd)).toBeCloseTo(TOTAL * 0.25);
    expect(trials(prisma).every((t) => t.status === 'completed')).toBe(true);
    // Slot order, each trial once
    expect(executor.calls.map((c) => c.trialId)).toEqual(trials(prisma).map((t) => t.id));
    // Follow-up right after its parent (same arm and attempt)
    for (const t of trials(prisma).filter((x) => x.questionId === 'f1')) {
      const prev = trials(prisma)[t.slot - 1];
      expect([prev.questionId, prev.armRef, prev.trialIndex]).toEqual(['q2', t.armRef, t.trialIndex]);
    }
    expect(executor.calls[0].timeoutMs).toBe(180_000);
    // Scorecard cached
    expect(isScorecardCurrent(row.summary)).toBe(true);
    expect(row.summary.arms).toHaveLength(2);
    const sc = await service.getScorecard(b.id);
    expect(sc).toEqual(row.summary);
    // Trial counters by verdict
    const byVerdict = (v: string) => counters.filter((c) => c.name === 'app.benchmarks.trials' && c.attrs?.verdict === v).reduce((s, c) => s + c.n, 0);
    expect(byVerdict('pass') + byVerdict('fail')).toBe(TOTAL);
    expect(byVerdict('fail')).toBe(TOTAL / 4);
  });

  it('stops at the budget: the rest is skipped and the benchmark completes', async () => {
    const prisma = new FakePrisma();
    const executor = new FakeExecutor(prisma, () => ({ cost: 1 }));
    const service = makeService(prisma, executor);
    const b = await service.start(input({ budgetUsd: 3 }), USER);
    await service.waitForIdle(b.id);

    expect(prisma.benchmark.rows[0].status).toBe('completed');
    expect(executor.calls).toHaveLength(3);
    const skipped = trials(prisma).filter((t) => t.status === 'skipped');
    expect(skipped).toHaveLength(TOTAL - 3);
    expect(skipped.every((t) => t.verdict === 'skipped' && t.failureReason === 'budget_reached')).toBe(true);
    expect(Number(prisma.benchmark.rows[0].spentUsd)).toBe(3);
  });

  it('fails after five errors in a row and skips the rest', async () => {
    const prisma = new FakePrisma();
    const executor = new FakeExecutor(prisma, () => ({ verdict: 'error' }));
    const service = makeService(prisma, executor);
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);

    const row = prisma.benchmark.rows[0];
    expect(row.status).toBe('failed');
    expect(row.errorMessage).toMatch(/5 trials in a row/);
    expect(executor.calls).toHaveLength(CONSECUTIVE_ERROR_LIMIT);
    expect(trials(prisma).filter((t) => t.status === 'skipped' && t.failureReason === 'error_limit')).toHaveLength(TOTAL - 5);
    expect(isScorecardCurrent(row.summary)).toBe(true);
  });

  it('does not fail when the errors are not in a row', async () => {
    const prisma = new FakePrisma();
    const executor = new FakeExecutor(prisma, (n) => ({ verdict: n % 5 === 0 ? 'pass' : 'error' }));
    const service = makeService(prisma, executor);
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);
    expect(prisma.benchmark.rows[0].status).toBe('completed');
    expect(executor.calls).toHaveLength(TOTAL);
  });

  it.each([
    ['demoted', { isActive: true, userRoles: [{ role: { name: 'contributor' } }] }],
    ['deactivated', { isActive: false, userRoles: [{ role: { name: 'admin' } }] }],
    ['deleted', null],
  ])('ends failed when the person who started it is %s during the run (ACC.7, #1381)', async (_case, after) => {
    const prisma = new FakePrisma();
    const executor = new FakeExecutor(prisma, (n) => ({
      after: () => {
        if (n === 2) prisma.user = { findUnique: async ({ where }) => after && { id: where.id, ...after } };
      },
    }));
    const service = makeService(prisma, executor);
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);

    expect(prisma.benchmark.rows[0].status).toBe('failed');
    expect(prisma.benchmark.rows[0].errorMessage).toBe('The person who started this benchmark is no longer an active administrator');
    // The two that ran keep their result; no trial starts after that
    expect(executor.calls).toHaveLength(2);
    expect(trials(prisma).slice(0, 2).map((t) => t.status)).toEqual(['completed', 'completed']);
    const rest = trials(prisma).slice(2);
    expect(rest).toHaveLength(TOTAL - 2);
    expect(rest.every((t) => t.status === 'skipped' && t.verdict === 'skipped' && t.failureReason === 'starter_not_administrator')).toBe(true);
  });

  it('cancel mid-run: cancelled, the running trial stopped, pending ones skipped, audited', async () => {
    const prisma = new FakePrisma();
    const gate = deferred();
    const executor = new FakeExecutor(prisma, (n) => (n === 3 ? { wait: () => gate.promise } : {}));
    const service = makeService(prisma, executor);
    const b = await service.start(input(), USER);
    await until(() => executor.calls.length === 3);
    const runningId = executor.calls[2].trialId;

    const cancelled = await service.cancel(b.id, USER);
    expect(cancelled.status).toBe('cancelled');
    await service.waitForIdle(b.id);

    // The stuck trial finishes late: its result is discarded.
    gate.resolve();
    await tick();
    await tick();
    const running = prisma.benchmarkTrial.rows.find((t) => t.id === runningId)!;
    expect(running).toMatchObject({ status: 'skipped', verdict: 'skipped', failureReason: 'cancelled' });
    expect(executor.calls).toHaveLength(3);
    expect(trials(prisma).filter((t) => t.status === 'completed')).toHaveLength(2);
    expect(trials(prisma).filter((t) => t.status === 'skipped')).toHaveLength(TOTAL - 2);
    expect(prisma.auditEvent.rows.map((a) => a.action)).toEqual(['benchmark.started', 'benchmark.cancelled']);
    expect(prisma.auditEvent.rows[1].meta).toEqual({ completedTrials: 2, skippedTrials: TOTAL - 2 });
    expect(isScorecardCurrent(prisma.benchmark.rows[0].summary)).toBe(true);
    // Cancelling again is harmless; an ended benchmark cannot be cancelled
    await expect(service.cancel(b.id, USER)).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('cancel of a completed benchmark is 409', async () => {
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma));
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);
    await expect(service.cancel(b.id, USER)).rejects.toMatchObject({ response: { code: 'BENCHMARK_NOT_LIVE' } });
  });

  it('a trial the executor reports as timed out is an error and the run goes on', async () => {
    const prisma = new FakePrisma();
    const executor = new FakeExecutor(prisma, (n) => (n === 1 ? { verdict: 'error', reason: 'timeout' } : {}));
    const service = makeService(prisma, executor);
    const b = await service.start(input({ trialTimeoutSeconds: 30 }), USER);
    await service.waitForIdle(b.id);
    expect(executor.calls[0].timeoutMs).toBe(30_000);
    expect(trials(prisma)[0]).toMatchObject({ status: 'completed', verdict: 'error', failureReason: 'timeout' });
    expect(prisma.benchmark.rows[0].status).toBe('completed');
  });

  it('a trial stuck past the timeout guard is stopped as an error (timeout); its late result is discarded', async () => {
    const prisma = new FakePrisma();
    const gate = deferred();
    const executor = new FakeExecutor(prisma, (n) => (n === 2 ? { wait: () => gate.promise } : {}));
    const service = makeService(prisma, executor);
    (service as any).guardMs = () => 30;
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);

    const stuck = trials(prisma)[1];
    expect(stuck).toMatchObject({ status: 'completed', verdict: 'error', failureReason: 'timeout' });
    gate.resolve();
    await tick();
    expect(prisma.benchmarkTrial.rows.find((t) => t.id === stuck.id)).toMatchObject({ verdict: 'error', failureReason: 'timeout' });
    expect(prisma.benchmark.rows[0].status).toBe('completed');
    expect(executor.calls).toHaveLength(TOTAL);
  });

  it('getScorecard is live while the benchmark runs and not cached', async () => {
    const prisma = new FakePrisma();
    const gate = deferred();
    const executor = new FakeExecutor(prisma, (n) => (n === 4 ? { wait: () => gate.promise } : {}));
    const service = makeService(prisma, executor);
    const b = await service.start(input(), USER);
    await until(() => executor.calls.length === 4);
    const sc = await service.getScorecard(b.id);
    expect(sc.progress.byVerdict.pass).toBe(3);
    expect(prisma.benchmark.rows[0].summary).toBeNull();
    gate.resolve();
    await service.waitForIdle(b.id);
  });

  it('recomputes a cached scorecard of another version', async () => {
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma));
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);
    prisma.benchmark.rows[0].summary = { format: 'benchmark-scorecard', version: 0 };
    const sc = await service.getScorecard(b.id);
    expect(isScorecardCurrent(sc)).toBe(true);
    expect(isScorecardCurrent(prisma.benchmark.rows[0].summary)).toBe(true);
  });
  it('ends the benchmark failed with runner_gave_up when its loop fails too often in a row (#829)', async () => {
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma));
    service.maxLoopFailures = 3;
    const step = jest.spyOn(service as any, 'step').mockImplementation(async () => {
      // The pass that failed left a trial going
      trials(prisma)[0].status = 'running';
      throw new Error('database unreachable');
    });

    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);

    expect(step).toHaveBeenCalledTimes(3);
    expect(prisma.benchmark.rows[0]).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('gave up after 3') });
    const [running, ...pending] = trials(prisma);
    expect(running).toMatchObject({ status: 'completed', verdict: 'error', failureReason: 'runner_gave_up' });
    expect(pending.every((t) => t.status === 'skipped' && t.failureReason === 'runner_gave_up')).toBe(true);
  });
});

describe('BenchmarksService crash and resume', () => {
  it('killed between trials: a new instance resumes on bootstrap and no trial runs twice', async () => {
    const prisma = new FakePrisma();
    let first!: BenchmarksService;
    const ex1 = new FakeExecutor(prisma, (n) => {
      // The process stops right after trial 5 is written: between trials.
      return { cost: 0.5, after: n === 5 ? () => first.onModuleDestroy() : undefined };
    });
    first = makeService(prisma, ex1);
    const b = await first.start(input(), USER);
    await first.waitForIdle(b.id);

    expect(ex1.calls).toHaveLength(5);
    expect(prisma.benchmark.rows[0].status).toBe('running');
    expect(trials(prisma).filter((t) => t.status === 'pending')).toHaveLength(TOTAL - 5);

    const ex2 = new FakeExecutor(prisma, () => ({ cost: 0.5 }));
    const second = makeService(prisma, ex2);
    await second.onApplicationBootstrap();
    await second.waitForIdle(b.id);

    expect(prisma.benchmark.rows[0].status).toBe('completed');
    const ran = [...ex1.calls, ...ex2.calls].map((c) => c.trialId);
    expect(new Set(ran).size).toBe(ran.length);
    expect(ran).toHaveLength(TOTAL);
    expect(ran).toEqual(trials(prisma).map((t) => t.id));
    expect(Number(prisma.benchmark.rows[0].spentUsd)).toBeCloseTo(TOTAL * 0.5);
  });

  it('killed mid-trial: the interrupted trial is an error, never run again, and the run continues', async () => {
    const prisma = new FakePrisma();
    let first!: BenchmarksService;
    const never = new Promise<void>(() => undefined);
    const ex1 = new FakeExecutor(prisma, (n) => (n === 3 ? { wait: () => never } : {}));
    first = makeService(prisma, ex1);
    const b = await first.start(input(), USER);
    await until(() => ex1.calls.length === 3);
    first.onModuleDestroy(); // the process dies with trial 3 in flight
    await first.waitForIdle(b.id);
    const interruptedId = ex1.calls[2].trialId;
    expect(prisma.benchmarkTrial.rows.find((t) => t.id === interruptedId)!.status).toBe('running');

    const ex2 = new FakeExecutor(prisma);
    const second = makeService(prisma, ex2);
    await second.onApplicationBootstrap();
    await second.waitForIdle(b.id);

    expect(prisma.benchmarkTrial.rows.find((t) => t.id === interruptedId)).toMatchObject({
      status: 'completed',
      verdict: 'error',
      failureReason: 'interrupted',
    });
    expect(ex2.calls.map((c) => c.trialId)).not.toContain(interruptedId);
    const ran = [...ex1.calls, ...ex2.calls].map((c) => c.trialId);
    expect(new Set(ran).size).toBe(TOTAL);
    expect(ran).toHaveLength(TOTAL);
    expect(prisma.benchmark.rows[0].status).toBe('completed');
  });

  it('bootstrap caches the scorecard of a benchmark that ended without one', async () => {
    const prisma = new FakePrisma();
    const service = makeService(prisma, new FakeExecutor(prisma));
    const b = await service.start(input(), USER);
    await service.waitForIdle(b.id);
    prisma.benchmark.rows[0].summary = null;
    await makeService(prisma, new FakeExecutor(prisma)).onApplicationBootstrap();
    expect(isScorecardCurrent(prisma.benchmark.rows[0].summary)).toBe(true);
  });
});
