import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { LlmProviderDialog } from '../../../components/admin/LlmProviderDialog';
import * as api from '../../../services/api';
import { ApiError } from '../../../services/http';
import type { AdminLlmProvider } from '../../../types';
import { mockAdminUser, render } from '../../utils/test-utils';

vi.mock('../../../services/api', () => ({ testLlmProviderConfig: vi.fn() }));
const testConfig = vi.mocked(api.testLlmProviderConfig);

const ownServer = {
  id: 'p1',
  type: 'openai_compatible',
  name: 'In-house models',
  enabled: true,
  isDefault: false,
  model: '',
  config: { baseUrl: 'https://models.example.internal/v1', apiKey: '********', headers: { 'X-Team': '********' }, structuredOutput: 'tool' },
  createdAt: '',
  updatedAt: '',
  models: [{ id: 'm1', model: 'm1-name', enabled: true }],
} as unknown as AdminLlmProvider;

const onSave = vi.fn();
const onClose = vi.fn();

function open(provider?: AdminLlmProvider, existingNames: string[] = []) {
  render(<LlmProviderDialog provider={provider} existingNames={existingNames} onClose={onClose} onSave={onSave} />, { wrapperOptions: { user: mockAdminUser } });
  return userEvent.setup();
}

async function chooseType(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('combobox', { name: /Provider type/ }));
  await user.click(within(screen.getByRole('listbox')).getByRole('option', { name }));
}

beforeEach(() => {
  testConfig.mockReset();
  onClose.mockReset();
  onSave.mockReset().mockResolvedValue(undefined);
});

