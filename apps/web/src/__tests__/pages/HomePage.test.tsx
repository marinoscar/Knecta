import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockUser, type MockUser } from '../utils/test-utils';
import { aiBudget, nearBudget } from '../helpers/aiBudget';
import HomePage, { HOME_ONTOLOGY_STORAGE_KEY } from '../../pages/HomePage';
import { setPreferredTimeZone } from '../../ui';
import { NotificationContext } from '../../contexts/NotificationContext';
import type { HomeSummary } from '../../types';
import type { UseHomeSummaryResult } from '../../hooks/useHomeSummary';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('../../hooks/useHomeSummary');
vi.mock('../../hooks/useLlmModels');
vi.mock('../../hooks/useUserSettings');
vi.mock('../../services/aiUsage', () => ({ getMyBudget: vi.fn() }));
vi.mock('../../services/api', () => ({
  createDataChat: vi.fn(),
  // No starter questions unless a test says otherwise (HOME.10).
  getStarterQuestions: vi.fn(() => Promise.resolve({ ontologyId: 'ont-1', questions: [] })),
}));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: vi.fn() };
});

import { useHomeSummary } from '../../hooks/useHomeSummary';
import { useLlmModels } from '../../hooks/useLlmModels';
import { GPT, MODELS, OPUS, SONNET } from '../helpers/models';
import { LAST_MODEL_STORAGE_KEY } from '../../components/ask';
import type { AvailableModel } from '../../types';
import { useUserSettings } from '../../hooks/useUserSettings';
import * as api from '../../services/api';
import { getMyBudget } from '../../services/aiUsage';
import { useNavigate } from 'react-router-dom';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const mockNavigate = vi.fn();
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const builder: MockUser = {
  ...mockUser,
  displayName: 'María López',
  email: 'maria.lopez@example.com',
  roles: [{ name: 'admin' }],
  permissions: [...mockUser.permissions, 'connections:write', 'llm_providers:write', 'ontologies:write', 'semantic_models:read', 'semantic_models:generate'],
};

function readySummary(overrides: Partial<HomeSummary> = {}): HomeSummary {
  return {
    state: 'ready',
    defaultOntologyId: 'ont-sales',
    ontologies: [
      {
        id: 'ont-sales',
        name: 'Sales',
        description: 'Orders, customers and revenue',
        conceptCount: 214,
        datasetCount: 42,
        verifiedAnswerCount: 18,
        valuesRefreshedAt: minutesAgo(120),
        outOfDate: false,
      },
      {
        id: 'ont-field',
        name: 'Field operations',
        description: null,
        conceptCount: null,
        datasetCount: 12,
        verifiedAnswerCount: 0,
        valuesRefreshedAt: null,
        outOfDate: true,
      },
    ],
    recentChats: [
      {
        id: 'chat-1',
        name: 'Top customers by revenue',
        ontologyId: 'ont-sales',
        ontologyName: 'Sales',
        updatedAt: minutesAgo(25),
        lastAnswer: { status: 'answered', mode: 'standard', verified: true, caveatCount: 0 },
      },
      {
        id: 'chat-2',
        name: 'Why did returns rise in the third quarter?',
        ontologyId: 'ont-sales',
        ontologyName: 'Sales',
        updatedAt: minutesAgo(40),
        lastAnswer: { status: 'running', mode: 'deep_research', verified: false, caveatCount: 0 },
      },
      {
        id: 'chat-3',
        name: 'Overdue work orders by field',
        ontologyId: 'ont-field',
        ontologyName: 'Field operations',
        updatedAt: minutesAgo(180),
        lastAnswer: { status: 'answered', mode: 'standard', verified: false, caveatCount: 1 },
      },
      {
        id: 'chat-4',
        name: 'A fourth chat that is not shown',
        ontologyId: 'ont-sales',
        ontologyName: 'Sales',
        updatedAt: minutesAgo(600),
        lastAnswer: null,
      },
    ],
    attention: [
      { kind: 'ontology_out_of_date', severity: 'warning', entityId: 'ont-field', entityName: 'Field operations', at: minutesAgo(60 * 24), count: null },
      { kind: 'semantic_model_run_failed', severity: 'error', entityId: 'sm-9', entityName: 'Inventory', at: minutesAgo(40), count: null },
      { kind: 'draft_concepts', severity: 'info', entityId: 'ont-sales', entityName: 'Sales', at: minutesAgo(90), count: 14 },
    ],
    counts: { connections: 3, semanticModels: 4, ontologies: 3 },
    setup: null,
    sectionErrors: [],
    ...overrides,
  };
}

function mockSummary(summary: HomeSummary | null, extra: Partial<UseHomeSummaryResult> = {}) {
  vi.mocked(useHomeSummary).mockReturnValue({
    summary,
    isLoading: false,
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    ...extra,
  });
}

