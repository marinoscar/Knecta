// New benchmark: arms on a registered model (MDL.9, #1395; docs/specs/BENCHMARKS.md §11.2).
// The list by provider, a model that is off, one of a provider that is off, what is
// sent, Run again, a model that is gone, and what people without the providers see.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { THREE_ARMS, benchmarkOf } from '../../utils/benchmarkFixtures';
import type { AdminLlmProvider, LLMProviderInfo } from '../../../types';
import type { BenchmarkArmSummary, BenchmarkEstimate, BenchmarkSuiteDetail } from '../../../types/benchmarks';

vi.mock('../../../services/benchmarks', () => ({
  getBenchmarkSuites: vi.fn(),
  getBenchmarkSuite: vi.fn(),
  getBenchmarks: vi.fn(),
  getBenchmark: vi.fn(),
  estimateBenchmark: vi.fn(),
  createBenchmark: vi.fn(),
  getGeneratedSemantics: vi.fn(),
  getOntologyBenchmarkSuites: vi.fn(),
}));

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return { ...actual, getLlmProviders: vi.fn(), getAdminLlmProviders: vi.fn() };
});

import { createBenchmark, estimateBenchmark, getBenchmark, getBenchmarkSuite, getBenchmarkSuites, getGeneratedSemantics, getOntologyBenchmarkSuites } from '../../../services/benchmarks';
import { api, ApiError, getAdminLlmProviders, getLlmProviders } from '../../../services/api';
import NewBenchmarkPage from '../../../pages/admin/NewBenchmarkPage';

const runner: MockUser = { ...mockAdminUser, permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'benchmarks:run'] };
const admin: MockUser = { ...runner, permissions: [...runner.permissions, 'llm_providers:read', 'llm_providers:write'] };
const WAIT = { timeout: 3000 };

const SONNET = 'aaaaaaaa-0000-4000-8000-000000000001';
const HAIKU = 'aaaaaaaa-0000-4000-8000-000000000002';
const HOUSE = 'aaaaaaaa-0000-4000-8000-000000000003';
const GONE = 'aaaaaaaa-0000-4000-8000-000000000009';
const ANTHROPIC = 'bbbbbbbb-0000-4000-8000-000000000001';
const IN_HOUSE = 'bbbbbbbb-0000-4000-8000-000000000002';
const OPENAI = 'bbbbbbbb-0000-4000-8000-000000000003';

const model = (id: string, name: string, over = {}) => ({ id, name, enabled: true, isDefault: false, ...over });
const registered = [
  { id: ANTHROPIC, type: 'anthropic', name: 'Anthropic', enabled: true, models: [model(HAIKU, 'Claude Haiku', { enabled: false }), model(SONNET, 'Claude Sonnet', { isDefault: true })] },
  { id: IN_HOUSE, type: 'openai_compatible', name: 'In-house models', enabled: false, models: [model(HOUSE, 'House large')] },
  { id: OPENAI, type: 'openai', name: 'OpenAI', enabled: true, models: [] },
] as unknown as AdminLlmProvider[];
const enabled: LLMProviderInfo[] = [
  { id: ANTHROPIC, type: 'anthropic', name: 'Anthropic', enabled: true, isDefault: true, model: 'claude-sonnet' },
  { id: OPENAI, type: 'openai', name: 'OpenAI', enabled: true, isDefault: false, model: 'gpt-main' },
];

const suite = {
  key: 'knecta-fixture',
  version: 3,
  title: 'Knecta fixture',
  description: '',
  kind: 'built_in',
  counts: { questions: 8 },
  changelog: [],
  install: null,
  state: 'factory',
  categories: { single_table: 8 },
  versionMismatch: false,
  ontology: { id: 'o1', name: 'Knecta fixture', status: 'ready', dataAgentEnabled: false, outOfDate: null, builtAt: null },
  layers: { questions: { editable: false, count: 8 } },
} as unknown as BenchmarkSuiteDetail;