describe('LlmProviderDialog (#1391)', () => {
  it('adds a second provider of a type with its own name', async () => {
    const user = open(undefined, ['OpenAI']);
    await user.type(screen.getByLabelText(/^API key/), 'a-key');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(await screen.findByText('Another provider is already called "OpenAI"')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/^Name/));
    await user.type(screen.getByLabelText(/^Name/), 'OpenAI, finance');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ type: 'openai', name: 'OpenAI, finance', enabled: true, isDefault: false, config: { apiKey: 'a-key' } }));
    expect(onClose).toHaveBeenCalled();
  });

  it('tests an own server before saving; the key is optional and the advanced settings are closed at first', async () => {
    testConfig.mockResolvedValue({ success: true, message: 'The server answered.' });
    const user = open();
    await chooseType(user, 'OpenAI-compatible (your own server)');
    expect(screen.getByLabelText(/^Name/)).toHaveValue('');
    expect(screen.getByLabelText('API key (optional)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Advanced settings/ })).toHaveAttribute('aria-expanded', 'false');

    await user.type(screen.getByLabelText(/^Name/), 'In-house models');
    await user.type(screen.getByLabelText(/^Server address/), 'https://models.example.internal/v1');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Test passed. The server answered.')).toBeInTheDocument();
    const config = { baseUrl: 'https://models.example.internal/v1', structuredOutput: 'json_schema', sendsReasoningEffort: false, maxTokensField: 'max_tokens' };
    expect(testConfig).toHaveBeenCalledWith({ type: 'openai_compatible', config });

    // A change makes the result old.
    await user.type(screen.getByLabelText(/^Server address/), '/x');
    expect(screen.queryByText(/Test passed/)).not.toBeInTheDocument();
  });

  it('refuses an address with a user name or a query', async () => {
    const user = open();
    await chooseType(user, 'OpenAI-compatible (your own server)');
    await user.type(screen.getByLabelText(/^Server address/), 'https://ana:x@models.example.internal/v1');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(screen.getByText(/Leave the user name and password out/)).toBeInTheDocument();
    expect(testConfig).not.toHaveBeenCalled();
  });

  it('sends headers and the settings for differences between servers', async () => {
    const user = open();
    await chooseType(user, 'OpenAI-compatible (your own server)');
    await user.type(screen.getByLabelText(/^Name/), 'Gateway');
    await user.type(screen.getByLabelText(/^Server address/), 'http://localhost:8000/v1');
    await user.click(screen.getByRole('button', { name: /Advanced settings/ }));
    await user.click(screen.getByLabelText('The server accepts a reasoning effort'));
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.type(screen.getByLabelText('Header name'), 'X-Team');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(screen.getByText('Give the header a value')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Value'), 'sales');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    await waitFor(() => expect(onSave.mock.calls[0][0].config).toMatchObject({ headers: { 'X-Team': 'sales' }, sendsReasoningEffort: true }));
  });

  it('a rename sends no settings', async () => {
    const user = open(ownServer);
    await user.clear(screen.getByLabelText(/^Name/));
    await user.type(screen.getByLabelText(/^Name/), 'House models');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ name: 'House models' }));
  });

  it('a changed setting keeps the stored secrets and says that the models need a new test', async () => {
    const user = open(ownServer);
    await user.click(screen.getByRole('button', { name: /Advanced settings/ }));
    await user.click(screen.getByLabelText('The server accepts a reasoning effort'));
    expect(screen.getByText('After you save, each model of this provider needs a new test.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave.mock.calls[0][0].config).toMatchObject({ apiKey: '********', headers: { 'X-Team': '********' }, sendsReasoningEffort: true }));
  });

  it('asks for the key again when the address changes, and names the stored provider in a test', async () => {
    testConfig.mockResolvedValue({ success: false, message: 'The server refused the key.' });
    const user = open(ownServer);
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Test failed. The server refused the key.')).toBeInTheDocument();
    expect(testConfig.mock.calls[0][0]).toMatchObject({ providerId: 'p1', config: { apiKey: '********', headers: { 'X-Team': '********' }, structuredOutput: 'tool' } });

    // The same address with a slash at its end is not another one.
    await user.type(screen.getByLabelText(/^Server address/), '/');
    expect(screen.queryByText(/^The address changed/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/^Server address/), '2');
    expect(screen.getByText('The address changed. Enter the key again, or leave this empty if the server needs none.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Look at the headers in the advanced settings.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('removes the stored key and the last header', async () => {
    const user = open(ownServer);
    await user.click(screen.getByRole('button', { name: 'Remove the stored key' }));
    expect(screen.getByText('The stored key is deleted when you save.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Advanced settings/ }));
    await user.click(screen.getByRole('button', { name: /^Remove header/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].config).toMatchObject({ apiKey: null, headers: {} });
  });

  it('never sends the stored key to another address', async () => {
    const user = open({ ...ownServer, config: { ...ownServer.config, headers: undefined } } as AdminLlmProvider);
    await user.type(screen.getByLabelText(/^Server address/), '2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].config).toMatchObject({ baseUrl: 'https://models.example.internal/v12', apiKey: null });
  });

  it('takes over the way of structured output that a test proposes', async () => {
    testConfig.mockResolvedValue({
      success: true,
      message: 'Connection successful',
      checks: { connection: { status: 'passed' }, structuredOutput: { status: 'failed', message: 'Refused.' }, toolCalling: { status: 'passed' } },
      structuredOutputProposal: 'json_object',
    });
    const user = open(ownServer);
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('The connection works, but not every check passed.')).toBeInTheDocument();
    expect(testConfig.mock.calls[0][0]).toMatchObject({ model: 'm1-name' });
    await user.click(screen.getByRole('button', { name: 'Use JSON object' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].config).toMatchObject({ structuredOutput: 'json_object', apiKey: '********' });
  });

  it('shows the sentence of a refused setting without its path', async () => {
    testConfig.mockRejectedValue(new ApiError('Validation failed: config.headers: Knecta sets this header itself: connection', 400, 'BAD_REQUEST', { fields: [{ path: 'config.headers', message: 'Knecta sets this header itself: connection' }] }));
    const user = open(ownServer);
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Knecta sets this header itself: connection')).toBeInTheDocument();
  });

  it('explains a name that is taken on the server', async () => {
    onSave.mockRejectedValue(new ApiError('Conflict', 409, 'PROVIDER_NAME_TAKEN'));
    const user = open();
    await user.type(screen.getByLabelText(/^API key/), 'a-key');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(await screen.findByText('Another provider is already called "OpenAI". Choose another name.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
