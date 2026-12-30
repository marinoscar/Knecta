/**
 * #1389: what an administrator stated about a registered model is the window
 * every reader of the generation context uses: the limits of a call, the
 * sections it gets, and the check before a run.
 */
import type { RegisteredModelFacts } from '../../../llm/registered-model-facts';
import { callBudgetTokens, chooseSections } from '../context-selection';
import { phasePlans } from '../context-content';
import { readPhaseWindows } from '../phase-windows';
import { RunContextCheckService } from '../run-context-check.service';

const SHARES = { wholeShare: 0.25, callShare: 0.4 };
const PHASES = ['describe', 'verifier'] as const;

describe('the stated window of a registered model', () => {
  let facts: RegisteredModelFacts[];
  let models: Record<string, string>;
  const llm: any = {
    getDefaultProvider: async () => 'openai_compatible',
    modelFacts: jest.fn(async () => facts),
    resolveSemanticModelPhaseConfig: async (_provider: string, _config: unknown, phase: string) => ({ config: {}, info: { model: models[phase] ?? 'local-model' } }),
  };
  const settings: any = { getSettings: async () => ({ semanticModel: { context: SHARES, llm: { maxOutputTokens: 4_000 } } }) };
  const windows = () => readPhaseWindows(llm, settings, undefined, PHASES);

  beforeEach(() => {
    jest.clearAllMocks();
    models = {};
    facts = [{ provider: 'openai_compatible', model: 'local-model', contextWindow: 32_000, prices: null }];
  });

  it('decides what a call gets of a large context, in place of the assumed window', async () => {
    const plan = phasePlans(400_000, PHASES, await windows(), SHARES).describe!;
    expect(plan).toEqual({ mode: 'selected', window: 32_000, windowKnown: true, wholeTokens: 8_000, budgetTokens: 12_800, outputTokens: 4_000 });
    // 32,000 less 4,000 for the answer and 20,000 of the prompt
    expect(callBudgetTokens(plan, 80_000)).toBe(8_000);
    facts = [];
    expect(phasePlans(400_000, PHASES, await windows(), SHARES).describe).toMatchObject({ window: 120_000, windowKnown: false });
  });

  it('leaves a small window room for sections: the answer keeps a quarter of it, as it is asked for (#1455)', async () => {
    facts = [{ provider: 'openai_compatible', model: 'local-model', contextWindow: 16_384, prices: null }];
    settings.getSettings = async () => ({ semanticModel: { context: SHARES } });
    const plan = phasePlans(400_000, PHASES, await windows(), SHARES).describe!;
    expect(plan).toMatchObject({ mode: 'selected', window: 16_384, outputTokens: 4_096 });
    // A prompt of 6,000 tokens leaves 6,288 of the 12,288 beside the answer; the 16,000 of the setting left none
    const room = callBudgetTokens(plan, 24_000);
    expect(room).toBe(6_288);
    const section = { id: 's', partId: 'p', title: 'd.md', order: [0, 0] as const, heading: null, chars: 8_000, scope: 'targeted' as const, targets: [] };
    expect(chooseSections([section], room, 1_000).sent).toEqual([section]);
  });

  it('is that of the model of each phase, from one read', async () => {
    models = { verifier: 'large-model' };
    facts.push({ provider: 'openai_compatible', model: 'large-model', contextWindow: 256_000, prices: null });
    expect(await windows()).toMatchObject({ describe: { model: 'local-model', windowTokens: 32_000 }, verifier: { model: 'large-model', windowTokens: 256_000 } });
    expect(llm.modelFacts).toHaveBeenCalledTimes(1);
  });

  it('refuses a run whose notes do not fit it, before the run starts', async () => {
    const check = new RunContextCheckService(llm, settings);
    const start = (characters: number) =>
      check.assertFits({
        context: [{ id: 'n', kind: 'text', title: '', text: 'x'.repeat(characters) }],
        vocabulary: () => ({ tables: [] }) as never,
        places: () => [],
        shape: { tables: 1, includeMetrics: true, isRegeneration: false },
      });
    await expect(start(4 * 12_800)).resolves.toBeUndefined();
    await expect(start(4 * 13_000)).rejects.toMatchObject({ details: { generalTokens: 13_000, budgetTokens: 12_800, window: 32_000 } });
    facts = [];
    await expect(start(4 * 13_000)).resolves.toBeUndefined();
  });
});