function mockModels(models: AvailableModel[], noProvider = false) {
  vi.mocked(useLlmModels).mockReturnValue({ models, isLoading: false, error: null, noProvider, refresh: vi.fn() });
}

/** The setup file's Notification mock; home must never call it on load. */
const requestPermission = () => (window.Notification as unknown as { requestPermission: ReturnType<typeof vi.fn> }).requestPermission;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mockSummary(readySummary());
  mockModels([SONNET]);
  vi.mocked(useUserSettings).mockReturnValue({
    settings: { theme: 'system', profile: { displayName: null, useProviderImage: true, customImageUrl: null }, version: 1 } as any,
    isLoading: false,
    error: null,
    isSaving: false,
    updateSettings: vi.fn(),
    updateTheme: vi.fn(),
    updateProfile: vi.fn(),
    updateDefaultModel: vi.fn(),
    refresh: vi.fn(),
  });
  vi.mocked(useNavigate).mockReturnValue(mockNavigate);
});

const renderAs = (user: MockUser = builder) => render(<HomePage />, { wrapperOptions: { user } });

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HomePage, ready to ask', () => {
  it('has one h1, "What do you want to know?", under a greeting with the first name', () => {
    renderAs();

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('What do you want to know?');
    expect(screen.getByText(/^Good (morning|afternoon|evening), María$/)).toBeInTheDocument();
  });

  it('shows the hero composer with the default ontology selected and focused', () => {
    renderAs();

    const composer = screen.getByTestId('ask-composer');
    expect(composer).toHaveAttribute('data-variant', 'hero');
    expect(within(composer).getByRole('button', { name: /change the data/i })).toHaveTextContent('Sales');
    expect(screen.getByLabelText('Your question')).toHaveFocus();
  });

  it('shows the status line of the selected ontology', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
    mockSummary(readySummary());
    renderAs();

    const status = screen.getByTestId('home-ontology-status');
    expect(status).toHaveTextContent('Sales is ready');
    expect(status).toHaveTextContent('214 business concepts');
    expect(status).toHaveTextContent('42 datasets');
    expect(status).toHaveTextContent('18 verified answers');
    expect(status).toHaveTextContent('Values refreshed 2 h ago');
    expect(within(status).getByRole('link', { name: "Explore what's in Sales" })).toHaveAttribute('href', '/ontologies/ont-sales');
    vi.useRealTimers();
  });

  it('says an out-of-date ontology may be out of date and omits missing figures', () => {
    mockSummary(readySummary({ defaultOntologyId: 'ont-field' }));
    renderAs();

    const status = screen.getByTestId('home-ontology-status');
    expect(status).toHaveTextContent('Field operations may be out of date');
    expect(status).toHaveTextContent('12 datasets');
    expect(status).not.toHaveTextContent('business concepts');
    expect(status).not.toHaveTextContent('verified answers');
    expect(status).not.toHaveTextContent('Values refreshed');
  });

  it('lists at most three recent chats with their outcome', () => {
    renderAs();

    const recent = screen.getByTestId('home-recent-chats');
    const links = within(recent).getAllByRole('link');
    expect(within(recent).getByRole('link', { name: 'All chats' })).toHaveAttribute('href', '/agent');
    const chatLinks = links.filter((l) => l.getAttribute('href')?.startsWith('/agent/'));
    expect(chatLinks).toHaveLength(3);
    expect(chatLinks[0]).toHaveAttribute('href', '/agent/chat-1');
    expect(chatLinks[0]).toHaveTextContent('Verified answer');
    expect(chatLinks[1]).toHaveTextContent('Deep research running');
    expect(chatLinks[2]).toHaveTextContent('Answered, 1 caveat');
    expect(within(recent).queryByText('A fourth chat that is not shown')).not.toBeInTheDocument();
  });

  it('lists what needs attention, with the problem in words and a link to fix it', () => {
    renderAs();

    const attention = screen.getByTestId('home-attention');
    expect(within(attention).getByRole('link', { name: /Field operations is out of date/ })).toHaveAttribute('href', '/ontologies/ont-field');
    expect(within(attention).getByRole('link', { name: /Semantic model run failed/ })).toHaveAttribute('href', '/semantic-models/sm-9');
    expect(within(attention).getByRole('link', { name: /14 draft concepts wait for review/ })).toHaveAttribute('href', '/ontologies/ont-sales?view=business');
    expect(screen.queryByText(/shown to people who build/i)).not.toBeInTheDocument();
  });

  it.each([
    [2, '2 breaking changes in the source. Open the Doctor.'],
    [1, '1 breaking change in the source. Open the Doctor.'],
    [null, 'Breaking changes in the source. Open the Doctor.'],
  ])('links an ontology that needs treatment to its Doctor (count %s)', (count, detail) => {
    mockSummary(readySummary({
      attention: [
        { kind: 'ontology_needs_treatment', severity: 'error', entityId: 'ont-field', entityName: 'Field operations', at: minutesAgo(30), count },
      ],
    }));
    renderAs();

    const link = within(screen.getByTestId('home-attention')).getByRole('link', { name: /Field operations needs treatment/ });
    expect(link).toHaveAttribute('href', '/ontologies/ont-field?section=doctor');
    expect(within(link).getByText(detail)).toBeInTheDocument();
  });

  it('shows the data counts and "Add data" in the footer', () => {
    renderAs();

    const footer = screen.getByTestId('home-your-data');
    expect(within(footer).getByRole('link', { name: '3 connections' })).toHaveAttribute('href', '/connections');
    expect(within(footer).getByRole('link', { name: '4 semantic models' })).toHaveAttribute('href', '/semantic-models');
    expect(within(footer).getByRole('link', { name: '3 ontologies' })).toHaveAttribute('href', '/ontologies');
    expect(within(footer).getByRole('link', { name: 'Add data' })).toHaveAttribute('href', '/connections');
  });

  it('omits a count that is null', () => {
    mockSummary(readySummary({ counts: { connections: null, semanticModels: 2, ontologies: 1 } }));
    renderAs();

    const footer = screen.getByTestId('home-your-data');
    expect(within(footer).queryByText(/connections?$/)).not.toBeInTheDocument();
    expect(within(footer).getByRole('link', { name: '2 semantic models' })).toBeInTheDocument();
    expect(within(footer).getByRole('link', { name: '1 ontology' })).toBeInTheDocument();
  });

  it('has none of the removed parts: counter band, quick actions, notification banner', () => {
    renderAs();

    expect(screen.queryByText(/databases connected/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/quick actions/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/enable notifications/i)).not.toBeInTheDocument();
  });
});

