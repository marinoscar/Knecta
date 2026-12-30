import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { LlmProviderSettings } from '../../../components/admin/LlmProviderSettings';
import * as api from '../../../services/api';
import { ApiError } from '../../../services/http';
import type { AdminLlmModel, AdminLlmProvider, LlmProviderTestChecks } from '../../../types';
import { mockAdminUser, render } from '../../utils/test-utils';

vi.mock('../../../services/api', async (load) => ({
  ...(await load<typeof api>()),
  getAdminLlmProviders: vi.fn(),
  updateLlmProvider: vi.fn(),
  deleteLlmProvider: vi.fn(),
  testLlmProvider: vi.fn(),
  createLlmModel: vi.fn(),
  updateLlmModel: vi.fn(),
  deleteLlmModel: vi.fn(),
  testLlmModel: vi.fn(),
  testUnsavedLlmModel: vi.fn(),
  setDefaultLlmModel: vi.fn(),
}));
const mocked = vi.mocked(api);

const PASSED: LlmProviderTestChecks = { connection: { status: 'passed' }, structuredOutput: { status: 'passed' }, toolCalling: { status: 'passed' } };
const NO_TOOLS: LlmProviderTestChecks = { ...PASSED, toolCalling: { status: 'failed', message: 'No tool was called.' } };

function model(id: string, name: string, change: Partial<AdminLlmModel> = {}): AdminLlmModel {
  return {
    id, providerId: 'p1', model: `${id}-name`, name, description: null, enabled: true, isDefault: false, sharedWith: 'administrators', steps: null, position: 0,
    contextWindow: null, prices: null, lastTestedAt: '2026-12-20T10:00:00Z', lastTestResult: true, lastTestMessage: null, lastTestChecks: PASSED,
    needsTest: false, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...change,
  };
}

function provider(models: AdminLlmModel[], change: Partial<AdminLlmProvider> = {}): AdminLlmProvider {
  return {
    id: 'p1', type: 'openai', name: 'OpenAI', enabled: true, isDefault: true, model: '', config: { apiKey: '********' },
    lastTestedAt: '2026-12-20T10:00:00Z', lastTestResult: true, lastTestChecks: null, createdAt: '', updatedAt: '', models, ...change,
  };
}

const everyday = model('m1', 'Everyday', { isDefault: true, description: 'For most questions' });
const strong = model('m2', 'Strong');

async function show(providers: AdminLlmProvider[]) {
  mocked.getAdminLlmProviders.mockResolvedValue({ providers });
  render(<LlmProviderSettings />, { wrapperOptions: { user: mockAdminUser } });
  if (providers.length > 0) await screen.findByRole('heading', { name: providers[0].name });
  return userEvent.setup();
}

beforeEach(() => {
  // Only these: a reset of every mock takes `matchMedia` away.
  for (const fn of Object.values(api)) if (vi.isMockFunction(fn)) fn.mockReset();
});

