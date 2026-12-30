/**
 * SCE.20 (#1418): the prompt around the context counts when a call of a
 * generation run is given its context, so that the prompt, the context and the
 * answer fit the window of the model. Many tables, a stubbed model and
 * warehouse: no network.
 */
import { Logger } from '@nestjs/common';
import { NO_PROGRESS } from '../run-progress';
import { buildAgentGraph, DEFAULT_GENERATION_SETTINGS } from '../graph';
import type { PhaseWindows } from '../context-check';
import * as selection from '../../context/context-selection';
import { METRICS_PROMPT_TOKEN_BUDGET } from '../nodes/propose-metrics';
import { COLUMNS, ROWS, oneSource, stubDiscovery, stubLlm, stubPrisma } from './helpers/generation-stubs';

/** Forty more tables of thirty columns each: a prompt about all of them is large. */
const MANY = Array.from({ length: 40 }, (_, i) => `ventas_${i}`);
for (const table of MANY) {
  COLUMNS[table] = [
    { ...COLUMNS.orders[0] },
    ...Array.from({ length: 29 }, (_, i) => ({
      name: `importe_de_la_venta_${i}`,
      dataType: 'numeric',
      nativeType: 'numeric',
      isNullable: true,
      isPrimaryKey: false,
    })),
  ];
  ROWS[table] = [{ id: 1 }, { id: 2 }];
}
const TABLES = ['orders', 'customers', ...MANY].map((t) => `public.${t}`);

/** The two functions of SCE.20, watched; each does what it does unless a test says otherwise. */
jest.mock('../../context/context-selection', () => {
  const actual = jest.requireActual('../../context/context-selection');
  return { ...actual, callBudgetTokens: jest.fn(actual.callBudgetTokens), promptBudgetTokens: jest.fn(actual.promptBudgetTokens) };
});
const real = jest.requireActual<typeof selection>('../../context/context-selection');

const PHASES = ['describe', 'relationships', 'domains', 'metrics', 'verifier', 'repair'];
const windowsOf = (windowTokens: number | null, outputTokens?: number) =>
  Object.fromEntries(PHASES.map((phase) => [phase, { phase, model: 'small-model', windowTokens, ...(outputTokens ? { outputTokens } : {}) }])) as PhaseWindows;

const section = (heading: string, mark: string, chars: number) => {
  const head = `## ${heading}\n\n${mark} `;
  return `${head}${'z'.repeat(chars - 2 - head.length)}\n\n`;
};

/** Typed notes, a general section, and `each` sections of `chars` characters about every chosen table. */
function parts(generalChars: number, each: number, chars: number, tables: readonly string[] = TABLES) {
  const file =
    section('How we work', 'GENERAL_MARK', generalChars) +
    tables.map((t) => Array.from({ length: each }, (_, i) => section(`Table ${t.slice(7)} part ${i}`, `MARK_${t.slice(7)}_${i}`, chars)).join('')).join('');
  return [
    { id: 'n1', kind: 'text' as const, title: '', text: 'NOTES_MARK amounts are in EUR' },
    { id: 'f1', kind: 'file' as const, title: 'dictionary.md', text: file },
  ];
}

interface Call {
  step: string;
  prompt: string;
}

/** The part of a prompt before the heading that ends the context, and the rest of the prompt. */
const split = (prompt: string) => {
  const at = prompt.indexOf('\n## Task\n');
  return at < 0 ? { context: '', own: prompt } : { context: prompt.slice(0, at + 1), own: prompt.slice(at + '\n## Task\n'.length) };
};
const tokens = (characters: number) => Math.ceil(characters / 4);

async function generate(windows: PhaseWindows, contextParts?: ReturnType<typeof parts>, tables: string[] = TABLES) {
  const prisma = stubPrisma();
  prisma.semanticModelContextPart = { ...prisma.semanticModelContextPart, createMany: jest.fn(async () => ({ count: 1 })) };
  const llm: any = stubLlm({});
  const calls: Call[] = [];
  const base = llm.withStructuredOutput.getMockImplementation();
  llm.withStructuredOutput.mockImplementation((schema: unknown, options?: { name?: string }) => {
    const stub = base(schema, options);
    return {
      invoke: async (messages: Array<{ content: unknown }>) => {
        const content = messages[messages.length - 1].content;
        const prompt = Array.isArray(content) ? content.map((b: any) => b.text).join('') : String(content);
        calls.push({ step: options?.name as string, prompt });
        return stub.invoke([{ content: prompt }]);
      },
    };
  });
  const graph = buildAgentGraph(
    llm,
    stubDiscovery() as any,
    prisma as any,
    NO_PROGRESS,
    'run-1',
    jest.fn(),
    { ...DEFAULT_GENERATION_SETTINGS, windows },
    undefined,
    undefined,
    contextParts && { parts: { sourcesOfRun: jest.fn(async () => contextParts as any) } },
  );
  let error: any;
  try {
    await graph.invoke({
      ...oneSource(tables),
      userId: 'user-1',
      runId: 'run-1',
      modelName: 'Shop',
      // Without a file it is the typed text of the run that goes as it is
      ...(contextParts ? { instructions: contextParts.length === 1 ? contextParts[0].text : 'the joined text of the run' } : {}),
    } as any);
  } catch (e) {
    error = e;
  }
  const report = prisma.semanticModelRun.update.mock.calls.map(([a]: any) => a.data.report).filter(Boolean).at(-1);
  return { calls, error, report };
}