describe('HomePage, sections', () => {
  it('shows "Your chats will appear here." when there are no recent chats', () => {
    mockSummary(readySummary({ recentChats: [] }));
    renderAs();

    expect(within(screen.getByTestId('home-recent-chats')).getByText('Your chats will appear here.')).toBeInTheDocument();
  });

  it('renders no attention section for a Viewer (empty list) and gives recent chats the full width', () => {
    mockSummary(readySummary({ attention: [] }));
    renderAs(mockUser);

    expect(screen.queryByTestId('home-attention')).not.toBeInTheDocument();
    expect(screen.queryByText('Needs your attention')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-sections')).toHaveAttribute('data-columns', '1');
  });

  it('puts both sections directly in one two-column grid, with no MUI Grid container (issue #496)', () => {
    // An MUI `Grid container` compensates its item padding with negative margins; the page's
    // `Stack` resets them, which pushed both sections right of the column and past its edge.
    mockSummary(readySummary());
    const { container } = renderAs();

    const sections = screen.getByTestId('home-sections');
    expect(sections).toHaveAttribute('data-columns', '2');
    expect(screen.getByTestId('home-recent-chats').parentElement).toBe(sections);
    expect(screen.getByTestId('home-attention').parentElement).toBe(sections);
    expect(container.querySelector('.MuiGrid-container')).toBeNull();
  });

  it('renders no attention section when attention is null', () => {
    mockSummary(readySummary({ attention: null }));
    renderAs();

    expect(screen.queryByTestId('home-attention')).not.toBeInTheDocument();
  });

  it('says a failed section could not load, with a retry, and never shows a zero for it', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    mockSummary(readySummary({ recentChats: null, attention: null, counts: null, sectionErrors: ['recentChats', 'attention', 'counts'] }), { refresh });
    renderAs();

    const recent = screen.getByTestId('home-recent-chats');
    expect(within(recent).getByText('Could not load.')).toBeInTheDocument();
    expect(within(recent).queryByText('Your chats will appear here.')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('home-attention')).getByText('Could not load.')).toBeInTheDocument();
    const footer = screen.getByTestId('home-your-data');
    expect(within(footer).getByText('Could not load.')).toBeInTheDocument();
    expect(within(footer).queryByText(/^0 /)).not.toBeInTheDocument();

    await userEvent.click(within(recent).getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('shows skeletons while the summary loads', () => {
    mockSummary(null, { isLoading: true });
    renderAs();

    expect(screen.getByTestId('home-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('ask-composer')).not.toBeInTheDocument();
  });

  it('shows an error with a retry when the summary request fails', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    mockSummary(null, { error: 'Network error', refresh });
    renderAs();

    expect(screen.getByRole('alert')).toHaveTextContent('Network error');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('keeps the composer usable when a refresh fails after the summary loaded', () => {
    mockSummary(readySummary(), { error: 'Network error' });
    renderAs();

    expect(screen.getByRole('alert')).toHaveTextContent('Network error');
    expect(screen.getByLabelText('Your question')).not.toBeDisabled();
  });
});

describe('HomePage, the scope', () => {
  it('uses the stored ontology when it is still offered', () => {
    window.localStorage.setItem(HOME_ONTOLOGY_STORAGE_KEY, 'ont-field');
    renderAs();

    expect(screen.getByRole('button', { name: /change the data/i })).toHaveTextContent('Field operations');
  });

  it('falls back to the default when the stored ontology is no longer offered', () => {
    window.localStorage.setItem(HOME_ONTOLOGY_STORAGE_KEY, 'ont-gone');
    renderAs();

    expect(screen.getByRole('button', { name: /change the data/i })).toHaveTextContent('Sales');
  });

  it('never selects an ontology switched off for the Data Agent, even from a stored id', async () => {
    // The summary never offers a switched-off ontology; its id may still be in storage.
    window.localStorage.setItem(HOME_ONTOLOGY_STORAGE_KEY, 'ont-disabled');
    vi.mocked(api.createDataChat).mockResolvedValue({ id: 'chat-new' } as any);
    renderAs();

    const scope = screen.getByRole('button', { name: /change the data/i });
    expect(scope).toHaveTextContent('Sales');
    await userEvent.click(scope);
    const items = screen.getAllByRole('menuitemradio').map((i) => i.textContent);
    expect(items).toEqual(['Sales', 'Field operations']);
    await userEvent.keyboard('{Escape}');

    await userEvent.type(screen.getByLabelText('Your question'), 'Revenue by region');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(api.createDataChat).toHaveBeenCalledWith(expect.objectContaining({ ontologyId: 'ont-sales' })));
  });

  it('remembers the ontology the user picks', async () => {
    renderAs();

    await userEvent.click(screen.getByRole('button', { name: /change the data/i }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Field operations' }));

    expect(window.localStorage.getItem(HOME_ONTOLOGY_STORAGE_KEY)).toBe('ont-field');
    expect(screen.getByTestId('home-ontology-status')).toHaveTextContent('Field operations may be out of date');
  });
});

describe('HomePage, asking', () => {
  it('creates a chat and opens it with the question and mode', async () => {
    vi.mocked(api.createDataChat).mockResolvedValue({ id: 'chat-99' } as any);
    renderAs();

    await userEvent.type(screen.getByLabelText('Your question'), 'How many orders last month?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));

    await waitFor(() => {
      expect(api.createDataChat).toHaveBeenCalledWith({
        name: 'How many orders last month?',
        ontologyId: 'ont-sales',
      });
      expect(mockNavigate).toHaveBeenCalledWith('/agent/chat-99', {
        state: { initialQuestion: 'How many orders last month?', initialMode: 'standard' },
      });
    });
  });

  it('names the chat with the first 60 characters of the question', async () => {
    vi.mocked(api.createDataChat).mockResolvedValue({ id: 'chat-100' } as any);
    renderAs();

    await userEvent.type(screen.getByLabelText('Your question'), 'A'.repeat(80));
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));

    await waitFor(() => expect(api.createDataChat).toHaveBeenCalledWith(expect.objectContaining({ name: 'A'.repeat(60) })));
  });

  it('shows a failed ask in the composer with "Try again" and keeps the text', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.createDataChat).mockRejectedValueOnce(new Error('The chat could not be created.'));
    renderAs();

    const input = screen.getByLabelText('Your question');
    await userEvent.type(input, 'Show me top customers');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The chat could not be created.');
    expect(input).toHaveValue('Show me top customers');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();

    vi.mocked(api.createDataChat).mockResolvedValueOnce({ id: 'chat-retry' } as any);
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/agent/chat-retry', expect.anything()));
    consoleError.mockRestore();
  });

  it('disables the composer with the reason when no AI provider is configured', () => {
    mockModels([], true);
    renderAs(mockUser);

    expect(screen.getByLabelText('Your question')).toBeDisabled();
    expect(screen.getByText(/No AI provider is configured.*Ask an administrator to add one\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add a provider' })).not.toBeInTheDocument();
  });

  it('gives someone who manages providers a link to add one', () => {
    mockModels([], true);
    renderAs();

    expect(screen.getByLabelText('Your question')).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Add a provider' })).toHaveAttribute('href', '/admin/settings/llm-providers');
  });
});

describe('HomePage without a model in the list, while a provider answers (#1394)', () => {
  it('asks as usual, and names no model', async () => {
    mockModels([]);
    window.localStorage.setItem(LAST_MODEL_STORAGE_KEY, OPUS.id);
    vi.mocked(api.createDataChat).mockResolvedValue({ id: 'chat-env' } as any);
    renderAs();

    expect(screen.queryByText(/No AI provider is configured/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('ask-model')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Answer options' }));
    expect(screen.getByRole('menuitemradio', { name: /Deep research/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Model/ })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    await userEvent.type(screen.getByLabelText('Your question'), 'Q');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/agent/chat-env', expect.anything()));
    expect(mockNavigate.mock.calls[0][1].state).not.toHaveProperty('initialModel');
  });
});

describe('HomePage, permissions and setup', () => {
  it('requests no browser permission on load', () => {
    renderAs();

    expect(requestPermission()).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /enable/i })).not.toBeInTheDocument();
  });

  it('shows the first-run page for a new workspace, with no ready composer', () => {
    mockSummary(readySummary({ state: 'new', ontologies: [], defaultOntologyId: null, setup: { step: 'connect', connection: null, run: null } }));
    renderAs();

    expect(screen.getByTestId('home-first-run')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Three steps before you can ask' })).toBeInTheDocument();
    expect(screen.getByText('Welcome, María')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect a database' })).toHaveAttribute('href', '/connections');
    expect(screen.queryByText('What do you want to know?')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Set up Knecta' })).not.toBeInTheDocument();
  });

  it('shows the first-run page while setup is under way', () => {
    mockSummary(
      readySummary({
        state: 'setup',
        ontologies: [],
        defaultOntologyId: null,
        setup: { step: 'ontology', connection: { id: 'c-1', name: 'Warehouse' }, run: null },
      }),
    );
    renderAs();

    expect(screen.getByRole('heading', { level: 1, name: 'One step left before you can ask' })).toBeInTheDocument();
    expect(screen.getByText('Done. Warehouse.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create the ontology' })).toHaveAttribute('href', '/ontologies');
  });

  it('says what to do when nothing is shared, and nothing else (#1385)', () => {
    const nothing = readySummary({
      state: 'nothing_shared', ontologies: [], defaultOntologyId: null, recentChats: [], attention: [], setup: null,
      counts: { connections: 0, semanticModels: 0, ontologies: 0 },
    });
    mockSummary(nothing);
    renderAs({ ...builder, displayName: 'Lucía Romero', roles: [{ name: 'viewer' }], permissions: ['data_agent:read', 'data_agent:write', 'ontologies:read', 'connections:read'] } as MockUser);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Lucía');
    expect(screen.getByText('Nothing has been shared with you yet')).toBeInTheDocument();
    expect(screen.getByText('Ask a colleague who builds ontologies, or your Knecta administrator, to share one with you.')).toBeInTheDocument();
    expect(screen.queryByTestId('home-first-run')).not.toBeInTheDocument();
    expect(screen.queryByText('What do you want to know?')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('keeps the chats of before when nothing is shared any more (#1385)', () => {
    const summary = readySummary({ state: 'nothing_shared', ontologies: [], defaultOntologyId: null, attention: [], setup: null });
    summary.recentChats = summary.recentChats!.slice(0, 1).map((c) => ({ ...c, ontologyAccess: 'none' as const }));
    mockSummary(summary);
    renderAs({ ...builder, permissions: ['data_agent:read'] } as MockUser);
    expect(screen.getByText('Nothing has been shared with you yet')).toBeInTheDocument();
    expect(screen.getByText('No access')).toBeInTheDocument();
  });

  it('requests no browser permission on load of the first-run page', () => {
    mockSummary(readySummary({ state: 'new', ontologies: [], defaultOntologyId: null, setup: { step: 'connect', connection: null, run: null } }));
    renderAs();

    expect(requestPermission()).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Notify me in this browser when it is ready' })).not.toBeChecked();
  });

  it('polls while a run is active and switches to the ready home without a reload', () => {
    vi.useFakeTimers();
    try {
      const refresh = vi.fn().mockResolvedValue(undefined);
      const running = readySummary({
        state: 'setup',
        ontologies: [],
        defaultOntologyId: null,
        setup: {
          step: 'model',
          connection: { id: 'c-1', name: 'Warehouse' },
          run: { id: 'run-1', semanticModelName: 'Sales', status: 'executing', progress: { done: 14, total: 23 } },
        },
      });
      mockSummary(running, { refresh });
      const { rerender } = renderAs();

      expect(screen.getByText('14 of 23 tables described')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(refresh).toHaveBeenCalledTimes(1);

      // The next summary says the workspace is ready: the same page now shows the ready home.
      mockSummary(readySummary(), { refresh });
      rerender(<HomePage />);

      expect(screen.queryByTestId('home-first-run')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'What do you want to know?' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a Viewer the steps without buttons', () => {
    mockSummary(readySummary({ state: 'new', ontologies: [], defaultOntologyId: null, setup: { step: 'connect', connection: null, run: null } }));
    renderAs(mockUser);

    expect(screen.queryByRole('link', { name: 'Connect a database' })).not.toBeInTheDocument();
    expect(screen.getByText('Ask an administrator to finish the setup.')).toBeInTheDocument();
  });
  it('polls in the background for a user who opted in, and notifies when it becomes ready', () => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.useFakeTimers();
    try {
      const refresh = vi.fn().mockResolvedValue(undefined);
      const notify = vi.fn().mockResolvedValue(undefined);
      const notifications = { notify, browserPermission: 'granted' as const, requestBrowserPermission: vi.fn(), isSupported: true };
      const page = () => (
        <NotificationContext.Provider value={notifications}>
          <HomePage />
        </NotificationContext.Provider>
      );
      mockSummary(
        readySummary({
          state: 'setup',
          ontologies: [],
          defaultOntologyId: null,
          setup: {
            step: 'model',
            connection: { id: 'c-1', name: 'Warehouse' },
            run: { id: 'run-1', semanticModelName: 'Sales', status: 'executing', progress: { done: 20, total: 23 } },
          },
        }),
        { refresh },
      );
      const { rerender } = render(page(), { wrapperOptions: { user: builder } });
      expect(screen.getByText('You will be notified here when it is ready.')).toBeInTheDocument();

      hidden = true;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();

      // That refresh says the workspace is ready, while the tab is still hidden.
      mockSummary(readySummary(), { refresh });
      rerender(page());

      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Knecta is ready', clickUrl: '/' }));
      act(() => {
        vi.advanceTimersByTime(180_000);
      });
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      hidden = false;
    }
  });

  it('does not poll while hidden, nor notify, for a user who did not opt in', () => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.useFakeTimers();
    try {
      const refresh = vi.fn().mockResolvedValue(undefined);
      mockSummary(
        readySummary({
          state: 'setup',
          ontologies: [],
          defaultOntologyId: null,
          setup: {
            step: 'model',
            connection: { id: 'c-1', name: 'Warehouse' },
            run: { id: 'run-1', semanticModelName: 'Sales', status: 'executing', progress: null },
          },
        }),
        { refresh },
      );
      renderAs();

      hidden = true;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      act(() => {
        vi.advanceTimersByTime(180_000);
      });
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      hidden = false;
    }
  });
});

// ---------------------------------------------------------------------------
// HOME.10 (#452): the parts that waited on epic #333
// ---------------------------------------------------------------------------

const STARTERS = [
  { text: 'Net revenue by region for a quarter', source: 'verified_query' as const },
  { text: 'Average order value per customer segment', source: 'verified_query' as const },
  { text: 'Total revenue by sales territory', source: 'template' as const },
  { text: 'Return rate by product line', source: 'template' as const },
  { text: 'A fifth question that is not shown', source: 'template' as const },
];

describe('HomePage, Deep research in the composer (HOME.10)', () => {
  // The API mock has no features call: the control depends on nothing (#540).
  it('offers Standard and Deep research from the first render, with Standard preselected', async () => {
    renderAs();
    expect(screen.queryByTestId('ask-mode-tag')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Answer options' }));
    expect(screen.getByRole('menuitemradio', { name: /^Standard/ })).toBeChecked();
    expect(screen.getByRole('menuitemradio', { name: /^Deep research/ })).not.toBeChecked();
  });

  it('opens the chat with the chosen mode', async () => {
    vi.mocked(api.createDataChat).mockResolvedValue({ id: 'chat-research' } as any);
    renderAs();

    await userEvent.click(screen.getByRole('button', { name: 'Answer options' }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: /^Deep research/ }));
    await userEvent.type(screen.getByLabelText('Your question'), 'Why did returns rise?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/agent/chat-research', {
        state: { initialQuestion: 'Why did returns rise?', initialMode: 'deep_research' },
      }),
    );
  });
});

describe('HomePage, the model of a new chat (#1394)', () => {
  const ownDefault = (defaultModelId: string | null) =>
    vi.mocked(useUserSettings).mockReturnValue({ settings: { defaultModelId } } as unknown as ReturnType<typeof useUserSettings>);

  async function ask() {
    vi.mocked(api.createDataChat).mockResolvedValue({ id: 'chat-m' } as any);
    await userEvent.type(screen.getByLabelText('Your question'), 'Q');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    return (mockNavigate.mock.calls[0][1] as { state: { initialModel?: unknown } }).state.initialModel;
  }

  it('says nothing about models to someone with one, also when another one is remembered', async () => {
    window.localStorage.setItem(LAST_MODEL_STORAGE_KEY, OPUS.id);
    renderAs();
    expect(screen.queryByTestId('ask-model')).not.toBeInTheDocument();
    expect(await ask()).toBeUndefined();
  });

  it('leaves the choice to the server while the person made none', async () => {
    mockModels(MODELS);
    renderAs();
    expect(screen.getByRole('button', { name: 'Model: Claude Sonnet' })).toBeInTheDocument();
    expect(await ask()).toBeUndefined();
  });

  it('starts with the one last used in this browser', async () => {
    mockModels(MODELS);
    window.localStorage.setItem(LAST_MODEL_STORAGE_KEY, GPT.id);
    renderAs();
    expect(screen.getByRole('button', { name: 'Model: GPT' })).toBeInTheDocument();
    expect(await ask()).toEqual({ id: GPT.id, name: GPT.name });
  });

  it("puts the person's own default above it", async () => {
    mockModels(MODELS);
    window.localStorage.setItem(LAST_MODEL_STORAGE_KEY, GPT.id);
    ownDefault(OPUS.id);
    renderAs();
    expect(screen.getByRole('button', { name: 'Model: Claude Opus' })).toBeInTheDocument();
    expect(await ask()).toBeUndefined();
  });

  it('sends a choice made here, and remembers it', async () => {
    mockModels(MODELS);
    ownDefault(OPUS.id);
    renderAs();
    await userEvent.click(screen.getByTestId('ask-model'));
    await userEvent.click(screen.getByRole('menuitemradio', { name: /^GPT/ }));
    expect(window.localStorage.getItem(LAST_MODEL_STORAGE_KEY)).toBe(GPT.id);
    expect(await ask()).toEqual({ id: GPT.id, name: GPT.name });
  });
});

describe('HomePage, starter questions (HOME.10)', () => {
  it('shows at most four under the status line, with "Verified" on verified ones', async () => {
    vi.mocked(api.getStarterQuestions).mockResolvedValue({ ontologyId: 'ont-sales', questions: STARTERS });
    renderAs();

    const section = await screen.findByRole('region', { name: 'Questions Sales answers well' });
    expect(api.getStarterQuestions).toHaveBeenCalledWith('ont-sales');
    const buttons = within(section).getAllByRole('button');
    expect(buttons).toHaveLength(4);
    expect(within(section).queryByText('A fifth question that is not shown')).not.toBeInTheDocument();
    expect(buttons[0]).toHaveTextContent('Net revenue by region for a quarter');
    expect(buttons[0]).toHaveTextContent('Verified');
    expect(buttons[2]).toHaveTextContent('Total revenue by sales territory');
    expect(buttons[2]).not.toHaveTextContent('Verified');
    // Under the status line of the selected ontology
    const status = screen.getByTestId('home-ontology-status');
    expect(status.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('fills the composer and focuses it when one is chosen, and never sends', async () => {
    vi.mocked(api.getStarterQuestions).mockResolvedValue({ ontologyId: 'ont-sales', questions: STARTERS });
    renderAs();

    await userEvent.click(await screen.findByRole('button', { name: /Total revenue by sales territory/ }));

    const input = screen.getByLabelText('Your question');
    expect(input).toHaveValue('Total revenue by sales territory');
    expect(input).toHaveFocus();
    expect(api.createDataChat).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('asks again for the ontology the user switches to', async () => {
    vi.mocked(api.getStarterQuestions).mockImplementation(async (id: string) => ({
      ontologyId: id,
      questions: id === 'ont-field' ? [{ text: 'Overdue work orders by region', source: 'template' }] : STARTERS,
    }));
    renderAs();
    await screen.findByRole('region', { name: 'Questions Sales answers well' });

    await userEvent.click(screen.getByRole('button', { name: /change the data/i }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Field operations' }));

    const section = await screen.findByRole('region', { name: 'Questions Field operations answers well' });
    expect(within(section).getAllByRole('button')).toHaveLength(1);
  });

  it('is hidden when there are none (suggestions switched off)', async () => {
    vi.mocked(api.getStarterQuestions).mockResolvedValue({ ontologyId: 'ont-sales', questions: [] });
    renderAs();
    await waitFor(() => expect(api.getStarterQuestions).toHaveBeenCalled());
    expect(screen.queryByTestId('home-starter-questions')).not.toBeInTheDocument();
  });

  it('is hidden when the endpoint answers 404 or 409', async () => {
    vi.mocked(api.getStarterQuestions).mockRejectedValue(Object.assign(new Error('Not Found'), { status: 404 }));
    renderAs();
    await waitFor(() => expect(api.getStarterQuestions).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId('home-starter-questions')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your question')).toBeInTheDocument();
  });
});

describe('HomePage and the daily AI budget (#998)', () => {
  it('shows and switches off nothing without a cap', async () => {
    vi.mocked(getMyBudget).mockResolvedValue(aiBudget({ limit: null, source: 'none', state: 'none' }));
    renderAs();
    await waitFor(() => expect(getMyBudget).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Your question')).toBeEnabled();
    expect(screen.queryByText(/AI budget/)).not.toBeInTheDocument();
  });

  const OPEN = [
    ['none', aiBudget({ limit: null, source: 'none', state: 'none' })],
    ['ok', aiBudget({ used: 10, remaining: 1_999_990, state: 'ok' })],
  ] as const;

  it('shows and switches off nothing under a cap that is far off', async () => {
    vi.mocked(getMyBudget).mockResolvedValue(OPEN[1][1]);
    vi.mocked(api.getStarterQuestions).mockResolvedValueOnce({ ontologyId: 'ont-sales', questions: [{ text: 'Revenue by region', source: 'template' }] } as any);
    renderAs();
    expect(await screen.findByRole('button', { name: /Revenue by region/ })).toBeEnabled();
    await act(async () => {});
    expect(screen.getByLabelText('Your question')).toBeEnabled();
    expect(screen.queryByText(/AI budget/)).not.toBeInTheDocument();
  });

  it.each(OPEN)('first run with state %s: no notice, and the box keeps its own reason', async (_state, budget) => {
    vi.mocked(getMyBudget).mockResolvedValue(budget);
    mockSummary(readySummary({ state: 'setup', ontologies: [], setup: { step: 'ontology', connection: null, run: null } }));
    renderAs();
    await waitFor(() => expect(getMyBudget).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.getByTestId('home-first-run')).toBeInTheDocument();
    expect(screen.queryByText(/AI budget/)).not.toBeInTheDocument();
    // Off before the first ontology for any budget; the budget adds nothing to it.
    expect(screen.getByText('Unlocks when your first ontology is ready')).toBeInTheDocument();
    expect(screen.queryByText(/You can ask again/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create the ontology' })).not.toHaveAttribute('aria-disabled');
  });

  it('warning: above the box, which stays open', async () => {
    vi.mocked(getMyBudget).mockResolvedValue(nearBudget());
    renderAs();
    expect(await screen.findByText(/You used 86% of today's AI budget/)).toBeInTheDocument();
    expect(screen.getByLabelText('Your question')).toBeEnabled();
  });

  it('reached: the box and the starter questions are off, with the reason', async () => {
    vi.mocked(getMyBudget).mockResolvedValue(aiBudget());
    vi.mocked(api.getStarterQuestions).mockResolvedValueOnce({ ontologyId: 'ont-sales', questions: [{ text: 'Revenue by region', source: 'template' }] } as any);
    renderAs();
    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    expect(screen.getByLabelText('Your question')).toBeDisabled();
    expect(screen.getByText('You can ask again at 12:00 AM UTC')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Revenue by region/ })).toBeDisabled();
  });

  it('a refused chat shows the notice, not an error, and keeps the question', async () => {
    vi.mocked(getMyBudget).mockResolvedValue(aiBudget({ state: 'ok', used: 10 }));
    vi.mocked(api.createDataChat).mockRejectedValueOnce(Object.assign(new Error('No'), { status: 429, code: 'TOKEN_BUDGET_EXCEEDED', details: {} }));
    renderAs();
    await waitFor(() => expect(getMyBudget).toHaveBeenCalledTimes(1));
    await userEvent.type(screen.getByLabelText('Your question'), 'Top customers');
    vi.mocked(getMyBudget).mockResolvedValue(aiBudget());
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    expect(screen.getByLabelText('Your question')).toHaveValue('Top customers');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('is on the first-run home too', async () => {
    vi.mocked(getMyBudget).mockResolvedValue(aiBudget());
    mockSummary(readySummary({ state: 'setup', ontologies: [] }));
    renderAs();
    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    expect(screen.getByLabelText('Your question')).toBeDisabled();
    expect(screen.getByText('You can ask again at 12:00 AM UTC')).toBeInTheDocument();
  });
});

describe('HomePage, times in the profile zone', () => {
  const at = (now: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    setPreferredTimeZone('Asia/Kolkata');
  };
  afterEach(() => {
    vi.useRealTimers();
    setPreferredTimeZone(null);
  });

  // Kolkata is UTC+5:30: its noon is 06:30 UTC and its 18:00 is 12:30 UTC.
  it.each([
    ['2026-12-26T06:29:59Z', 'Good morning'],
    ['2026-12-26T06:30:00Z', 'Good afternoon'],
    ['2026-12-26T12:29:59Z', 'Good afternoon'],
    ['2026-12-26T12:30:00Z', 'Good evening'],
  ])('greets by the hour of the zone at %s', (now, greeting) => {
    at(now);
    renderAs();
    expect(screen.getByText(`${greeting}, María`)).toBeInTheDocument();
  });

  it('dates the recent chats, the attention list and the status line in the zone', () => {
    at('2026-12-26T06:00:00Z');
    const base = readySummary();
    const lateYesterday = '2026-12-25T18:10:00Z';
    mockSummary(
      readySummary({
        ontologies: [{ ...base.ontologies![0], valuesRefreshedAt: lateYesterday }],
        recentChats: [{ ...base.recentChats![0], updatedAt: lateYesterday }],
        attention: [{ kind: 'semantic_model_run_failed', severity: 'error', entityId: 'sm-9', entityName: 'Inventory', at: lateYesterday, count: null }],
      }),
    );
    renderAs();

    expect(screen.getByTestId('home-ontology-status')).toHaveTextContent('Values refreshed yesterday 23:40');
    expect(screen.getByTestId('home-recent-chats')).toHaveTextContent('Sales · yesterday 23:40');
    expect(screen.getByTestId('home-attention')).toHaveTextContent('Inventory, yesterday 23:40. See the error and retry.');
  });
});