describe('LlmProviderSettings (#1391)', () => {
  it('shows each provider with its models, who can use them and the default', async () => {
    await show([provider([everyday, strong]), provider([], { id: 'p2', type: 'openai_compatible', name: 'In-house models', config: { baseUrl: 'https://models.example.internal/v1' } })]);
    const card = within(screen.getByRole('region', { name: 'OpenAI' }));
    expect(card.getByText('For most questions')).toBeInTheDocument();
    // The default model is everyone's although nobody was given access to it.
    expect(card.getByText('Everyone')).toBeInTheDocument();
    expect(card.getByText('Admins only')).toBeInTheDocument();
    expect(card.getByRole('img', { name: 'Everyday is the default model' })).toBeInTheDocument();
    // The default model stays on and cannot be deleted.
    expect(card.getByLabelText('Everyday enabled')).toBeDisabled();
    expect(card.getByRole('button', { name: 'Delete Everyday' })).toBeDisabled();
    const own = within(screen.getByRole('region', { name: 'In-house models' }));
    expect(own.getByText('https://models.example.internal/v1')).toBeInTheDocument();
    expect(own.getByText(/No models yet/)).toBeInTheDocument();
  });

  it.each([
    ['everyone', 'Everyone'],
    ['some', 'Some people'],
    ['administrators', 'Admins only'],
  ] as const)('shows who can use a model shared with %s', async (sharedWith, words) => {
    await show([provider([{ ...strong, sharedWith }])]);
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it('shows Everyone for a default model that is shared with some people', async () => {
    await show([provider([{ ...everyday, sharedWith: 'some' }])]);
    expect(screen.getByText('Everyone')).toBeInTheDocument();
    expect(screen.queryByText('Some people')).not.toBeInTheDocument();
  });

  it('says what to do with no provider at all', async () => {
    await show([]);
    expect(await screen.findByText('No LLM providers yet')).toBeInTheDocument();
  });

  it('adds a model only after a passed test, and a failed check says what to do', async () => {
    const user = await show([provider([everyday])]);
    await user.click(screen.getByRole('button', { name: 'Add model to OpenAI' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add a model to OpenAI' }));
    await user.type(dialog.getByLabelText(/^Model ID/), 'gpt-new');
    await user.type(dialog.getByLabelText(/^Display name/), 'New one');
    expect(dialog.getByRole('button', { name: 'Add model' })).toBeDisabled();

    mocked.testUnsavedLlmModel.mockResolvedValueOnce({ success: true, message: 'Connected', checks: NO_TOOLS });
    await user.click(dialog.getByRole('button', { name: 'Test' }));
    expect(await dialog.findByText('Test failed')).toBeInTheDocument();
    expect(dialog.getByText(/Deep research needs a model that can call tools/)).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Add model' })).toBeDisabled();

    mocked.testUnsavedLlmModel.mockResolvedValue({ success: true, message: 'Connected', checks: PASSED, testToken: 'proof' });
    await user.click(dialog.getByRole('button', { name: 'Test' }));
    expect(await dialog.findByText('Test passed')).toBeInTheDocument();
    // A change of the model makes the result old.
    await user.type(dialog.getByLabelText(/^Model ID/), 'er');
    expect(dialog.getByRole('button', { name: 'Add model' })).toBeDisabled();
    await user.click(dialog.getByRole('button', { name: 'Test' }));
    await dialog.findByText('Test passed');

    mocked.createLlmModel.mockResolvedValue(model('m3', 'New one', { enabled: false }));
    await user.click(dialog.getByRole('button', { name: 'Add model' }));
    await waitFor(() => expect(mocked.createLlmModel).toHaveBeenCalledWith('p1', { model: 'gpt-newer', name: 'New one', testToken: 'proof' }));
    expect(await screen.findByText('New one was added. Switch it on when people may use it.')).toBeInTheDocument();
  });

  it('says that a model is already in the list', async () => {
    const user = await show([provider([everyday])]);
    await user.click(screen.getByRole('button', { name: 'Add model to OpenAI' }));
    await user.type(screen.getByLabelText(/^Model ID/), 'gpt-x');
    await user.type(screen.getByLabelText(/^Display name/), 'X');
    mocked.testUnsavedLlmModel.mockResolvedValue({ success: true, message: '', checks: PASSED });
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await screen.findByText('Test passed');
    mocked.createLlmModel.mockRejectedValue(new ApiError('Conflict', 409, 'MODEL_EXISTS'));
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    expect(await screen.findByText('"gpt-x" is already in the list of OpenAI.')).toBeInTheDocument();
  });

  it('changed steps need a passed test before they are saved, and are not tested twice', async () => {
    const user = await show([provider([everyday, strong])]);
    await user.click(screen.getByRole('button', { name: 'Edit Everyday' }));
    expect(screen.getByLabelText(/^Model ID/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /Step settings/ }));
    expect(screen.getAllByText('Deep research only')).toHaveLength(3);
    await user.click(screen.getByRole('combobox', { name: 'Router model' }));
    await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Strong' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    mocked.testUnsavedLlmModel.mockResolvedValue({ success: true, message: '', checks: PASSED, testToken: 'proof' });
    await user.click(screen.getByRole('button', { name: 'Test' }));
    const steps = { router: { model: 'm2-name' } };
    await waitFor(() => expect(mocked.testUnsavedLlmModel).toHaveBeenCalledWith('p1', { model: 'm1-name', steps }));
    await screen.findByText('Test passed');
    mocked.updateLlmModel.mockResolvedValue(everyday);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocked.updateLlmModel).toHaveBeenCalledWith('p1', 'm1', { name: 'Everyday', description: 'For most questions', steps, testToken: 'proof' }));
    expect(await screen.findByText('Everyday was saved')).toBeInTheDocument();
    expect(mocked.testLlmModel).not.toHaveBeenCalled();
  });

  it('sends back the stored lookup model of a step, and drops it with the model of the step', async () => {
    const steps = { router: { model: 'm2-name', lookupModel: 'known-name' }, sql: { model: 'm2-name', lookupModel: 'known-name' } };
    const user = await show([provider([{ ...everyday, steps }, strong], { type: 'azure_openai' })]);
    mocked.testUnsavedLlmModel.mockResolvedValue({ success: true, message: '', checks: PASSED, testToken: 'proof' });
    await user.click(screen.getByRole('button', { name: 'Edit Everyday' }));
    await user.click(screen.getByRole('button', { name: /Step settings/ }));
    await user.click(screen.getByRole('combobox', { name: 'Router model' }));
    await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Same model' }));
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(mocked.testUnsavedLlmModel).toHaveBeenCalledWith('p1', { model: 'm1-name', steps: { sql: steps.sql } }));
  });

  it('saves the context window and the prices without a new test', async () => {
    const user = await show([provider([everyday])]);
    await user.click(screen.getByRole('button', { name: 'Edit Everyday' }));
    await user.click(screen.getByRole('button', { name: /Advanced settings/ }));
    await user.type(screen.getByLabelText('Context window'), '128000');
    await user.type(screen.getByLabelText('Input price'), '0.2');
    expect(screen.getByText('Enter the input and the output price')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(screen.getByLabelText('Output price'), '0.6');
    mocked.updateLlmModel.mockResolvedValue(everyday);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mocked.updateLlmModel).toHaveBeenCalledWith('p1', 'm1', {
        name: 'Everyday', description: 'For most questions', contextWindow: 128000, prices: { inputPerMTok: 0.2, outputPerMTok: 0.6 },
      }),
    );
  });

  it('leads from a proposed way of structured output to a passed test', async () => {
    const own = provider([everyday], { type: 'openai_compatible', name: 'In-house models', config: { baseUrl: 'https://models.example.internal/v1', apiKey: '********', structuredOutput: 'json_schema' } });
    const user = await show([own]);
    await user.click(screen.getByRole('button', { name: 'Add model to In-house models' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText(/^Model ID/), 'house-large');
    await user.type(dialog.getByLabelText(/^Display name/), 'House large');
    mocked.testUnsavedLlmModel.mockResolvedValueOnce({
      success: true, message: '', checks: { ...PASSED, structuredOutput: { status: 'failed', message: 'Refused.' } }, structuredOutputProposal: 'tool',
    });
    await user.click(dialog.getByRole('button', { name: 'Test' }));
    const accept = await dialog.findByRole('button', { name: 'Use Tool call and test again' });
    mocked.updateLlmProvider.mockResolvedValue(own);
    mocked.testUnsavedLlmModel.mockResolvedValue({ success: true, message: '', checks: PASSED, testToken: 'proof' });
    await user.click(accept);
    expect(await dialog.findByText('Test passed')).toBeInTheDocument();
    expect(mocked.updateLlmProvider).toHaveBeenCalledWith('p1', { config: { ...own.config, structuredOutput: 'tool' } });
    expect(dialog.getByRole('button', { name: 'Add model' })).toBeEnabled();
  });

  it('says when to test again after too many tests', async () => {
    const user = await show([provider([{ ...everyday, needsTest: true }])]);
    mocked.testLlmModel.mockRejectedValue(new ApiError('Too many', 429, 'RATE_LIMITED', { retryAfterSeconds: 42 }));
    await user.click(screen.getByRole('button', { name: 'Test again: Everyday' }));
    expect(await screen.findByText('Too many model tests in a short time. Try again in 42 seconds.')).toBeInTheDocument();
  });

  it('explains why an untested model cannot be switched on', async () => {
    const user = await show([provider([everyday, model('m2', 'Strong', { enabled: false, needsTest: true, lastTestedAt: null, lastTestResult: null })])]);
    mocked.updateLlmModel.mockRejectedValue(new ApiError('Conflict', 409, 'MODEL_NOT_TESTED'));
    await user.click(screen.getByLabelText('Strong enabled'));
    expect(await screen.findByText('"Strong" must pass its test first. Test it, then try again.')).toBeInTheDocument();
    expect(mocked.updateLlmModel).toHaveBeenCalledWith('p1', 'm2', { enabled: true });
  });

  it('changes the default after a question that names both models', async () => {
    const user = await show([provider([everyday, strong])]);
    mocked.setDefaultLlmModel.mockResolvedValue({ ...strong, isDefault: true });
    await user.click(screen.getByRole('button', { name: 'Make Strong the default' }));
    const question = within(await screen.findByRole('dialog', { name: 'Change the default model?' }));
    expect(question.getByText(/"Strong" becomes the default model in place of "Everyday"/)).toBeInTheDocument();
    expect(mocked.setDefaultLlmModel).not.toHaveBeenCalled();
    await user.click(question.getByRole('button', { name: 'Make default' }));
    await waitFor(() => expect(mocked.setDefaultLlmModel).toHaveBeenCalledWith('m2'));
  });

  it.each([
    ['everyone', /Everyone can still use "Everyday"\.$/],
    ['some', /After this only the people it is shared with and admins can use "Everyday"\.$/],
    ['administrators', /After this only admins can use "Everyday"\.$/],
  ] as const)('says who keeps the previous default model shared with %s', async (sharedWith, words) => {
    const user = await show([provider([{ ...everyday, sharedWith }, strong])]);
    await user.click(screen.getByRole('button', { name: 'Make Strong the default' }));
    const question = within(await screen.findByRole('dialog', { name: 'Change the default model?' }));
    expect(question.getByText(words)).toBeInTheDocument();
  });

  it('names the model whose steps stop a delete', async () => {
    const user = await show([provider([{ ...everyday, steps: { router: { model: 'm2-name' } } }, strong])]);
    mocked.deleteLlmModel.mockRejectedValue(new ApiError('Conflict', 409, 'MODEL_USED_BY_STEPS', { models: [{ id: 'm1', name: 'Everyday' }] }));
    await user.click(screen.getByRole('button', { name: 'Delete Strong' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('The step settings of "Everyday" use "Strong". Change them first.')).toBeInTheDocument();
  });

  it('refuses to switch off the provider of the default model', async () => {
    const user = await show([provider([everyday])]);
    mocked.updateLlmProvider.mockRejectedValue(new ApiError('Conflict', 409, 'MODEL_IS_DEFAULT'));
    await user.click(screen.getByLabelText('OpenAI enabled'));
    expect(await screen.findByText('"OpenAI" has the default model. Choose a default model of another provider first.')).toBeInTheDocument();
    expect(mocked.updateLlmProvider).toHaveBeenCalledWith('p1', { enabled: false });
  });

  it('asks for a new test after the provider changed', async () => {
    const user = await show([provider([{ ...everyday, needsTest: true }, strong])]);
    mocked.testLlmModel.mockResolvedValue({ success: true, message: '', checks: PASSED });
    expect(screen.getAllByRole('button', { name: /^Test again/ })).toHaveLength(1);
    mocked.getAdminLlmProviders.mockResolvedValue({ providers: [provider([everyday, strong])] });
    await user.click(screen.getByRole('button', { name: 'Test again: Everyday' }));
    expect(await screen.findByText('Everyday passed its test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Test again/ })).not.toBeInTheDocument();
  });
});