function estimate(over: Partial<BenchmarkEstimate> = {}): BenchmarkEstimate {
  const range = { promptTokens: 1, completionTokens: 1, llmCalls: 1, durationMs: 1 };
  return {
    trials: 24,
    questions: 8,
    trialsPerQuestion: 3,
    spendUsd: { low: 1, high: 2 },
    costKnown: true,
    durationSeconds: { low: 600, high: 600 },
    budgetUsd: 20,
    mayExceedBudget: false,
    perArm: [],
    basis: { source: 'pack_defaults', benchmarkId: null, benchmarkName: null, completedAt: null, description: 'From the reference run.', profile: { median: range, p90: range, sampleTrials: 0 }, schemaOnlyProfile: null },
    ...over,
  };
}

const armOf = (over: Partial<BenchmarkArmSummary>): BenchmarkArmSummary => ({ ref: 'a1', label: 'Night run', provider: 'anthropic', model: 'claude-sonnet', mode: 'ontology', modelId: null, modelName: null, ...over });

function visit(user: MockUser, route = '/admin/settings/benchmarks/new') {
  return render(
    <Routes>
      <Route path="/admin/settings/benchmarks/new" element={<NewBenchmarkPage />} />
      <Route path="/admin/settings/benchmarks/:id" element={<p>Started</p>} />
    </Routes>,
    { wrapperOptions: { user, route } },
  );
}

const runAgain = (user: MockUser, ...arms: BenchmarkArmSummary[]) => {
  vi.mocked(getBenchmark).mockResolvedValue({ ...benchmarkOf(THREE_ARMS), name: 'Nightly', arms });
  return visit(user, '/admin/settings/benchmarks/new?from=src-1');
};
const group = (n: number) => screen.findByRole('group', { name: `Arm ${n}` }, WAIT);
const lastArms = () => vi.mocked(estimateBenchmark).mock.lastCall![0].arms;
const estimated = () => screen.findByRole('button', { name: 'Start 24 trials' }, WAIT);

/** What `GET /api/llm/models` answers; null refuses it. */
let usable: unknown[] | null = null;

