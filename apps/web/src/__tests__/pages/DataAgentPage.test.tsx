import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, mockUser, type MockUser } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import DataAgentPage from '../../pages/DataAgentPage';
import { CHAT_LIST_COLLAPSED_KEY } from '../../components/data-agent/chatListPreference';
import { useState, type Ref } from 'react';
import type { ChosenModel } from '../../hooks/useDataChat';
import { OPUS } from '../helpers/models';
import type { DataChat, HomeSummary } from '../../types';

vi.mock('../../hooks/useDataAgent');
vi.mock('../../hooks/useDataChat');
vi.mock('../../hooks/useAgentPreferences');
vi.mock('../../hooks/useLlmModels');
vi.mock('../../hooks/useUserSettings');
vi.mock('../../services/api', () => ({
  getHomeSummary: vi.fn(),
  getDataChats: vi.fn(),
  api: { get: vi.fn(() => new Promise(() => {})) },
  getDataAgentFeatures: vi.fn(() =>
    Promise.resolve({ webSearch: { enabled: false }, suggestions: { enabled: true } }),
  ),
}));
// The thread and the panel are tested on their own; the frame is under test here.
// The stand-in keeps the one control the frame owns through it: the real "Show chat list" button.
vi.mock('../../components/data-agent/ChatView', async () => {
  const { ShowChatListButton } = await import('../../components/data-agent/ChatHeader');
  return {
    ChatView: ({ chat, chatListCollapsed, onShowChatList, showChatListButtonRef, onInvestigateFurther }: ChatViewStubProps) => (
      <div data-testid="chat-view">
        {chatListCollapsed && onShowChatList && (
          <ShowChatListButton ref={showChatListButtonRef} onClick={onShowChatList} />
        )}
        {chat?.name}
        {onInvestigateFurther && <button onClick={() => onInvestigateFurther('Why?')}>Investigate further</button>}
      </div>
    ),
  };
});
vi.mock('../../components/data-agent/AgentInsightsPanel', () => ({ AgentInsightsPanel: () => null }));

import { useDataAgent } from '../../hooks/useDataAgent';
import { useDataChat } from '../../hooks/useDataChat';
import { useAgentPreferences } from '../../hooks/useAgentPreferences';
import { useLlmModels } from '../../hooks/useLlmModels';
import { SONNET } from '../helpers/models';
import { useUserSettings } from '../../hooks/useUserSettings';
import { api, getDataAgentFeatures, getDataChats, getHomeSummary } from '../../services/api';

