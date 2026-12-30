/** The chat page tells the thread whether question usage is recorded (#1235). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';

vi.mock('../../hooks/useDataAgent', () => ({ useDataAgent: vi.fn(() => ({ chats: [], total: 0, isLoading: false, error: null, fetchChats: vi.fn(), createChat: vi.fn(), deleteChat: vi.fn(), renameChat: vi.fn() })) }));
vi.mock('../../hooks/useDataChat', () => ({
  useDataChat: vi.fn(() => ({
    chat: { id: 'chat-1', name: 'Contracts ending soon', ontologyId: 'o-1', ontology: { id: 'o-1', name: 'Supplier management', status: 'ready' }, ownerId: 'user-1' },
    messages: [], isLoading: false, isStreaming: false, streamEvents: [], preferenceSuggestions: [], autoSavedPreferences: [], error: null, ontologyUnavailable: false,
    loadChat: vi.fn(), sendMessage: vi.fn(), chosenModel: null, chooseModel: vi.fn(), modelNotice: null, toggleWebSearch: vi.fn(), cancelStream: vi.fn(), clearError: vi.fn(), clearPreferenceSuggestions: vi.fn(), clearAutoSavedPreferences: vi.fn(),
  })),
}));
vi.mock('../../hooks/useAgentPreferences', () => ({ useAgentPreferences: vi.fn(() => ({ preferences: [], isLoading: false, fetchPreferences: vi.fn(), addPreference: vi.fn(), editPreference: vi.fn(), removePreference: vi.fn(), clearAll: vi.fn() })) }));
vi.mock('../../hooks/useLlmModels', () => ({ useLlmModels: vi.fn(() => ({ models: [], isLoading: false, error: null, refresh: vi.fn() })) }));
vi.mock('../../hooks/useUserSettings', () => ({ useUserSettings: vi.fn(() => ({ settings: null })) }));
vi.mock('../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn(() => ({ settings: null })) }));
vi.mock('../../services/api', () => ({ getHomeSummary: vi.fn(() => new Promise(() => {})), getDataChats: vi.fn(() => new Promise(() => {})), getDataAgentFeatures: vi.fn() }));
vi.mock('../../components/data-agent/ChatView', () => ({ ChatView: vi.fn(() => <div data-testid="chat-view" />) }));
vi.mock('../../components/data-agent/AgentInsightsPanel', () => ({ AgentInsightsPanel: () => null }));

import { ChatView } from '../../components/data-agent/ChatView';
import DataAgentPage from '../../pages/DataAgentPage';
import { getDataAgentFeatures } from '../../services/api';
import { render } from '../utils/test-utils';

const lastProps = () => vi.mocked(ChatView).mock.lastCall?.[0];
/** Feedback is off in every answer, so that a passed `false` proves the answer arrived. */
const features = (usage: object) => ({ webSearch: { enabled: false }, suggestions: { enabled: true }, feedback: { enabled: false }, ...usage }) as unknown as Awaited<ReturnType<typeof getDataAgentFeatures>>;

describe('DataAgentPage: question usage', () => {
  beforeEach(() => vi.mocked(ChatView).mockClear());

  it.each([
    ['on', { usage: { enabled: true } }, true],
    ['off', { usage: { enabled: false } }, false],
    ['not told by the API', {}, false],
  ])('recording %s reaches the thread', async (_name, usage, recorded) => {
    vi.mocked(getDataAgentFeatures).mockResolvedValue(features(usage));
    render(<Routes><Route path="/agent/:chatId" element={<DataAgentPage />} /></Routes>, { wrapperOptions: { route: '/agent/chat-1' } });
    expect(await screen.findByTestId('chat-view')).toBeInTheDocument();
    await waitFor(() => expect(lastProps()).toMatchObject({ feedbackEnabled: false, usageRecorded: recorded }));
  });
});
