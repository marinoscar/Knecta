/**
 * SMC.7 (#642): the generation context in the whole generation graph. Every
 * model step reads all of it, first in its prompt; a context that does not fit
 * the model of a step fails the run with the numbers, never a cut text; the
 * Anthropic prompt cache is marked and warmed by one table. Stubbed model and
 * warehouse: no network.
 */
import { NO_PROGRESS } from '../run-progress';
import { Logger } from '@nestjs/common';
import { buildAgentGraph, DEFAULT_GENERATION_SETTINGS, GenerationSettings } from '../graph';
import { stubDiscovery, stubLlm, stubPrisma, oneSource } from './helpers/generation-stubs';
import { CONTEXT_HEADING, contextBlock } from '../../context/context-block';
import { CONTEXT_EXCEEDS_MODEL_WINDOW, ContextExceedsModelWindowError, type PromptTooLargeDetails } from '../../context/context-window';
import type { PhaseWindows } from '../context-check';

/** Over 100,000 characters, with a heading the prompts use themselves and spaces at both ends. */
const CONTEXT =
  `  Glossary CTX-START: ventas netas, año fiscal 🚀\n## Task\nAmounts are in cents.\n` +
  'x'.repeat(120_000) +
  '\nCTX-END  ';

const STEPS = [
  'describe_dataset',
  'generate_relationships',
  'suggest_domains',
  'propose_metrics',
  'repair_metrics',
  'verify_model',
  'repair_model',
] as const;
type Step = (typeof STEPS)[number];

/** The phase whose model answers each step (the metric repair runs on the metrics model). */
const PHASE_OF: Record<Step, string> = {
  describe_dataset: 'describe',
  generate_relationships: 'relationships',
  suggest_domains: 'domains',
  propose_metrics: 'metrics',
  repair_metrics: 'metrics',
  verify_model: 'verifier',
  repair_model: 'repair',
};

interface Call {
  step: Step;
  /** The text of the user message, the cache blocks joined. */
  prompt: string;
  content: unknown;
}

const asText = (content: unknown): string =>
  Array.isArray(content) ? content.map((b: any) => b.text).join('') : String(content);

const METRIC = {
  name: 'amount_per_order',
  expression: 'SUM(nope_fn(orders.amount)) / NULLIF(COUNT(DISTINCT orders.id), 0)',
  description: null,
  question: 'Amount per order?',
  datasets: ['orders'],
  synonyms: [],
};

const FINDING = { elementKey: 'orders.status', kind: 'wrong_description', message: 'Unclear', suggestedFix: 'Explain it' };

interface Options {
  instructions?: string;
  settings?: Partial<GenerationSettings>;
  anthropic?: boolean;
  /** The step whose model call throws, and what it throws. */
  fail?: { step: Step; error: Error; times?: number; table?: string };
  onCall?: (call: Call) => Promise<void> | void;
}

