// Where the chat page offers the diagnostics downloads (DIAG.6, #520): by
// `features.diagnostics.enabled`, never on a benchmark trial chat. Also the
// feedback switch, and "Share" by `features.publicLinks` (ACC.8, #1382).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import DataAgentPage from '../../pages/DataAgentPage';
import type { Ref } from 'react';
import type { DataChat, HomeSummary } from '../../types';

vi.mock('../../hooks/useDataAgent');
vi.mock('../../hooks/useDataChat');
vi.mock('../../hooks/useAgentPreferences');
vi.mock('../../hooks/useLlmProviders');
vi.mock('../../hooks/useUserSettings');
vi.mock('../../hooks/useSystemSettings');
vi.mock('../../services/api', () => ({
  getHomeSummary: vi.fn(),
  getDataChats: vi.fn(),
  getChatShareStatus: vi.fn(),
  getDataAgentFeatures: vi.fn(() =>
    Promise.resolve({ webSearch: { enabled: false }, suggestions: { enabled: true } }),
  ),
}));
// The thread and the panel are tested on their own; the frame is under test here.
// The stand-in keeps the one control the frame owns through it: the real "Show chat list" button.
vi.mock('../../components/data-agent/ChatView', async () => {
  const { ShowChatListButton } = await import('../../components/data-agent/ChatHeader');
  return {
    ChatView: ({ chat, chatListCollapsed, onShowChatList, showChatListButtonRef, diagnosticsEnabled, feedbackEnabled, onShare, onToggleInsightsPanel }: ChatViewStubProps) => (
      <div data-testid="chat-view" data-diagnostics={String(Boolean(diagnosticsEnabled))} data-feedback={String(feedbackEnabled)}>
        {chatListCollapsed && onShowChatList && (
          <ShowChatListButton ref={showChatListButtonRef} onClick={onShowChatList} />
        )}
        {chat?.name}
        <button onClick={onToggleInsightsPanel}>Toggle insights</button>
        {onShare && <button onClick={onShare}>Share</button>}
      </div>
    ),
  };
});
vi.mock('../../components/data-agent/AgentInsightsPanel', () => ({
  AgentInsightsPanel: ({ diagnosticsEnabled }: { diagnosticsEnabled?: boolean }) => (
    <div data-testid="panel">{String(Boolean(diagnosticsEnabled))}</div>
  ),
}));

import { useDataAgent } from '../../hooks/useDataAgent';
import { useDataChat } from '../../hooks/useDataChat';
import { useAgentPreferences } from '../../hooks/useAgentPreferences';
import { useLlmProviders } from '../../hooks/useLlmProviders';
import { useUserSettings } from '../../hooks/useUserSettings';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import { getChatShareStatus, getDataAgentFeatures, getDataChats, getHomeSummary } from '../../services/api';

interface ChatViewStubProps {
  chat: DataChat | null;
  chatListCollapsed?: boolean;
  onShowChatList?: () => void;
  showChatListButtonRef?: Ref<HTMLButtonElement>;
  diagnosticsEnabled?: boolean;
  feedbackEnabled?: boolean;
  onShare?: () => void;
  onToggleInsightsPanel?: () => void;
}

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
  window.localStorage.clear();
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
  vi.mocked(getDataChats).mockResolvedValue({ items: chats, total: chats.length, page: 1, pageSize: 30, totalPages: 1 });
});

afterEach(() => {
  restore?.();
  restore = null;
});

const features = (diagnostics?: { enabled: boolean }) => ({
  webSearch: { enabled: false },
  suggestions: { enabled: true },
  ...(diagnostics && { diagnostics }),
});

function withChat(over: Record<string, unknown> = {}) {
  const state = vi.mocked(useDataChat)('chat-1');
  vi.mocked(useDataChat).mockReturnValue({ ...state, chat: { ...chats[0], ...over } as DataChat });
}

const chatView = () => screen.getByTestId('chat-view');