const of = (calls: readonly Call[], step: string) => calls.filter((c) => c.step === step);

beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((() => undefined) as any);
  }
});

/** Characters of the relationships prompt of these tables, without a context. */
let relationshipsCharacters: number;
beforeAll(async () => {
  const t = await generate({});
  expect(t.error).toBeUndefined();
  relationshipsCharacters = of(t.calls, 'generate_relationships')[0].prompt.length;
});

describe('a run whose prompt and context together exceeded the window (SCE.20)', () => {
  let window: number;
  let output: number;
  let t: Awaited<ReturnType<typeof generate>>;
  let asked: number[];

  beforeAll(async () => {
    // The relationships prompt is 70% of the window and the share of the context 40%
    window = Math.ceil(tokens(relationshipsCharacters) / 0.7);
    output = Math.round(window * 0.1);
    const chars = Math.round(window * 0.04);
    const spy = jest.mocked(selection.callBudgetTokens);
    spy.mockClear();
    t = await generate(windowsOf(window, output), parts(chars * 2, 3, chars));
    asked = spy.mock.calls.map(([, characters]) => characters);
  });

  it('completes, and the relationships call gets fewer sections than the share alone would give', () => {
    expect(t.error).toBeUndefined();
    const [call] = of(t.calls, 'generate_relationships');
    const { context, own } = split(call.prompt);
    expect(own).toHaveLength(relationshipsCharacters);
    const sent = (context.match(/MARK_(?!GENERAL)\w+_\d/g) ?? []).length;
    expect(sent).toBeGreaterThan(0);
    // The share of the window alone would not have fitted beside this prompt
    expect(tokens(own.length) + Math.round(window * 0.4)).toBeGreaterThan(window);
    expect(tokens(context.length) + tokens(own.length) + output).toBeLessThanOrEqual(window);
    // The share holds about 37 sections of this size; the room the prompt leaves about 17
    expect(sent).toBeLessThan(25);
  });

  it('counts the sections held back for it in the report', () => {
    const [call] = of(t.calls, 'generate_relationships');
    const sent = (split(call.prompt).context.match(/MARK_(?!GENERAL)\w+_\d/g) ?? []).length;
    expect(t.report.context.steps.find((s: any) => s.step === 'prove_relationships')).toEqual({
      step: 'prove_relationships',
      calls: 1,
      sent,
      heldBack: TABLES.length * 3 - sent,
    });
  });

  it('fits the prompt, the context and the answer into the window in every call, with the notes and general sections whole', () => {
    const prefixes = new Set<string>();
    for (const call of t.calls) {
      const { context, own } = split(call.prompt);
      // The heading that ends the context is not counted: 8 characters
      expect([call.step, tokens(context.length) + tokens(own.length) + output <= window + 2]).toEqual([call.step, true]);
      const about = context.indexOf('## Reference documents about the tables of this task');
      prefixes.add(about < 0 ? context : context.slice(0, about));
    }
    expect(prefixes.size).toBe(1);
    const [prefix] = [...prefixes];
    expect(prefix).toContain('NOTES_MARK');
    expect(prefix).toContain(section('How we work', 'GENERAL_MARK', Math.round(window * 0.04) * 2));
  });

  it('chooses the sections of each call by the size of its own prompt', () => {
    // A call about no table chooses no section
    const about = t.calls.filter((c) => c.step !== 'suggest_domains');
    for (const call of about) expect([call.step, asked.includes(split(call.prompt).own.length)]).toEqual([call.step, true]);
  });
});

