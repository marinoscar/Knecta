import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import DataAgentPage from '../../pages/DataAgentPage';
import type { DataChat, HomeSummary } from '../../types';

vi.mock('../../hooks/useDataAgent');
vi.mock('../../hooks/useDataChat');
vi.mock('../../hooks/useAgentPreferences');
vi.mock('../../hooks/useLlmProviders');
vi.mock('../../hooks/useUserSettings');
vi.mock('../../hooks/useSystemSettings');
vi.mock('../../services/api', () => ({ getHomeSummary: vi.fn() }));
// The thread and the panel are tested on their own; the frame is under test here.
vi.mock('../../components/data-agent/ChatView', () => ({
  ChatView: ({ chat }: { chat: DataChat | null }) => <div data-testid="chat-view">{chat?.name}</div>,
}));
vi.mock('../../components/data-agent/AgentInsightsPanel', () => ({ AgentInsightsPanel: () => null }));

import { useDataAgent } from '../../hooks/useDataAgent';
import { useDataChat } from '../../hooks/useDataChat';
import { useAgentPreferences } from '../../hooks/useAgentPreferences';
import { useLlmProviders } from '../../hooks/useLlmProviders';
import { useUserSettings } from '../../hooks/useUserSettings';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import { getHomeSummary } from '../../services/api';

const chats: DataChat[] = [
  {
    id: 'chat-1',
    name: 'Top customers by revenue',
    ontologyId: 'ont-1',
    ontology: { id: 'ont-1', name: 'Sales', status: 'ready', datasetCount: 3, semanticModelId: 'sm-1' },
    ownerId: 'user-1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

function summary(state: HomeSummary['state']): HomeSummary {
  return {
    state,
    defaultOntologyId: null,
    ontologies: [],
    recentChats: [],
    attention: [],
    counts: null,
    setup: null,
    sectionErrors: [],
  };
}

let restore: (() => void) | null = null;

function renderAt(route: string, width = 1440) {
  restore = mockViewportWidth(width);
  return render(
    <Routes>
      <Route path="/" element={<div data-testid="home-page">Home</div>} />
      <Route path="/agent" element={<DataAgentPage />} />
      <Route path="/agent/:chatId" element={<DataAgentPage />} />
    </Routes>,
    { wrapperOptions: { route } },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useDataAgent).mockReturnValue({
    chats,
    total: chats.length,
    isLoading: false,
    error: null,
    fetchChats: vi.fn(),
    createChat: vi.fn(),
    deleteChat: vi.fn(),
    renameChat: vi.fn(),
  } as unknown as ReturnType<typeof useDataAgent>);
  vi.mocked(useDataChat).mockReturnValue({
    chat: chats[0],
    messages: [],
    isLoading: false,
    isStreaming: false,
    streamEvents: [],
    preferenceSuggestions: [],
    autoSavedPreferences: [],
    error: null,
    ontologyUnavailable: false,
    loadChat: vi.fn(),
    sendMessage: vi.fn(),
    changeProvider: vi.fn(),
    toggleWebSearch: vi.fn(),
    cancelStream: vi.fn(),
    clearError: vi.fn(),
    clearPreferenceSuggestions: vi.fn(),
    clearAutoSavedPreferences: vi.fn(),
  } as unknown as ReturnType<typeof useDataChat>);
  vi.mocked(useAgentPreferences).mockReturnValue({
    preferences: [],
    isLoading: false,
    fetchPreferences: vi.fn(),
    addPreference: vi.fn(),
    editPreference: vi.fn(),
    removePreference: vi.fn(),
    clearAll: vi.fn(),
  } as unknown as ReturnType<typeof useAgentPreferences>);
  vi.mocked(useLlmProviders).mockReturnValue({
    providers: [{ type: 'openai', name: 'OpenAI', model: 'gpt', isDefault: true }],
    defaultProvider: 'openai',
    isLoading: false,
    error: null,
  } as unknown as ReturnType<typeof useLlmProviders>);
  vi.mocked(useUserSettings).mockReturnValue({ settings: null } as unknown as ReturnType<typeof useUserSettings>);
  vi.mocked(useSystemSettings).mockReturnValue({ settings: null } as unknown as ReturnType<typeof useSystemSettings>);
  vi.mocked(getHomeSummary).mockResolvedValue(summary('ready'));
});

afterEach(() => {
  restore?.();
  restore = null;
});

describe('DataAgentPage with no chat open', () => {
  it('shows the chat list and "Pick a chat, or ask a new question"', async () => {
    renderAt('/agent');
    expect(await screen.findByText('Pick a chat, or ask a new question')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Conversations' })).toHaveTextContent('Top customers by revenue');
    expect(screen.queryByTestId('chat-view')).not.toBeInTheDocument();
  });

  it('offers no ontology picker: "New question" goes to home', async () => {
    const user = userEvent.setup();
    renderAt('/agent');
    const empty = (await screen.findByText('Pick a chat, or ask a new question')).closest('[role="status"]') as HTMLElement;
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(within(empty).getByRole('link', { name: 'New question' }));
    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
  });

  it('the list button "New question" also goes to home', async () => {
    const user = userEvent.setup();
    renderAt('/agent');
    const list = await screen.findByRole('navigation', { name: 'Conversations' });
    await user.click(within(list).getByRole('link', { name: 'New question' }));
    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
  });

  it('shows home\'s first-run guidance when no ontology is ready', async () => {
    vi.mocked(getHomeSummary).mockResolvedValue(summary('setup'));
    renderAt('/agent');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Three steps before you can ask' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('home-first-run')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Setup steps' })).toBeInTheDocument();
    // The chat rail stays beside the guidance on desktop.
    expect(screen.getByRole('navigation', { name: 'Conversations' })).toBeInTheDocument();
    expect(screen.queryByText('Pick a chat, or ask a new question')).not.toBeInTheDocument();
  });

  it('falls back to the plain state when the summary cannot be read', async () => {
    vi.mocked(getHomeSummary).mockRejectedValue(new Error('offline'));
    renderAt('/agent');
    expect(await screen.findByText('Pick a chat, or ask a new question')).toBeInTheDocument();
  });

  it('below md the list is the screen itself', async () => {
    renderAt('/agent', 360);
    const list = await screen.findByRole('navigation', { name: 'Conversations' });
    expect(within(list).getByText('Top customers by revenue')).toBeInTheDocument();
    expect(screen.queryByText('Pick a chat, or ask a new question')).not.toBeInTheDocument();
  });
});

describe('DataAgentPage with a chat open', () => {
  it('shows the chat beside the list and does not read the home summary', () => {
    renderAt('/agent/chat-1');
    expect(screen.getByTestId('chat-view')).toHaveTextContent('Top customers by revenue');
    expect(screen.getByRole('navigation', { name: 'Conversations' })).toBeInTheDocument();
    expect(getHomeSummary).not.toHaveBeenCalled();
  });

  it('below md shows only the chat', () => {
    renderAt('/agent/chat-1', 360);
    expect(screen.getByTestId('chat-view')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Conversations' })).not.toBeInTheDocument();
  });
});