describe('DataAgentPage and the diagnostics switch', () => {
  it('passes it on while features.diagnostics is on', async () => {
    vi.mocked(getDataAgentFeatures).mockResolvedValue(features({ enabled: true }));
    renderAt('/agent/chat-1');
    await waitFor(() => expect(chatView()).toHaveAttribute('data-diagnostics', 'true'));
  });

  it.each([
    ['off', features({ enabled: false })],
    ['absent (an older API)', features()],
  ])('offers nothing while it is %s', async (_name, value) => {
    vi.mocked(getDataAgentFeatures).mockResolvedValue(value);
    renderAt('/agent/chat-1');
    await waitFor(() => expect(getDataAgentFeatures).toHaveBeenCalled());
    expect(chatView()).toHaveAttribute('data-diagnostics', 'false');
  });

  it('gives the Insights panel the download on an ordinary chat, not on a benchmark trial chat', async () => {
    const user = userEvent.setup();
    vi.mocked(getDataAgentFeatures).mockResolvedValue(features({ enabled: true }));
    for (const [over, expected] of [[{}, 'true'], [{ benchmarkId: 'bench-1' }, 'false']] as const) {
      withChat(over);
      const view = renderAt('/agent/chat-1');
      await waitFor(() => expect(chatView()).toHaveAttribute('data-diagnostics', 'true'));
      // The panel is closed until asked for; the remembered preference may already open it.
      if (!screen.queryByTestId('panel')) await user.click(screen.getByRole('button', { name: 'Toggle insights' }));
      expect(await screen.findByTestId('panel')).toHaveTextContent(expected);
      view.unmount();
    }
  });
});

describe('DataAgentPage and the feedback switch (#980)', () => {
  it.each([
    ['off', { feedback: { enabled: false } }, 'false'],
    ['on', { feedback: { enabled: true } }, 'true'],
    ['absent (an older API)', {}, 'true'],
  ])('passes on that it is %s', async (_name, feedback, expected) => {
    // Diagnostics on tells that the features have loaded.
    vi.mocked(getDataAgentFeatures).mockResolvedValue({ ...features({ enabled: true }), ...feedback });
    renderAt('/agent/chat-1');
    await waitFor(() => expect(chatView()).toHaveAttribute('data-diagnostics', 'true'));
    expect(chatView()).toHaveAttribute('data-feedback', expected);
  });
});

describe('DataAgentPage and public links (ACC.8, #1382)', () => {
  const share = () => screen.queryByRole('button', { name: 'Share' });
  const open = async (publicLinks: object) => {
    vi.mocked(getDataAgentFeatures).mockResolvedValue({ ...features({ enabled: true }), ...publicLinks });
    renderAt('/agent/chat-1');
    await waitFor(() => expect(chatView()).toHaveAttribute('data-diagnostics', 'true'));
  };

  it('offers Share to a person who can make a link, without asking for one', async () => {
    await open({ publicLinks: { enabled: true } });
    expect(share()).toBeInTheDocument();
    expect(getChatShareStatus).not.toHaveBeenCalled();
  });

  it('hides it when they cannot and the chat has no link', async () => {
    vi.mocked(getChatShareStatus).mockRejectedValue(new Error('No active share found for this chat'));
    await open({ publicLinks: { enabled: false } });
    await waitFor(() => expect(getChatShareStatus).toHaveBeenCalledWith('chat-1'));
    expect(share()).not.toBeInTheDocument();
  });

  it('keeps it for a link made before, to revoke it', async () => {
    vi.mocked(getChatShareStatus).mockResolvedValue({ id: 's' } as Awaited<ReturnType<typeof getChatShareStatus>>);
    await open({ publicLinks: { enabled: false } });
    expect(await screen.findByRole('button', { name: 'Share' })).toBeInTheDocument();
  });

  it('hides it on a chat whose ontology the person no longer has', async () => {
    withChat({ ontologyAccess: 'none' });
    vi.mocked(getChatShareStatus).mockRejectedValue(new Error('No active share found for this chat'));
    await open({ publicLinks: { enabled: true } });
    await waitFor(() => expect(getChatShareStatus).toHaveBeenCalled());
    expect(share()).not.toBeInTheDocument();
  });

  it('hides it while an older API does not say', async () => {
    await open({});
    expect(share()).not.toBeInTheDocument();
    expect(getChatShareStatus).not.toHaveBeenCalled();
  });
});