describe('notes and general sections that do not fit beside the prompt (SCE.20)', () => {
  it('fail the run before any call, with the numbers of all of them', async () => {
    const window = Math.ceil(tokens(relationshipsCharacters) / 0.7);
    // Within the share of a call (40%), over what the prompt leaves (30%)
    const contextParts = parts(Math.round(window * 0.35) * 4, 1, 400);
    const t = await generate(windowsOf(window, Math.round(window * 0.1)), contextParts);
    expect(t.calls).toHaveLength(0);
    expect(t.error.code).toBe('CONTEXT_EXCEEDS_MODEL_WINDOW');
    const { contextTokens, promptTokens, ...rest } = t.error.details;
    expect(rest).toEqual({ phase: 'relationships', model: 'small-model', modelWindowTokens: window, refusedByProvider: false });
    // What the prompt alone takes: the check's own reading of it, without candidates
    expect(tokens(relationshipsCharacters)).toBeGreaterThanOrEqual(promptTokens - contextTokens);
    expect(promptTokens - contextTokens).toBeGreaterThan(window * 0.65);
    // Nothing of them was dropped to make it fit, and no section of a table was added
    const general = section('How we work', 'GENERAL_MARK', Math.round(window * 0.35) * 4).length;
    expect(contextTokens).toBeGreaterThanOrEqual(tokens(general));
    expect(contextTokens).toBeLessThan(tokens(general) + 150);
    expect(promptTokens).toBeGreaterThan(window);
  });

  it('are still sent whole when only the room for the answer is taken by them', async () => {
    const window = Math.ceil(tokens(relationshipsCharacters) / 0.7);
    const general = Math.round(window * 0.2) * 4;
    const t = await generate(windowsOf(window, Math.round(window * 0.2)), parts(general, 1, Math.round(window * 0.04)));
    expect(t.error).toBeUndefined();
    const { context } = split(of(t.calls, 'generate_relationships')[0].prompt);
    expect(context).toContain(section('How we work', 'GENERAL_MARK', general));
    expect(context).not.toContain('## Reference documents about the tables of this task');
  });
});

describe('metrics and verifier split because of the window (SCE.20)', () => {
  const NOTES = [{ id: 'n1', kind: 'text' as const, title: '', text: `NOTES_MARK ${'n'.repeat(4_000)}` }];
  let whole: Awaited<ReturnType<typeof generate>>;
  let window: number;
  const SOME = TABLES.slice(0, 12);

  beforeAll(async () => {
    whole = await generate(windowsOf(1_000_000, 16_000), NOTES, SOME);
    const largest = Math.max(...['propose_metrics', 'verify_model'].map((s) => tokens(split(of(whole.calls, s)[0].prompt).own.length)));
    // Both prompts are under their token budgets
    expect(largest).toBeLessThan(METRICS_PROMPT_TOKEN_BUDGET);
    window = Math.ceil(Math.min(...['propose_metrics', 'verify_model'].map((s) => tokens(split(of(whole.calls, s)[0].prompt).own.length))) / 0.7);
  });

  it('sends each as one call when the window has room', () => {
    expect(of(whole.calls, 'propose_metrics')).toHaveLength(1);
    expect(of(whole.calls, 'verify_model')).toHaveLength(1);
  });

  it('sends each in connected groups, each with all the notes, when the answer leaves too little', async () => {
    const t = await generate(windowsOf(window, Math.round(window * 0.5)), NOTES, SOME);
    expect(t.error).toBeUndefined();
    for (const step of ['propose_metrics', 'verify_model']) {
      const calls = of(t.calls, step);
      expect(calls.length).toBeGreaterThan(1);
      for (const call of calls) expect(split(call.prompt).context).toContain(NOTES[0].text);
    }
    // No group was left unreviewed
    expect(t.report.review.passes[0]).toMatchObject({ reviewer: 'ran', calls: of(t.calls, 'verify_model').length });
    expect(t.report.review.passes[0].groupsSkipped ?? 0).toBe(0);
  });

  it('does not split for the window without a context, or while the window is not known', async () => {
    for (const t of [await generate(windowsOf(window, Math.round(window * 0.5)), undefined, SOME), await generate(windowsOf(null, 16_000), NOTES, SOME)]) {
      expect(of(t.calls, 'propose_metrics')).toHaveLength(1);
      expect(of(t.calls, 'verify_model')).toHaveLength(1);
    }
  });
});

describe('the prompts of a run that fits (SCE.20)', () => {
  it.each<[string, () => ReturnType<typeof parts>]>([
    ['a small context, sent whole', () => parts(400, 1, 200)],
    ['a large one, of which each call gets a part', () => parts(4_000, 6, 8_000)],
  ])('are byte for byte those without the new budget: %s', async (_name, contextParts) => {
    const byStep = async () => {
      const t = await generate(windowsOf(400_000, 16_000), contextParts());
      expect(t.error).toBeUndefined();
      return t.calls.map((c) => `${c.step}\u0000${c.prompt}`).sort();
    };
    const now = await byStep();
    // As before SCE.20: the share of the window for a call, and the token budget of the step
    jest.mocked(selection.callBudgetTokens).mockImplementation((plan) => plan.budgetTokens);
    jest.mocked(selection.promptBudgetTokens).mockImplementation((limit) => limit);
    const before = await byStep();
    jest.mocked(selection.callBudgetTokens).mockImplementation(real.callBudgetTokens);
    jest.mocked(selection.promptBudgetTokens).mockImplementation(real.promptBudgetTokens);
    expect(now).toEqual(before);
  });
});
