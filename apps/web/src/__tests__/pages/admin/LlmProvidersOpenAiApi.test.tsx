// "OpenAI API" on /admin/settings/llm-providers (#1562): the switch between
// the Responses API and Chat Completions.
import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import LlmProvidersPage from '../../../pages/admin/LlmProvidersPage';
import type { AdminLlmProvider, LlmProviderType, SystemSettings } from '../../../types';
import { mockSystemSettings } from '../../mocks/data';
import { server } from '../../mocks/server';
import { mockAdminUser, render, type MockUser } from '../../utils/test-utils';

const provider = (type: LlmProviderType, name: string): AdminLlmProvider => ({
  id: `p-${type}`, type, name, enabled: true, isDefault: false, model: '', config: {},
  lastTestedAt: null, lastTestResult: null, lastTestChecks: null, createdAt: '', updatedAt: '', models: [],
});
const OPENAI = provider('openai', 'Main provider');
const AZURE = provider('azure_openai', 'Azure');

let settings: SystemSettings;
let reads: number;
let sent: { body: unknown; ifMatch: string | null }[];

function show(providers: AdminLlmProvider[] | 'fails', permissions = mockAdminUser.permissions) {
  server.use(
    http.get('*/api/llm/providers', () =>
      providers === 'fails' ? HttpResponse.json({ code: 'INTERNAL', message: 'No providers' }, { status: 500 }) : HttpResponse.json({ data: { providers } }),
    ),
  );
  const user: MockUser = { ...mockAdminUser, permissions };
  render(<LlmProvidersPage />, { wrapperOptions: { user } });
  return userEvent.setup();
}
const without = (...taken: string[]) => mockAdminUser.permissions.filter((p) => !taken.includes(p));
const theSwitch = () => screen.findByRole('switch', { name: 'Use the Responses API' });
const section = () => screen.queryByRole('region', { name: 'OpenAI API' });

beforeEach(() => {
  settings = { ...mockSystemSettings, version: 7 };
  reads = 0;
  sent = [];
  server.use(
    http.get('*/api/system-settings', () => {
      reads += 1;
      return HttpResponse.json({ data: settings });
    }),
    http.patch('*/api/system-settings', async ({ request }) => {
      const body = (await request.json()) as Partial<SystemSettings>;
      sent.push({ body, ifMatch: request.headers.get('If-Match') });
      settings = { ...settings, ...body, version: settings.version + 1 };
      return HttpResponse.json({ data: settings });
    }),
  );
});

describe('the OpenAI API section of LLM providers (#1562)', () => {
  it('is on by default, below the providers, and says what it does', async () => {
    show([AZURE, OPENAI]);
    const control = await theSwitch();
    expect(control).toBeChecked();
    expect(control).toBeEnabled();
    expect(control).toHaveAccessibleDescription(/If calls to OpenAI fail, switch it off: they go back to Chat Completions, except web search.*Azure OpenAI and other providers are not affected/);
    expect(screen.getByRole('region', { name: 'Main provider' }).compareDocumentPosition(section()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText(/^Read-only/)).not.toBeInTheDocument();
  });

  it('shows a stored off', async () => {
    settings.llm = { openaiResponsesApi: { enabled: false } };
    show([OPENAI]);
    expect(await theSwitch()).not.toBeChecked();
    expect(within(section()!).getByText('Off')).toBeInTheDocument();
  });

  it('sends only its own block, in both directions', async () => {
    const user = show([OPENAI]);
    await user.click(await theSwitch());
    expect(await screen.findByText('OpenAI is called through Chat Completions')).toBeInTheDocument();
    await waitFor(async () => expect(await theSwitch()).toBeEnabled());
    expect(await theSwitch()).not.toBeChecked();
    await user.click(await theSwitch());
    expect(await screen.findByText('OpenAI is called through the Responses API')).toBeInTheDocument();
    expect(sent).toEqual([
      { body: { llm: { openaiResponsesApi: { enabled: false } } }, ifMatch: '7' },
      { body: { llm: { openaiResponsesApi: { enabled: true } } }, ifMatch: '8' },
    ]);
  });

  it('goes back to the stored value and says why when the save fails', async () => {
    server.use(http.patch('*/api/system-settings', () => HttpResponse.json({ code: 'INTERNAL', message: 'Could not save' }, { status: 500 })));
    const user = show([OPENAI]);
    await user.click(await theSwitch());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(async () => expect(await theSwitch()).toBeEnabled());
    expect(await theSwitch()).toBeChecked();
  });

  it('is read-only without system_settings:write', async () => {
    show([OPENAI], without('system_settings:write'));
    expect(await theSwitch()).toBeDisabled();
    expect(screen.getByText('Read-only: you can view this setting but not change it.')).toBeInTheDocument();
  });

  it('is not there, and reads no settings, without system_settings:read', async () => {
    show([OPENAI], without('system_settings:read', 'system_settings:write'));
    await screen.findByRole('region', { name: 'Main provider' });
    expect(section()).not.toBeInTheDocument();
    expect(reads).toBe(0);
  });

  it('is hidden when only other providers exist', async () => {
    show([AZURE, provider('openai_compatible', 'In-house')]);
    await screen.findByRole('region', { name: 'In-house' });
    expect(section()).not.toBeInTheDocument();
    expect(reads).toBe(0);
  });

  it('is shown with no saved provider: the environment may name OpenAI', async () => {
    show([]);
    expect(await theSwitch()).toBeChecked();
    expect(screen.getByText('No LLM providers yet')).toBeInTheDocument();
  });

  it('is hidden when the providers could not be loaded', async () => {
    show('fails');
    await screen.findByRole('alert');
    expect(section()).not.toBeInTheDocument();
  });

  it('leaves the providers as they are when the settings do not load, and tries again', async () => {
    let down = true;
    server.use(http.get('*/api/system-settings', () => (down ? HttpResponse.json({ code: 'INTERNAL', message: 'x' }, { status: 500 }) : HttpResponse.json({ data: settings }))));
    const user = show([OPENAI]);
    await waitFor(() => expect(section()).toBeInTheDocument());
    expect(await within(section()!).findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Use the Responses API' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add model to Main provider' })).toBeEnabled();
    down = false;
    await user.click(within(section()!).getByRole('button', { name: /again|retry/i }));
    expect(await theSwitch()).toBeChecked();
  });
});
