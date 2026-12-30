/**
 * DRD.2 (#448): the estimate basis of Deep research arms, through the service
 * with mocked dependencies (no database).
 */
import { BenchmarksApiService } from '../benchmarks-api.service';
import { DEFAULT_TRIAL_PROFILE } from '../estimate';

const QUESTIONS = [
  { id: 'q1', category: 'simple' },
  { id: 'q2', category: 'simple' },
];

function makeService(opts: { facts?: unknown[]; prices?: unknown[]; benchmarks?: any[]; trialsByBenchmark?: Record<string, any[]>; research?: Record<string, unknown> } = {}) {
  const prisma = {
    benchmark: { findMany: jest.fn().mockResolvedValue(opts.benchmarks ?? []) },
    benchmarkTrial: {
      findMany: jest.fn(({ where }: any) => Promise.resolve(opts.trialsByBenchmark?.[where.benchmarkId] ?? [])),
    },
  };
  const registry = { load: jest.fn().mockReturnValue({ manifest: { key: 'knecta-fixture' }, questions: QUESTIONS }) };
  const settings = {
    getSettings: jest.fn().mockResolvedValue({
      dataAgent: { research: { maxLlmCalls: 50, maxDurationSeconds: 400, budgetUsd: 3, ...(opts.research ?? {}) } },
      agentConfigs: {},
      benchmarks: { defaultTrials: 1, defaultBudgetUsd: 20, prices: opts.prices ?? [] },
    }),
  };
  const llm = { modelFacts: jest.fn().mockResolvedValue(opts.facts ?? []), getEnabledProviders: jest.fn().mockResolvedValue([{ type: 'openai', name: 'OpenAI', model: 'gpt-4o-mini' }]) };
  const generated = { estimate: jest.fn() };
  return new BenchmarksApiService(prisma as any, registry as any, {} as any, settings as any, llm as any, generated as any);
}

const row = (armRef: string, n: number) => ({ armRef, promptTokens: n * 1000, completionTokens: n * 100, llmCalls: n, durationMs: n * 1000 });
const config = (arms: any[]) => ({ questionIds: ['q1'], arms, trialsPerQuestion: 1, budgetUsd: 5, trialTimeoutSeconds: 180, orderSeed: 1 });

describe('BenchmarksApiService.estimate: Deep research basis (DRD.2)', () => {
  it('no research arm: no basis.research (the response is as before)', async () => {
    const e = await makeService().estimate({ suite: 'knecta-fixture', arms: [{ provider: 'openai', mode: 'ontology' }] } as any);
    expect(e.basis.source).toBe('pack_defaults');
    expect(e.basis).not.toHaveProperty('research');
  });

  it('prices an arm as stated for the model, unless benchmarks.prices has it (#1390)', async () => {
    const dto = { suite: 'knecta-fixture', arms: [{ provider: 'openai', mode: 'ontology', model: 'own' }, { provider: 'openai', mode: 'ontology', model: 'gpt-4o-mini' }] } as any;
    const facts = [{ provider: 'openai', model: 'own', contextWindow: null, prices: { inputPerMTok: 1000, outputPerMTok: 1000 } }];
    const known = async (opts: object) => (await makeService(opts).estimate(dto)).perArm.map((arm) => arm.spendUsd);
    const none = await known({});
    const stated = await known({ facts });
    const settings = await known({ facts, prices: [{ provider: 'openai', model: 'own', inputPerMTok: 2000, outputPerMTok: 2000 }] });
    expect(stated[1]).toEqual(none[1]);
    expect(stated[0]).not.toEqual(none[0]);
    expect(settings[0]!.low).toBeCloseTo(stated[0]!.low * 2, 6);
  });

  it('no research history: priced from the research caps, and basis.research says so', async () => {
    const e = await makeService().estimate({
      suite: 'knecta-fixture',
      arms: [{ provider: 'openai', mode: 'ontology', agentMode: 'deep_research' }],
    } as any);
    expect(e.basis.research).toMatchObject({ source: 'research_caps', benchmarkId: null, spendCeilingUsd: 3 });
    expect(e.basis.research!.description).toContain('maxLlmCalls');
    expect(e.basis.research!.profile.p90.llmCalls).toBe(50);
    expect(e.basis.research!.profile.p90.durationMs).toBe(400_000);
    expect(e.basis.research!.profile.median).toEqual(DEFAULT_TRIAL_PROFILE.median);
    expect(e.perArm[0].agentMode).toBe('deep_research');
    expect(e.durationSeconds.high).toBe(2 * 400);
  });

  it('research history: research trials priced on their own and kept out of the Standard profile', async () => {
    const svc = makeService({
      benchmarks: [
        {
          id: 'b1',
          name: 'Mixed',
          completedAt: new Date('2026-12-20T00:00:00Z'),
          config: config([
            { ref: 'arm-1', label: 'Std', provider: 'openai', mode: 'ontology' },
            { ref: 'arm-2', label: 'Res', provider: 'openai', mode: 'ontology', agentMode: 'deep_research', trialTimeoutSeconds: 360 },
          ]),
        },
      ],
      trialsByBenchmark: { b1: [row('arm-1', 2), row('arm-1', 2), row('arm-2', 30), row('arm-2', 30)] },
    });
    const e = await svc.estimate({
      suite: 'knecta-fixture',
      arms: [{ provider: 'openai', mode: 'ontology' }, { provider: 'openai', mode: 'ontology', agentMode: 'deep_research' }],
    } as any);
    expect(e.basis.source).toBe('last_benchmark');
    expect(e.basis.profile.median.llmCalls).toBe(2);
    expect(e.basis.research).toMatchObject({ source: 'last_benchmark', benchmarkId: 'b1', spendCeilingUsd: 3 });
    expect(e.basis.research!.profile.median.llmCalls).toBe(30);
  });
});