interface ChatViewStubProps {
  chat: DataChat | null;
  chatListCollapsed?: boolean;
  onShowChatList?: () => void;
  showChatListButtonRef?: Ref<HTMLButtonElement>;
  onInvestigateFurther?: (question: string) => void;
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

function renderAt(route: string, width = 1440, user?: MockUser) {
  restore = mockViewportWidth(width);
  return render(
    <Routes>
      <Route path="/" element={<div data-testid="home-page">Home</div>} />
      <Route path="/agent" element={<DataAgentPage />} />
      <Route path="/agent/:chatId" element={<DataAgentPage />} />
    </Routes>,
    { wrapperOptions: { route, user } },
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
    chosenModel: null, chooseModel: vi.fn(), modelNotice: null,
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
  vi.mocked(useLlmModels).mockReturnValue({ models: [SONNET], isLoading: false, error: null, noProvider: false, refresh: vi.fn() });
  vi.mocked(useUserSettings).mockReturnValue({ settings: null } as unknown as ReturnType<typeof useUserSettings>);
  vi.mocked(getHomeSummary).mockResolvedValue(summary('ready'));
  vi.mocked(getDataChats).mockResolvedValue({ items: chats, total: chats.length, page: 1, pageSize: 30, totalPages: 1 });
});

afterEach(() => {
  restore?.();
  restore = null;
});

describe('DataAgentPage with no chat open', () => {
  it('is the Chats history page, without the chat rail', async () => {
    renderAt('/agent');
    expect(screen.getByRole('heading', { level: 1, name: 'Chats' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Top customers by revenue' })).toHaveAttribute('href', '/agent/chat-1');
    expect(screen.queryByRole('navigation', { name: 'Conversations' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-view')).not.toBeInTheDocument();
  });

  it('offers no ontology picker: "New question" goes to home', async () => {
    const user = userEvent.setup();
    renderAt('/agent');
    await screen.findByRole('link', { name: 'Top customers by revenue' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'New question' }));
    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
  });

  it('offers the summary\'s ontologies as filter chips', async () => {
    vi.mocked(getHomeSummary).mockResolvedValue({
      ...summary('ready'),
      ontologies: [
        { id: 'ont-1', name: 'Sales', description: null, conceptCount: null, datasetCount: 3, verifiedAnswerCount: 0, valuesRefreshedAt: null, outOfDate: false },
      ],
    });
    renderAt('/agent');
    const group = await screen.findByRole('group', { name: 'Filter by ontology' });
    expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Sales' })).toHaveAttribute('aria-pressed', 'false');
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
    expect(screen.queryByRole('heading', { level: 1, name: 'Chats' })).not.toBeInTheDocument();
  });

  it('still shows the Chats page when the summary cannot be read', async () => {
    vi.mocked(getHomeSummary).mockRejectedValue(new Error('offline'));
    renderAt('/agent');
    expect(await screen.findByRole('link', { name: 'Top customers by revenue' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Chats' })).toBeInTheDocument();
  });

  it('below md it is the same Chats page, rows as cards', async () => {
    renderAt('/agent', 360);
    expect(screen.getByRole('heading', { level: 1, name: 'Chats' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Top customers by revenue/ })).toHaveAttribute('href', '/agent/chat-1');
    expect(screen.queryByRole('navigation', { name: 'Conversations' })).not.toBeInTheDocument();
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

describe('DataAgentPage without a model in the list (#1394)', () => {
  const noModels = (noProvider: boolean) =>
    vi.mocked(useLlmModels).mockReturnValue({ models: [], isLoading: false, error: null, noProvider, refresh: vi.fn() });

  it('lets the person ask while a provider answers, with nothing to choose', async () => {
    noModels(false);
    renderAt('/agent/chat-1');
    expect(screen.queryByText(/No AI provider is configured/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('ask-model')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Your question'), 'Q{Enter}');
    expect(vi.mocked(useDataChat).mock.results[0].value.sendMessage).toHaveBeenCalledWith('Q', 'standard');
  });

  it('says so, and takes no question, when there is no provider at all', () => {
    noModels(true);
    renderAt('/agent/chat-1');
    expect(screen.getByText(/No AI provider is configured/)).toBeInTheDocument();
    expect(screen.getByLabelText('Your question')).toBeDisabled();
  });

  it('drops a choice from before the list was empty', () => {
    noModels(false);
    const chat = vi.mocked(useDataChat)();
    vi.mocked(useDataChat).mockReturnValue({ ...chat, chosenModel: { id: SONNET.id, name: SONNET.name } });
    renderAt('/agent/chat-1');
    expect(chat.chooseModel).toHaveBeenCalledWith(null);
  });
});

describe('DataAgentPage, the first question from home (HOME.10)', () => {
  /** Opens the chat as home does: `navigate('/agent/:id', { state })`. */
  function renderFromHome(state: { initialQuestion: string; initialMode: 'standard' | 'deep_research' }) {
    restore = mockViewportWidth(1440);
    return render(
      <Routes>
        <Route path="/agent/:chatId" element={<DataAgentPage />} />
      </Routes>,
      // MemoryRouter takes a location object as an entry; the helper's type says string.
      { wrapperOptions: { route: { pathname: '/agent/chat-1', state } as unknown as string } },
    );
  }

  it('sends the question in Deep research when home chose it', async () => {
    renderFromHome({ initialQuestion: 'Why did returns rise?', initialMode: 'deep_research' });
    const { sendMessage } = vi.mocked(useDataChat).mock.results[0].value as { sendMessage: ReturnType<typeof vi.fn> };
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('Why did returns rise?', 'deep_research'));
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('sends it in Standard otherwise', async () => {
    renderFromHome({ initialQuestion: 'Top customers by revenue', initialMode: 'standard' });
    const { sendMessage } = vi.mocked(useDataChat).mock.results[0].value as { sendMessage: ReturnType<typeof vi.fn> };
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('Top customers by revenue', undefined));
  });
});

describe('DataAgentPage, the composer mode control (HOME.10)', () => {
  function expectStandardPreselected() {
    expect(screen.getByRole('button', { name: 'Answer options' })).toBeEnabled();
    expect(screen.queryByTestId('ask-mode-tag')).not.toBeInTheDocument();
  }

  it('is there with Standard preselected when the features response has no research switch', async () => {
    renderAt('/agent/chat-1');
    await act(async () => {
      await vi.mocked(getDataAgentFeatures).mock.results[0].value;
    });
    expectStandardPreselected();
    expect(screen.getByRole('button', { name: 'Investigate further' })).toBeInTheDocument();
  });

  it('is there while the features call is loading', () => {
    vi.mocked(getDataAgentFeatures).mockReturnValueOnce(new Promise(() => {}));
    renderAt('/agent/chat-1');
    expectStandardPreselected();
    expect(screen.getByRole('button', { name: 'Investigate further' })).toBeInTheDocument();
  });

  it('is there when the features call fails', async () => {
    vi.mocked(getDataAgentFeatures).mockRejectedValueOnce(new Error('offline'));
    renderAt('/agent/chat-1');
    await act(async () => {
      await vi.mocked(getDataAgentFeatures).mock.results[0].value.catch(() => undefined);
    });
    expectStandardPreselected();
    expect(screen.getByRole('button', { name: 'Investigate further' })).toBeInTheDocument();
  });

  it('"Investigate further" sends the question in Deep research', async () => {
    const user = userEvent.setup();
    renderAt('/agent/chat-1');
    const { sendMessage } = vi.mocked(useDataChat).mock.results[0].value as { sendMessage: ReturnType<typeof vi.fn> };
    await user.click(screen.getByRole('button', { name: 'Investigate further' }));
    expect(sendMessage).toHaveBeenCalledWith('Why?', 'deep_research');
  });

  it('offers no "Investigate further" when the ontology is not available', () => {
    const state = vi.mocked(useDataChat)('chat-1');
    vi.mocked(useDataChat).mockReturnValue({ ...state, ontologyUnavailable: true });
    renderAt('/agent/chat-1');
    expect(screen.queryByRole('button', { name: 'Investigate further' })).not.toBeInTheDocument();
  });
});

describe('DataAgentPage, the web search switch (#1450)', () => {
  // Neither role has `system_settings:read`: the switch comes from the features response.
  const person = (role: string, permissions: string[]): MockUser => ({ ...mockUser, roles: [{ name: role }], permissions });
  const PEOPLE = [
    ['Contributor', person('contributor', ['data_agent:read', 'data_agent:write', 'data_agent:delete', 'data_agent:share'])],
    ['Viewer', person('viewer', ['data_agent:read', 'data_agent:write', 'data_agent:delete'])],
  ] as const;

  const withFeature = (enabled: boolean) =>
    vi.mocked(getDataAgentFeatures).mockResolvedValue({
      webSearch: { enabled },
      suggestions: { enabled: true },
    } as Awaited<ReturnType<typeof getDataAgentFeatures>>);

  async function openOptions(user: MockUser, webSearchEnabled: boolean | null) {
    const state = vi.mocked(useDataChat)('chat-1');
    vi.mocked(useDataChat).mockReturnValue({ ...state, chat: { ...chats[0], webSearchEnabled } });
    renderAt('/agent/chat-1', 1440, user);
    await act(async () => {
      await vi.mocked(getDataAgentFeatures).mock.results[0].value;
    });
    await userEvent.click(screen.getByRole('button', { name: 'Answer options' }));
  }

  describe.each(PEOPLE)('for a %s', (_role, user) => {
    it.each([
      ['unset', null, 'true'],
      ['on', true, 'true'],
      ['off', false, 'false'],
    ])('shows the switch of a chat with web search %s', async (_name, value, checked) => {
      withFeature(true);
      await openOptions(user, value);
      expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' })).toHaveAttribute('aria-checked', checked);
    });

    it('offers no switch while the feature is off', async () => {
      withFeature(false);
      await openOptions(user, true);
      expect(screen.queryByRole('menuitemcheckbox', { name: 'Web search' })).not.toBeInTheDocument();
    });
  });

  it('reads no system settings', async () => {
    withFeature(true);
    await openOptions(PEOPLE[1][1], null);
    expect(api.get).not.toHaveBeenCalledWith('/system-settings');
  });
});

describe('DataAgentPage, web search and the model of the next question (#1554)', () => {
  const YES = { ...SONNET, webSearch: true };
  const NO = { ...OPUS, webSearch: false };
  const REASON = 'Not available for this model';
  const row = () => screen.getByRole('menuitemcheckbox', { name: 'Web search' });
  const toggleWebSearch = vi.fn();

  function list(over: Partial<ReturnType<typeof useLlmModels>>) {
    vi.mocked(useLlmModels).mockReturnValue({ models: [YES, NO], isLoading: false, error: null, noProvider: false, refresh: vi.fn(), ...over });
  }

  async function open({ modelId = null as string | null, enabled = true } = {}) {
    vi.mocked(getDataAgentFeatures).mockResolvedValue({ webSearch: { enabled }, suggestions: { enabled: true } } as Awaited<
      ReturnType<typeof getDataAgentFeatures>
    >);
    const state = vi.mocked(useDataChat)('chat-1');
    const chat = { ...chats[0], webSearchEnabled: true, model: modelId ? { id: modelId, name: modelId } : null };
    // The choice of a model is state of the hook: kept here so that picking one renders the page again
    vi.mocked(useDataChat).mockImplementation(() => {
      const [chosenModel, chooseModel] = useState<ChosenModel | null>(null);
      return { ...state, chat, chosenModel, chooseModel, toggleWebSearch };
    });
    renderAt('/agent/chat-1');
    await act(async () => {
      await vi.mocked(getDataAgentFeatures).mock.results[0].value;
    });
    await userEvent.click(screen.getByRole('button', { name: 'Answer options' }));
  }

  async function pick(name: RegExp) {
    await userEvent.click(screen.getByRole('menuitem', { name: /^Model/ }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'Model' })).getByRole('menuitemradio', { name }));
    await userEvent.click(screen.getByRole('button', { name: 'Answer options' }));
  }

  function expectUsable() {
    expect(row()).toHaveAttribute('aria-checked', 'true');
    expect(row()).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
  }

  function expectUnavailable() {
    expect(row()).toHaveAttribute('aria-checked', 'false');
    expect(row()).toHaveAttribute('aria-disabled', 'true');
    expect(row()).toHaveAccessibleDescription(REASON);
  }

  it('is as usual for a model that can search', async () => {
    list({});
    await open({ modelId: YES.id });
    expectUsable();
  });

  it('is off and says why for a model that cannot', async () => {
    list({});
    await open({ modelId: NO.id });
    expectUnavailable();
  });

  it('follows the chosen model, and keeps the choice of the chat', async () => {
    list({});
    await open({ modelId: YES.id });
    await pick(/Claude Opus/);
    expectUnavailable();
    await pick(/Claude Sonnet/);
    expectUsable();
    expect(toggleWebSearch).not.toHaveBeenCalled();
  });

  it.each([
    ['still loading', { models: [], isLoading: true }],
    ['unreadable', { models: [], error: 'offline' }],
    ['from a server that does not say', { models: [SONNET] }],
  ])('claims nothing while the list is %s', async (_name, over) => {
    list(over);
    await open({ modelId: NO.id });
    expectUsable();
  });

  it('takes the answer for no model when the list has none for the question', async () => {
    list({ models: [], defaultWebSearch: false });
    await open();
    expectUnavailable();
  });

  it('takes the answer for no model when the list has no default and none was chosen', async () => {
    list({ models: [NO], defaultWebSearch: true });
    await open();
    expectUsable();
  });

  it('shows no row while the feature is off, whatever the model', async () => {
    list({});
    await open({ modelId: NO.id, enabled: false });
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Web search' })).not.toBeInTheDocument();
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
  });
});

describe('DataAgentPage, hiding the chat list', () => {
  const list = () => screen.queryByRole('navigation', { name: 'Conversations' });
  const hideButton = () => screen.queryByRole('button', { name: 'Hide chat list' });
  const showButton = () => screen.queryByRole('button', { name: 'Show chat list' });

  it('shows the list by default and takes no focus on first load', () => {
    renderAt('/agent/chat-1');
    expect(list()).toBeInTheDocument();
    expect(showButton()).not.toBeInTheDocument();
    expect(hideButton()).not.toHaveFocus();
  });

  it('hides the list and moves focus to "Show chat list", then back', async () => {
    const user = userEvent.setup();
    renderAt('/agent/chat-1');

    await user.click(screen.getByRole('button', { name: 'Hide chat list' }));
    expect(list()).not.toBeInTheDocument();
    expect(showButton()).toHaveFocus();
    expect(window.localStorage.getItem(CHAT_LIST_COLLAPSED_KEY)).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Show chat list' }));
    expect(list()).toBeInTheDocument();
    expect(showButton()).not.toBeInTheDocument();
    expect(hideButton()).toHaveFocus();
    expect(window.localStorage.getItem(CHAT_LIST_COLLAPSED_KEY)).toBe('false');
  });

  it('starts hidden when that was stored, without taking focus', () => {
    window.localStorage.setItem(CHAT_LIST_COLLAPSED_KEY, 'true');
    renderAt('/agent/chat-1');
    expect(list()).not.toBeInTheDocument();
    expect(showButton()).toBeInTheDocument();
    expect(showButton()).not.toHaveFocus();
  });

  it('below md is the same with the choice stored: only the chat, neither button', () => {
    window.localStorage.setItem(CHAT_LIST_COLLAPSED_KEY, 'true');
    renderAt('/agent/chat-1', 360);
    expect(screen.getByTestId('chat-view')).toBeInTheDocument();
    expect(list()).not.toBeInTheDocument();
    expect(hideButton()).not.toBeInTheDocument();
    expect(showButton()).not.toBeInTheDocument();
  });

  it('with no chat open keeps the list, with no hide button, whatever was stored', async () => {
    window.localStorage.setItem(CHAT_LIST_COLLAPSED_KEY, 'true');
    vi.mocked(getHomeSummary).mockResolvedValue(summary('setup'));
    renderAt('/agent');
    expect(await screen.findByTestId('home-first-run')).toBeInTheDocument();
    expect(list()).toBeInTheDocument();
    expect(hideButton()).not.toBeInTheDocument();
    expect(showButton()).not.toBeInTheDocument();
  });
});