describe('NewBenchmarkPage with registered models', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usable = null;
    vi.mocked(getBenchmarkSuites).mockResolvedValue([suite]);
    vi.mocked(getBenchmarkSuite).mockResolvedValue(suite);
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([]);
    vi.mocked(getGeneratedSemantics).mockRejectedValue(new Error('none'));
    vi.mocked(getLlmProviders).mockResolvedValue({ providers: enabled });
    vi.mocked(getAdminLlmProviders).mockResolvedValue({ providers: registered });
    vi.mocked(estimateBenchmark).mockResolvedValue(estimate());
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/system-settings') return {} as never;
      if (path === '/llm/models' && usable) return { models: usable } as never;
      throw new Error(`unexpected GET ${path}`);
    });
  });

  it('starts on the default model and sends its id, never a provider or a model name', async () => {
    visit(admin);
    const arm = within(await group(1));
    await estimated();
    expect(arm.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Claude Sonnet');
    expect(arm.getByText('Anthropic')).toBeInTheDocument();
    expect(arm.queryByRole('textbox', { name: 'Model name' })).not.toBeInTheDocument();
    expect(arm.getByRole('textbox', { name: 'Label' })).toHaveAttribute('placeholder', 'Claude Sonnet');
    expect(lastArms()).toEqual([{ modelId: SONNET, mode: 'ontology', semantics: 'gold' }]);
  });

  it('lists the models by provider: one that is off can be chosen, one of a provider that is off cannot', async () => {
    const user = userEvent.setup();
    visit(admin);
    const arm = within(await group(1));
    await user.click(arm.getByRole('combobox', { name: 'Model' }));
    const list = within(screen.getByRole('listbox'));
    for (const heading of ['Anthropic', 'In-house models', 'By provider and model name']) expect(list.getByText(heading)).toBeInTheDocument();
    const house = list.getByRole('option', { name: /House large/ });
    expect(house).toHaveAttribute('aria-disabled', 'true');
    expect(house).toHaveTextContent('In-house models is off. Turn the provider on to use its models.');
    // Only the provider without a registered model takes a model name.
    expect(list.getByRole('option', { name: 'OpenAI · gpt-main' })).toBeInTheDocument();
    expect(list.queryByRole('option', { name: 'Anthropic · claude-sonnet' })).not.toBeInTheDocument();

    const haiku = list.getByRole('option', { name: /Claude Haiku/ });
    expect(haiku).toHaveTextContent('Off. A benchmark can still run on it.');
    await user.click(haiku);
    expect(arm.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Claude Haiku (off)');
    expect(arm.getByText(/This model is off; a benchmark can still run on it/)).toBeInTheDocument();
    await waitFor(() => expect(lastArms()).toEqual([{ modelId: HAIKU, mode: 'ontology', semantics: 'gold' }]), WAIT);
  });

  it('an arm by provider and model name drops the registered model', async () => {
    const user = userEvent.setup();
    visit(admin);
    const arm = within(await group(1));
    await user.click(arm.getByRole('combobox', { name: 'Model' }));
    await user.click(screen.getByRole('option', { name: 'OpenAI · gpt-main' }));
    await user.type(arm.getByRole('textbox', { name: 'Model name' }), 'gpt-small');
    await waitFor(() => expect(lastArms()).toEqual([{ providerId: OPENAI, model: 'gpt-small', mode: 'ontology', semantics: 'gold' }]), WAIT);
  });

  it('a provider of the environment, which has no id, is sent by name', async () => {
    vi.mocked(getAdminLlmProviders).mockResolvedValue({ providers: [] });
    vi.mocked(getLlmProviders).mockResolvedValue({ providers: [{ name: 'openai', enabled: true, isDefault: true, model: 'gpt-main' } as LLMProviderInfo] });
    visit(admin);
    const arm = within(await group(1));
    await estimated();
    expect(arm.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('openai · gpt-main');
    expect(lastArms()).toEqual([{ provider: 'openai', mode: 'ontology', semantics: 'gold' }]);
  });

  it('another arm takes the same model', async () => {
    const user = userEvent.setup();
    visit(admin);
    await group(1);
    await user.click(screen.getByRole('button', { name: 'Add arm' }));
    const second = within(await group(2));
    expect(second.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Claude Sonnet');
    await user.click(second.getByRole('combobox', { name: 'Mode' }));
    await user.click(screen.getByRole('option', { name: /Schema only/ }));
    expect(second.getByRole('textbox', { name: 'Label' })).toHaveAttribute('placeholder', 'Claude Sonnet (control)');
    await waitFor(() => expect(lastArms()[1]).toEqual({ modelId: SONNET, mode: 'schema_only' }), WAIT);
  });

  it('without the right to manage providers, the models the person can use are listed, and it says so', async () => {
    usable = [{ id: SONNET, name: 'Claude Sonnet', description: null, provider: { id: ANTHROPIC, name: 'Anthropic' }, isDefault: true }];
    // Nor the right to read them.
    vi.mocked(getLlmProviders).mockRejectedValue(new ApiError('Forbidden', 403));
    visit(runner);
    await estimated();
    expect(getAdminLlmProviders).not.toHaveBeenCalled();
    expect(screen.getByText(/Only the models you can use now are listed/)).toBeInTheDocument();
    expect(lastArms()).toEqual([{ modelId: SONNET, mode: 'ontology', semantics: 'gold' }]);
  });

  it('says that the models could not be read, and still offers the providers', async () => {
    visit(runner);
    await estimated();
    expect(screen.getByText(/The registered models could not be read/)).toBeInTheDocument();
    expect(lastArms()).toEqual([{ providerId: ANTHROPIC, mode: 'ontology', semantics: 'gold' }]);
  });

  describe('Run again', () => {
    it('keeps each arm as it was: a registered model by id, an old arm by provider and model name', async () => {
      runAgain(admin, armOf({ modelId: SONNET, modelName: 'Claude Sonnet' }), armOf({ ref: 'a2', label: 'Before', model: 'claude-old' }));
      await group(2);
      await estimated();
      expect(lastArms()).toEqual([
        { modelId: SONNET, mode: 'ontology', semantics: 'gold', label: 'Night run' },
        { providerId: ANTHROPIC, model: 'claude-old', mode: 'ontology', semantics: 'gold', label: 'Before' },
      ]);
    });

    it('says when the model is gone, and does not start until another one is chosen', async () => {
      const user = userEvent.setup();
      runAgain(admin, armOf({ modelId: GONE, modelName: 'Claude Opus' }));
      const arm = within(await group(1));
      expect(screen.getByText('Night run: Claude Opus is no longer registered. Choose another model.')).toBeInTheDocument();
      expect(arm.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Claude Opus');
      expect(arm.getByRole('combobox', { name: 'Model' })).toHaveAccessibleDescription('Claude Opus is no longer registered. Choose another model.');
      expect(estimateBenchmark).not.toHaveBeenCalled();
      await user.click(arm.getByRole('combobox', { name: 'Model' }));
      await user.click(screen.getByRole('option', { name: 'Claude Sonnet' }));
      expect(arm.queryByText(/no longer registered/)).not.toBeInTheDocument();
      await waitFor(() => expect(lastArms()).toMatchObject([{ modelId: SONNET }]), WAIT);
    });

    it('says when the provider of the model is off', async () => {
      runAgain(admin, armOf({ modelId: HOUSE, modelName: 'House large' }));
      await group(1);
      expect(screen.getByText('Night run: In-house models is off. Turn the provider on to use its models.')).toBeInTheDocument();
      expect(estimateBenchmark).not.toHaveBeenCalled();
    });

    it('keeps a model that is not in a partial list: it may only be off', async () => {
      usable = [{ id: SONNET, name: 'Claude Sonnet', description: null, provider: { id: ANTHROPIC, name: 'Anthropic' }, isDefault: true }];
      runAgain(runner, armOf({ modelId: HAIKU, modelName: 'Claude Haiku' }));
      const arm = within(await group(1));
      await estimated();
      expect(arm.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Claude Haiku');
      expect(screen.getByText(/The model of Night run is not in the list of models you can use/)).toBeInTheDocument();
      expect(lastArms()).toMatchObject([{ modelId: HAIKU }]);
    });
  });

  it('MODEL_NOT_FOUND reads as a sentence in the estimate, and the arm says it too', async () => {
    vi.mocked(getAdminLlmProviders).mockResolvedValueOnce({ providers: registered }).mockResolvedValue({ providers: registered.map((p) => ({ ...p, models: [] })) });
    vi.mocked(estimateBenchmark).mockRejectedValue(new ApiError(`Model ${SONNET} not found`, 400, 'MODEL_NOT_FOUND', { modelId: SONNET }));
    visit(admin);
    await waitFor(() => expect(getAdminLlmProviders).toHaveBeenCalledTimes(2), WAIT);
    expect(await screen.findByText(/no longer registered/)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(SONNET))).not.toBeInTheDocument();
  });

  it.each([
    ['MODEL_NOT_FOUND', `Model ${SONNET} not found`, 'The model Claude Sonnet is no longer registered. Choose another model for that arm.'],
    ['PROVIDER_NOT_CONFIGURED', `The LLM provider of model ${SONNET} is switched off, or its configuration cannot be read`, 'The provider of Claude Sonnet is off, or its settings cannot be read. Check the provider, or choose another model.'],
  ])('a start refused with %s reads as a sentence', async (code, message, shown) => {
    const user = userEvent.setup();
    vi.mocked(createBenchmark).mockRejectedValue(new ApiError(message, 400, code, code === 'MODEL_NOT_FOUND' ? { modelId: SONNET } : undefined));
    visit(admin);
    const start = await estimated();
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Nightly');
    await user.click(start);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start 24 trials' }));
    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  it('without a price the spend is "Unknown", here and in the confirmation, and the budget does not claim to stop it', async () => {
    const user = userEvent.setup();
    const perArm = [{ ref: 'a1', label: 'Claude Sonnet', modelId: SONNET, modelName: 'Claude Sonnet', provider: 'anthropic', model: 'claude-sonnet', mode: 'ontology' as const, trials: 24, spendUsd: null, priced: false }];
    vi.mocked(estimateBenchmark).mockResolvedValue(estimate({ spendUsd: null, costKnown: false, mayExceedBudget: null, perArm }));
    visit(admin);
    const start = await estimated();
    const sentence = 'No price is known for Claude Sonnet: the spend cannot be estimated. The budget cannot stop a model without a price.';
    const panel = screen.getByRole('complementary', { name: 'Before you start' });
    expect(within(panel).getByText('Unknown')).toBeInTheDocument();
    expect(within(panel).getByText(sentence)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent('$0');
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Nightly');
    await user.click(start);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(sentence);
    expect(dialog).not.toHaveTextContent('the run stops before');
  });
});
