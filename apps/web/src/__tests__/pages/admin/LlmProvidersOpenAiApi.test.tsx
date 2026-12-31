// "OpenAI API" on /admin/settings/llm-providers (#1562, #1563): one switch
// for OpenAI and one for Azure OpenAI, between the Responses API and Chat
// Completions.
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
const theSwitch = () => screen.findByRole('switch', { name: 'Use the Responses API for OpenAI' });
const azureSwitch = () => screen.findByRole('switch', { name: 'Use the Responses API for Azure OpenAI' });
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
      settings = { ...settings, llm: { ...settings.llm, ...body.llm }, version: settings.version + 1 };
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
    show([provider('openai_compatible', 'In-house')]);
    await screen.findByRole('region', { name: 'In-house' });
    expect(section()).not.toBeInTheDocument();
    expect(reads).toBe(0);
  });

  it('is shown with no saved provider: the environment may name either', async () => {
    show([]);
    expect(await theSwitch()).toBeChecked();
    expect(await azureSwitch()).not.toBeChecked();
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
    expect(screen.queryByRole('switch', { name: 'Use the Responses API for OpenAI' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add model to Main provider' })).toBeEnabled();
    down = false;
    await user.click(within(section()!).getByRole('button', { name: /again|retry/i }));
    expect(await theSwitch()).toBeChecked();
  });
});

describe('the switch for Azure OpenAI (#1563)', () => {
  it.each([['no llm block', undefined], ['an empty llm block', {}]])('is off, and that of OpenAI on, with %s', async (_, llm) => {
    settings.llm = llm;
    show([OPENAI, AZURE]);
    expect(await azureSwitch()).not.toBeChecked();
    expect(await theSwitch()).toBeChecked();
  });

  it('says what it does, and what to do after switching it on', async () => {
    show([OPENAI, AZURE]);
    const control = await azureSwitch();
    expect(control).toBeEnabled();
    expect(control).toHaveAccessibleDescription(/On, chat calls go to the v1 address of the endpoint, and the saved API version is not used\..*GPT-4 and GPT-3\.5.*run the provider’s Test after switching it on, and switch it off if calls fail\. Off, chat calls use Chat Completions with the saved API version, except web search and, from API version 2025-03-01-preview, function tools/);
  });

  it('shows a stored on, whatever the other is', async () => {
    settings.llm = { openaiResponsesApi: { enabled: false }, azureOpenaiResponsesApi: { enabled: true } };
    show([OPENAI, AZURE]);
    expect(await azureSwitch()).toBeChecked();
    expect(await theSwitch()).not.toBeChecked();
  });

  it('shows only the switch of the provider that is saved', async () => {
    show([AZURE]);
    expect(await azureSwitch()).toBeInTheDocument();
    expect(within(section()!).getAllByRole('switch')).toHaveLength(1);
  });

  it('sends only its own key, in both directions', async () => {
    const user = show([OPENAI, AZURE]);
    await user.click(await azureSwitch());
    expect(await screen.findByText('Azure OpenAI is called through the Responses API')).toBeInTheDocument();
    await waitFor(async () => expect(await azureSwitch()).toBeEnabled());
    expect(await azureSwitch()).toBeChecked();
    expect(await theSwitch()).toBeChecked();
    await user.click(await azureSwitch());
    expect(await screen.findByText('Azure OpenAI is called through Chat Completions')).toBeInTheDocument();
    expect(sent).toEqual([
      { body: { llm: { azureOpenaiResponsesApi: { enabled: true } } }, ifMatch: '7' },
      { body: { llm: { azureOpenaiResponsesApi: { enabled: false } } }, ifMatch: '8' },
    ]);
  });

  it('can be changed while the other is being saved: each is sent on the version the other left', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.patch('*/api/system-settings', async ({ request }) => {
        const body = (await request.json()) as Partial<SystemSettings>;
        const ifMatch = request.headers.get('If-Match');
        sent.push({ body, ifMatch });
        await held;
        if (ifMatch !== String(settings.version)) return HttpResponse.json({ code: 'CONFLICT', message: 'Stale' }, { status: 409 });
        settings = { ...settings, llm: { ...settings.llm, ...body.llm }, version: settings.version + 1 };
        return HttpResponse.json({ data: settings });
      }),
    );
    const user = show([OPENAI, AZURE]);
    await user.click(await theSwitch());
    expect(await theSwitch()).toBeDisabled();
    expect(await azureSwitch()).toBeEnabled();
    await user.click(await azureSwitch());
    release();
    await waitFor(async () => expect(await azureSwitch()).toBeEnabled());
    expect(await theSwitch()).toBeEnabled();
    expect(sent.map((s) => s.ifMatch)).toEqual(['7', '8']);
    expect(settings.llm).toEqual({ openaiResponsesApi: { enabled: false }, azureOpenaiResponsesApi: { enabled: true } });
    expect(await theSwitch()).not.toBeChecked();
    expect(await azureSwitch()).toBeChecked();
    expect(screen.queryByText(/Stale|updated elsewhere/)).not.toBeInTheDocument();
  });

  it('keeps its error while the other switch is saved, until it is tried again', async () => {
    let down = true;
    server.use(
      http.patch('*/api/system-settings', async ({ request }) => {
        const body = (await request.json()) as Partial<SystemSettings>;
        if (down && body.llm?.azureOpenaiResponsesApi) return HttpResponse.json({ code: 'INTERNAL', message: 'Could not save' }, { status: 500 });
        settings = { ...settings, llm: { ...settings.llm, ...body.llm }, version: settings.version + 1 };
        return HttpResponse.json({ data: settings });
      }),
    );
    const user = show([OPENAI, AZURE]);
    await user.click(await azureSwitch());
    expect(await screen.findByText('Could not save')).toBeInTheDocument();
    expect(await azureSwitch()).not.toBeChecked();
    await user.click(await theSwitch());
    expect(await screen.findByText('OpenAI is called through Chat Completions')).toBeInTheDocument();
    expect(await theSwitch()).not.toBeChecked();
    expect(screen.getByText('Could not save')).toBeInTheDocument();
    down = false;
    await user.click(await azureSwitch());
    expect(await screen.findByText('Azure OpenAI is called through the Responses API')).toBeInTheDocument();
    expect(screen.queryByText('Could not save')).not.toBeInTheDocument();
  });

  it('is read-only, as the other, without system_settings:write', async () => {
    show([OPENAI, AZURE], without('system_settings:write'));
    expect(await azureSwitch()).toBeDisabled();
    expect(await theSwitch()).toBeDisabled();
    expect(screen.getByText('Read-only: you can view these settings but not change them.')).toBeInTheDocument();
  });

  it('is not there, and reads no settings, without system_settings:read', async () => {
    show([OPENAI, AZURE], without('system_settings:read', 'system_settings:write'));
    await screen.findByRole('region', { name: 'Azure' });
    expect(section()).not.toBeInTheDocument();
    expect(reads).toBe(0);
  });
});
