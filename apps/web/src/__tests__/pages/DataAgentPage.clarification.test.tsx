// What the chat page sends when a clarification card is answered (#850): the
// original question and exactly one marker, however many rounds came before.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render } from '../utils/test-utils';
import DataAgentPage from '../../pages/DataAgentPage';
import type { DataChat, DataChatMessage } from '../../types';

vi.mock('../../hooks/useDataAgent');
vi.mock('../../hooks/useDataChat');
vi.mock('../../hooks/useAgentPreferences');
vi.mock('../../hooks/useLlmProviders');
vi.mock('../../hooks/useUserSettings');
vi.mock('../../hooks/useSystemSettings');
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  getDataAgentFeatures: vi.fn(() =>
    Promise.resolve({ webSearch: { enabled: false }, suggestions: { enabled: true } }),
  ),
}));
// The chart library does not load in vitest; no message here has a chart.
vi.mock('../../components/data-agent/ChartRenderer', () => ({ ChartRenderer: () => null }));
vi.mock('../../components/data-agent/AgentInsightsPanel', () => ({ AgentInsightsPanel: () => null }));

import { useDataAgent } from '../../hooks/useDataAgent';
import { useDataChat } from '../../hooks/useDataChat';
import { useAgentPreferences } from '../../hooks/useAgentPreferences';
import { useLlmProviders } from '../../hooks/useLlmProviders';
import { useUserSettings } from '../../hooks/useUserSettings';
import { useSystemSettings } from '../../hooks/useSystemSettings';

const QUESTION = 'Sales by month';

const chat: DataChat = {
  id: 'chat-1',
  name: 'Sales',
  ontologyId: 'ont-1',
  ontology: { id: 'ont-1', name: 'Sales', status: 'ready', datasetCount: 3, semanticModelId: 'sm-1' },
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

let nextId = 0;
const base = () => ({ id: `m-${nextId++}`, chatId: 'chat-1', createdAt: '2026-01-01T00:00:00Z' });

const asked = (content: string): DataChatMessage => ({ ...base(), role: 'user', content, status: 'complete' });
const clarification = (question: string, assumption: string, mode?: 'deep_research'): DataChatMessage => ({
  ...base(),
  role: 'assistant',
  content: '',
  status: 'clarification_needed',
  metadata: { clarificationQuestions: [{ question, assumption }], ...(mode ? { mode } : {}) },
});

const sendMessage = vi.fn();

function renderChat(messages: DataChatMessage[]) {
  vi.mocked(useDataChat).mockReturnValue({
    chat,
    messages,
    isLoading: false,
    isStreaming: false,
    streamEvents: [],
    preferenceSuggestions: [],
    autoSavedPreferences: [],
    error: null,
    ontologyUnavailable: false,
    loadChat: vi.fn(),
    sendMessage,
    changeProvider: vi.fn(),
    toggleWebSearch: vi.fn(),
    cancelStream: vi.fn(),
    clearError: vi.fn(),
    clearPreferenceSuggestions: vi.fn(),
    clearAutoSavedPreferences: vi.fn(),
  } as unknown as ReturnType<typeof useDataChat>);
  return render(
    <Routes>
      <Route path="/agent/:chatId" element={<DataAgentPage />} />
    </Routes>,
    { wrapperOptions: { route: '/agent/chat-1' } },
  );
}

/** Answers the last clarification card with typed text. */
async function answerLast(text: string) {
  const user = userEvent.setup();
  const inputs = screen.getAllByPlaceholderText('Type your clarification...');
  await user.type(inputs[inputs.length - 1], `${text}{Enter}`);
}

async function proceedLast() {
  const user = userEvent.setup();
  const buttons = screen.getAllByRole('button', { name: /proceed with assumptions/i });
  await user.click(buttons[buttons.length - 1]);
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useDataAgent).mockReturnValue({
    chats: [chat],
    total: 1,
    isLoading: false,
    error: null,
    fetchChats: vi.fn(),
    createChat: vi.fn(),
    deleteChat: vi.fn(),
    renameChat: vi.fn(),
  } as unknown as ReturnType<typeof useDataAgent>);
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
});

describe('DataAgentPage: the reply to a clarification (#850)', () => {
  it('sends the question and the answer after one round', async () => {
    renderChat([asked(QUESTION), clarification('Which date?', 'order date')]);
    await answerLast('ship date');
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(`${QUESTION}\n\nClarification: ship date`, undefined);
  });

  it('has one marker after two rounds, whichever way the rounds were answered', async () => {
    const rounds = [
      asked(QUESTION),
      clarification('Which date?', 'order date'),
      asked(`${QUESTION}\n\nClarification: ship date`),
      clarification('Which currency?', 'USD', 'deep_research'),
    ];
    renderChat(rounds);
    await answerLast('EUR');
    expect(sendMessage).toHaveBeenLastCalledWith(`${QUESTION}\n\nClarification: EUR`, 'deep_research');
    await proceedLast();
    expect(sendMessage).toHaveBeenLastCalledWith(`${QUESTION}\n\nProceed with these assumptions: USD`, 'deep_research');
  });

  it('finds the question behind a reply typed in the question box', async () => {
    renderChat([
      asked(QUESTION),
      clarification('Which date?', 'order date'),
      asked('Use your assumptions.'),
      clarification('Which currency?', 'USD'),
    ]);
    await answerLast('EUR');
    expect(sendMessage).toHaveBeenLastCalledWith(`${QUESTION}\n\nClarification: EUR`, undefined);
  });

  it('strips the nested markers of an old chat', async () => {
    renderChat([
      asked(`${QUESTION}\n\nProceed with these assumptions: order date\n\nClarification: EUR`),
      clarification('Which region?', 'all'),
    ]);
    await answerLast('west');
    expect(sendMessage).toHaveBeenLastCalledWith(`${QUESTION}\n\nClarification: west`, undefined);
  });

  it('starts from the new question when an earlier clarification was already settled', async () => {
    renderChat([
      asked('An earlier question'),
      clarification('Which date?', 'order date'),
      asked('An earlier question\n\nClarification: ship date'),
      { ...base(), role: 'assistant', content: 'Done.', status: 'complete' },
      asked(QUESTION),
      clarification('Which currency?', 'USD'),
    ]);
    await answerLast('EUR');
    expect(sendMessage).toHaveBeenLastCalledWith(`${QUESTION}\n\nClarification: EUR`, undefined);
  });
});