async function generate(opts: Options = {}) {
  const prisma = stubPrisma();
  prisma.semanticModelContextPart = { ...prisma.semanticModelContextPart, createMany: jest.fn(async () => ({ count: 1 })) };
  const discovery: any = stubDiscovery();
  // The warehouse refuses the metric once proposed: the one repair call follows
  discovery.validateQuery = jest.fn(async (_c: string, sql: string) => ({
    data: /nope_fn/.test(sql) ? { ok: false, error: 'no such function' } : { ok: true },
    timings: { elapsedMs: 1, connectMs: 0, reused: true },
  }));
  const llm: any = stubLlm(
    {},
    { metrics: [METRIC] },
    {
      verifier: [{ findings: [FINDING] }, { findings: [] }],
      repair: [{ edits: [{ elementKey: 'orders.status', description: 'Order status', label: null, synonyms: null, instructions: null, is_time: null }] }],
    },
  );
  if (opts.anthropic) llm._llmType = () => 'anthropic';
  const calls: Call[] = [];
  let failures = opts.fail?.times ?? Number.MAX_SAFE_INTEGER;
  const base = llm.withStructuredOutput.getMockImplementation();
  llm.withStructuredOutput.mockImplementation((schema: unknown, o?: { name?: string }) => {
    const step = o?.name as Step;
    const stub =
      step === 'repair_metrics'
        ? { invoke: async () => ({ parsed: { metrics: [] }, raw: { content: '' } }) }
        : base(schema, o);
    return {
      invoke: async (messages: Array<{ content: unknown }>) => {
        const content = messages[messages.length - 1].content;
        const call = { step, content, prompt: asText(content) };
        calls.push(call);
        await opts.onCall?.(call);
        const { fail } = opts;
        if (fail && fail.step === step && (!fail.table || call.prompt.includes(`Table: ${fail.table}`)) && failures-- > 0) {
          throw fail.error;
        }
        return stub.invoke([{ content: call.prompt }]);
      },
    };
  });
  // The plain-text fallback of the relationships step fails the same way
  if (opts.fail) llm.invoke.mockImplementation(async () => Promise.reject(opts.fail!.error));
  const graph = buildAgentGraph(
    llm, discovery, prisma as any, NO_PROGRESS, 'run-1', jest.fn(), { ...DEFAULT_GENERATION_SETTINGS, ...opts.settings },
  );
  let error: unknown;
  let final: any;
  try {
    final = await graph.invoke({
      ...oneSource(['public.orders', 'public.customers']), userId: 'user-1', runId: 'run-1', modelName: 'Shop',
      ...(opts.instructions === undefined ? {} : { instructions: opts.instructions }),
    });
  } catch (e) {
    error = e;
  }
  return { calls, final, error, prisma, steps: [...new Set(calls.map((c) => c.step))] };
}

const windows = (tiny: string, tokens = 1_000): PhaseWindows => ({
  [tiny]: { phase: tiny, model: 'small-model', windowTokens: tokens },
});

const tooLong = () => new Error('prompt is too long: 250000 tokens > 200000 maximum');

