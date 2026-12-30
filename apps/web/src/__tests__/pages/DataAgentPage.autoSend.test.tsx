/**
 * #817: state is kept per chat, so the page holds a chat while the next one
 * loads. The question asked on home must reach the new chat only. The page runs
 * on the real `useDataChat`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { render } from '../utils/test-utils';
import DataAgentPage from '../../pages/DataAgentPage';
import { MODELS, OPUS } from '../helpers/models';
import { getDataChat, sendDataAgentMessage } from '../../services/api';
import type { DataChat } from '../../types';

vi.mock('../../hooks/useDataAgent', () => ({
  useDataAgent: () => ({ chats: [], isLoading: false, error: null, fetchChats: vi.fn(), deleteChat: vi.fn(), renameChat: vi.fn() }),
}));
vi.mock('../../hooks/useAgentPreferences', () => ({ useAgentPreferences: () => ({ preferences: [], fetchPreferences: vi.fn() }) }));
const available = vi.hoisted(() => ({ models: [] as unknown[] }));
vi.mock('../../hooks/useLlmModels', () => ({
  useLlmModels: () => ({ models: available.models, isLoading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useUserSettings', () => ({ useUserSettings: () => ({ settings: null }) }));
vi.mock('../../hooks/useSystemSettings', () => ({ useSystemSettings: () => ({ settings: null }) }));
vi.mock('../../services/api', () => ({
  getDataChat: vi.fn(),
  sendDataAgentMessage: vi.fn(),
  getDataAgentFeatures: vi.fn(() => new Promise(() => {})),
  getHomeSummary: vi.fn(),
  api: { getAccessToken: vi.fn(() => 't') },
}));
vi.mock('../../components/data-agent/ChatView', () => ({ ChatView: ({ chat }: { chat: DataChat | null }) => <div>{chat?.name}</div> }));
vi.mock('../../components/data-agent/ChatInput', () => ({ ChatInput: () => null }));
vi.mock('../../components/data-agent/AgentInsightsPanel', () => ({ AgentInsightsPanel: () => null }));

const chat = (id: string, name: string) =>
  ({ id, name, ontologyId: 'o', ownerId: 'u', createdAt: '', updatedAt: '', messages: [] }) as unknown as DataChat;

let go: ReturnType<typeof useNavigate>;
function Navigator() {
  go = useNavigate();
  return null;
}

describe('DataAgentPage: the question from home and the chat that was open', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sendDataAgentMessage).mockReturnValue(new Promise(() => {}));
  });

  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

  it('is sent to the new chat only, after it has loaded', async () => {
    let loadNew!: (c: DataChat) => void;
    vi.mocked(getDataChat).mockImplementation((id) =>
      id === 'old' ? Promise.resolve(chat('old', 'Earlier chat')) : new Promise<DataChat>((r) => (loadNew = r)),
    );
    render(
      <>
        <Navigator />
        <Routes>
          <Route path="/agent/:chatId" element={<DataAgentPage />} />
        </Routes>
      </>,
      { wrapperOptions: { route: '/agent/old' } },
    );
    await screen.findByText('Earlier chat');

    act(() => go('/agent/new', { state: { initialQuestion: 'Top customers by revenue' } }));
    await wait(200); // past the send delay, with the new chat still loading
    expect(sendDataAgentMessage).not.toHaveBeenCalled();

    await act(async () => loadNew(chat('new', 'New chat')));
    await wait(200);
    expect(sendDataAgentMessage).toHaveBeenCalledTimes(1);
    expect(sendDataAgentMessage).toHaveBeenCalledWith('new', 'Top customers by revenue', 'standard', undefined);
  });

  it('is sent with the model chosen on home', async () => {
    available.models = MODELS;
    vi.mocked(getDataChat).mockImplementation((id) => Promise.resolve(chat(id, `Chat ${id}`)));
    render(
      <>
        <Navigator />
        <Routes>
          <Route path="/agent/:chatId" element={<DataAgentPage />} />
          <Route path="/" element={null} />
        </Routes>
      </>,
      { wrapperOptions: { route: '/' } },
    );
    act(() => go('/agent/new', { state: { initialQuestion: 'Q', initialModel: { id: OPUS.id, name: OPUS.name } } }));
    await waitFor(() => expect(sendDataAgentMessage).toHaveBeenCalledWith('new', 'Q', 'standard', OPUS.id));
  });
});