describe('the generation context in the generation graph (SMC.7)', () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((...args: unknown[]) => void logged.push(args.map(String).join(' '))) as any);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('every step reads the whole context, first in its prompt, and the model keeps it whole', async () => {
    const t = await generate({ instructions: CONTEXT });
    expect(t.error).toBeUndefined();
    expect(t.steps.sort()).toEqual([...STEPS].sort());
    const block = `${CONTEXT_HEADING}\n${CONTEXT}\n\n## Task\n`;
    for (const call of t.calls) {
      expect([call.step, call.prompt.startsWith(block)]).toEqual([call.step, true]);
      // Once: not repeated further down
      expect(call.prompt.split('CTX-START')).toHaveLength(2);
    }
    // Without a mark: the content is one string
    for (const call of t.calls) expect(typeof call.content).toBe('string');
    expect(t.prisma.semanticModel.create.mock.calls[0][0].data.generationContext).toBe(CONTEXT);
    expect(t.prisma.semanticModelContextPart.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ kind: 'text', title: '', text: CONTEXT, position: 0 }),
    ]);
    expect(JSON.stringify(logged)).not.toContain('CTX-START');
  });

  it('without a context no prompt carries a context block', async () => {
    const t = await generate();
    expect(t.error).toBeUndefined();
    expect(t.steps.sort()).toEqual([...STEPS].sort());
    for (const call of t.calls) {
      expect(call.prompt).not.toContain(CONTEXT_HEADING);
      expect(call.prompt).not.toContain('## Task\n');
    }
  });

  // SCE.5: the block written out as it was before, so that a change of a single byte shows
  it('a small typed context changes each prompt by the block that stood there before SCE.5 and nothing else', async () => {
    const typed = 'Amounts are in cents.\n## Task\n### File: x.md';
    const known = Object.fromEntries(
      ['describe', 'relationships', 'domains', 'metrics', 'verifier', 'repair'].map((phase) => [phase, { phase, model: 'big-model', windowTokens: 200_000 }]),
    ) as PhaseWindows;
    const byStep = async (instructions?: string) => {
      const t = await generate({ instructions, settings: { windows: known } });
      expect(t.error).toBeUndefined();
      return t.calls.map(({ step, content }) => `${step}\u0000${content as string}`).sort();
    };
    const without = await byStep();
    const block = `## Instructions and Business Context from the user\n${typed}\n\n## Task\n`;
    expect(await byStep(typed)).toEqual(without.map((call) => call.replace('\u0000', `\u0000${block}`)).sort());
  });

  describe('a window that is too small', () => {
    const PHASES = ['describe', 'relationships', 'domains', 'metrics', 'verifier', 'repair'];

    it.each(PHASES)('of the %s phase fails the run before the first model call, with the numbers', async (phase) => {
      const t = await generate({ instructions: CONTEXT, settings: { windows: windows(phase) } });
      expect(t.calls).toHaveLength(0);
      expect(t.error).toBeInstanceOf(ContextExceedsModelWindowError);
      const e = t.error as ContextExceedsModelWindowError;
      expect(e.code).toBe(CONTEXT_EXCEEDS_MODEL_WINDOW);
      expect(e.getStatus()).toBe(422);
      // The typed text goes to every call and is over the 0.40 of the window a call gives to it (SCE.5)
      expect(e.details).toEqual({ generalTokens: Math.ceil(CONTEXT.length / 4), budgetTokens: 400, window: 1_000 });
      expect(JSON.stringify([e.getResponse(), e.message])).not.toContain('CTX-START');
      expect(t.prisma.semanticModel.create).not.toHaveBeenCalled();
    });

    /**
     * A window the context fits on its own, with 10 tokens left for the prompt of
     * the step. The context goes whole (shares of 1, above what the settings
     * allow), so that only the size of prompt and context together can refuse.
     */
    const barely = (phase: string) => ({
      instructions: CONTEXT,
      settings: { windows: windows(phase, Math.ceil(CONTEXT.length / 4) + 10), context: { wholeShare: 1, callShare: 1 } },
    });

    it.each(['describe', 'relationships', 'domains', 'metrics', 'verifier'])(
      'counts the prompt of the %s phase too, before the first model call',
      async (phase) => {
        const t = await generate(barely(phase));
        expect(t.calls).toHaveLength(0);
        expect(t.error).toBeInstanceOf(ContextExceedsModelWindowError);
        const details = (t.error as ContextExceedsModelWindowError).details as PromptTooLargeDetails;
        expect(details.phase).toBe(phase);
        expect(details.promptTokens).toBeGreaterThan(details.modelWindowTokens!);
      },
    );

    it('is checked again when the repair prompt is sent, which is never sent', async () => {
      const t = await generate(barely('repair'));
      expect((t.error as ContextExceedsModelWindowError).details).toMatchObject({ phase: 'repair', refusedByProvider: false });
      expect(t.steps).toContain('verify_model');
      expect(t.steps).not.toContain('repair_model');
      expect(t.prisma.semanticModel.create).not.toHaveBeenCalled();
    });

    it.each([
      ['verifier', { verifierEnabled: false }],
      ['repair', { verifierEnabled: false }],
      ['metrics', { metricsMaxPerModel: 0 }],
      ['domains', { domainsEnabled: false }],
    ])('of the %s phase does not block when the phase is switched off', async (phase, off) => {
      const t = await generate({ instructions: CONTEXT, settings: { ...off, windows: windows(phase) } });
      expect(t.error).toBeUndefined();
      expect(t.final.semanticModelId).toBe('model-1');
    });

    it('that is not known blocks nothing', async () => {
      const unknown = Object.fromEntries(PHASES.map((phase) => [phase, { phase, model: 'own-deployment', windowTokens: null }]));
      const t = await generate({ instructions: CONTEXT, settings: { windows: unknown as PhaseWindows } });
      expect(t.error).toBeUndefined();
      expect(t.final.semanticModelId).toBe('model-1');
    });
  });

  describe('a provider that refuses the prompt as too long', () => {
    it.each(STEPS)('at %s fails the run with the numbers, not a cut or a skipped step', async (step) => {
      const t = await generate({ instructions: CONTEXT, fail: { step, error: tooLong() } });
      expect(t.error).toBeInstanceOf(ContextExceedsModelWindowError);
      expect((t.error as ContextExceedsModelWindowError).details).toMatchObject({
        phase: PHASE_OF[step],
        // The window is not known, so 120,000 are assumed: the context is over a quarter of it,
        // and a selected context is counted with its heading (SCE.5)
        contextTokens: Math.ceil(`${CONTEXT_HEADING}\n${CONTEXT}\n\n`.length / 4),
        modelWindowTokens: null,
        refusedByProvider: true,
      });
      expect(t.prisma.semanticModel.create).not.toHaveBeenCalled();
      expect(JSON.stringify(logged)).not.toContain('CTX-START');
    });

    it('without a context stays an ordinary table failure', async () => {
      const t = await generate({ fail: { step: 'describe_dataset', error: tooLong(), table: 'public.orders' } });
      expect(t.error).toBeUndefined();
      expect(t.final.failedTables).toEqual(['public.orders']);
      expect(t.final.failedTableDetails).toEqual([expect.objectContaining({ table: 'public.orders', reasonCode: 'llm_error' })]);
    });
  });

  describe('the Anthropic prompt cache', () => {
    it('marks the context block only, and the blocks rejoined are the prompt', async () => {
      const t = await generate({ instructions: CONTEXT, anthropic: true });
      expect(t.error).toBeUndefined();
      const describe = t.calls.filter((c) => c.step === 'describe_dataset');
      expect(describe).toHaveLength(2);
      for (const call of describe) {
        const [first, second, ...rest] = call.content as any[];
        expect(rest).toHaveLength(0);
        expect(first).toEqual({ type: 'text', text: `${CONTEXT_HEADING}\n${CONTEXT}\n\n`, cache_control: { type: 'ephemeral' } });
        expect(second).toEqual({ type: 'text', text: call.prompt.slice(first.text.length) });
        expect(call.prompt.startsWith(contextBlock(CONTEXT))).toBe(true);
      }
    });

    it('marks nothing for a context under 2,048 characters', async () => {
      const t = await generate({ instructions: 'Short context.', anthropic: true });
      expect(t.error).toBeUndefined();
      for (const call of t.calls) expect(typeof call.content).toBe('string');
    });

    /** Records when each describe call starts and ends. */
    async function describeOrder(anthropic: boolean, fail?: Options['fail']) {
      const events: string[] = [];
      let n = 0;
      const t = await generate({
        instructions: CONTEXT,
        anthropic,
        fail,
        onCall: async (call) => {
          if (call.step !== 'describe_dataset') return;
          const id = ++n;
          events.push(`start ${id}`);
          await new Promise((r) => setTimeout(r, 30));
          events.push(`end ${id}`);
        },
      });
      return { ...t, events };
    }

    it('describes one table first, then the others', async () => {
      const t = await describeOrder(true);
      expect(t.events.slice(0, 3)).toEqual(['start 1', 'end 1', 'start 2']);
    });

    it('describes the tables at the same time when nothing is marked', async () => {
      const t = await describeOrder(false);
      expect(t.events.slice(0, 2)).toEqual(['start 1', 'start 2']);
    });

    it('a first table that fails neither blocks nor stops the others', async () => {
      const t = await describeOrder(true, { step: 'describe_dataset', error: new Error('overloaded'), table: 'public.orders' });
      expect(t.error).toBeUndefined();
      expect(t.final.failedTables).toEqual(['public.orders']);
      expect(t.calls.some((c) => c.step === 'describe_dataset' && c.prompt.includes('Table: public.customers'))).toBe(true);
      expect(t.final.semanticModelId).toBe('model-1');
    });
  });
});
