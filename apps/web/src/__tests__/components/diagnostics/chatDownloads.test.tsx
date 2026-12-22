// "Download diagnostics" of an answer (Insights panel) and "Download chat
// diagnostics" (More menu), and where each is offered (DIAG.6, #520).
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { render } from '../../utils/test-utils';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import { ChatHeader } from '../../../components/data-agent/ChatHeader';
import { ChatView } from '../../../components/data-agent/ChatView';
import { mockViewportWidth } from '../../utils/viewport';
import type { DataChat, DataChatMessage } from '../../../types';

vi.mock('../../../services/diagnostics', () => ({
  downloadMessageDiagnostics: vi.fn(),
  downloadChatDiagnostics: vi.fn(),
}));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));
vi.mock('../../../services/api', async (original) => ({
  ...(await original<typeof import('../../../services/api')>()),
  getMessageTraces: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../../components/data-agent/ChatMessage', () => ({ ChatMessage: () => <div /> }));

import { downloadChatDiagnostics, downloadMessageDiagnostics } from '../../../services/diagnostics';
import { saveBlob } from '../../../utils/saveBlob';

const chat: DataChat = {
  id: 'chat-1',
  name: 'Ventas de María López',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const answer = (over: Partial<DataChatMessage> = {}): DataChatMessage => ({
  id: 'msg-1',
  chatId: 'chat-1',
  role: 'assistant',
  content: 'Respuesta',
  status: 'complete',
  createdAt: '2026-12-01T00:00:00Z',
  ...over,
});

const downloaded = { blob: new Blob(['x']), filename: 'd.json', truncated: false, count: null, total: null };

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(downloadMessageDiagnostics).mockResolvedValue(downloaded);
  vi.mocked(downloadChatDiagnostics).mockResolvedValue(downloaded);
});

const button = () => screen.queryByTestId('download-diagnostics');

describe('the Insights panel', () => {
  const panel = (props: Partial<ComponentProps<typeof AgentInsightsPanel>> = {}) =>
    render(
      <AgentInsightsPanel
        messages={[answer()]}
        streamEvents={[]}
        isStreaming={false}
        onClose={vi.fn()}
        chatId="chat-1"
        diagnosticsEnabled
        {...props}
      />,
    );

  it('offers the download for a finished answer, failed ones included', () => {
    const { unmount } = panel();
    expect(button()).toHaveTextContent('Download diagnostics');
    expect(button()).toHaveAttribute('aria-haspopup', 'menu');
    unmount();
    panel({ messages: [answer({ status: 'failed' })] });
    expect(button()).toBeInTheDocument();
  });

  it('does not offer it when the switch is off (the default)', () => {
    panel({ diagnosticsEnabled: undefined });
    expect(button()).not.toBeInTheDocument();
  });

  it('does not offer it while the answer streams, or while it is still generating', () => {
    const { unmount } = panel({ messages: [answer({ status: 'generating' })], isStreaming: true });
    expect(button()).not.toBeInTheDocument();
    unmount();
    panel({ messages: [answer({ status: 'generating' })] });
    expect(button()).not.toBeInTheDocument();
  });

  it('downloads the selected answer with the chosen format and level, and says so', async () => {
    const user = userEvent.setup();
    panel({ messages: [answer(), answer({ id: 'msg-2' })], selectedMessageId: 'msg-1' });
    await user.click(button()!);
    await user.click(screen.getByRole('menuitemradio', { name: /Full/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Markdown' }));
    expect(downloadMessageDiagnostics).toHaveBeenCalledWith('chat-1', 'msg-1', 'md', 'full');
    expect(await screen.findByText('Diagnostics downloaded')).toBeInTheDocument();
    expect(saveBlob).toHaveBeenCalledWith(downloaded.blob, 'd.json');
  });

  it('shows why a download failed', async () => {
    const user = userEvent.setup();
    vi.mocked(downloadMessageDiagnostics).mockRejectedValue(new Error('Too many downloads. Try again in 30 seconds.'));
    panel();
    await user.click(button()!);
    await user.click(screen.getByRole('menuitem', { name: 'JSON' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 30 seconds.');
    expect(saveBlob).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
  });
});

describe.each([
  ['desktop', 1440],
  ['phone', 390],
])('the chat More menu on a %s', (_name, width) => {
  const header = (diagnosticsEnabled?: boolean) => {
    const restore = mockViewportWidth(width);
    const view = render(
      <ChatHeader
        chat={chat}
        insightsOpen={false}
        onToggleInsights={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        diagnosticsEnabled={diagnosticsEnabled}
      />,
    );
    return () => {
      view.unmount();
      restore();
    };
  };
  const item = () => screen.queryByRole('menuitem', { name: 'Download chat diagnostics' });

  it('has no chat download while the switch is off', async () => {
    const user = userEvent.setup();
    const done = header();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    expect(item()).not.toBeInTheDocument();
    done();
  });

  it('downloads the chat as JSON Lines or Markdown', async () => {
    const user = userEvent.setup();
    const done = header(true);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(item()!);
    expect(await screen.findByRole('menuitem', { name: 'Markdown' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'JSON' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'JSON Lines' }));
    expect(downloadChatDiagnostics).toHaveBeenCalledWith('chat-1', 'jsonl', 'shareable');
    expect(await screen.findByText('Diagnostics downloaded')).toBeInTheDocument();
    done();
  });

  it('shows why the chat download failed', async () => {
    const user = userEvent.setup();
    vi.mocked(downloadChatDiagnostics).mockRejectedValue(new Error('Diagnostics are not available here.'));
    const done = header(true);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(item()!);
    await user.click(await screen.findByRole('menuitem', { name: 'Markdown' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Diagnostics are not available here.'));
    done();
  });
});

describe('ChatView passes the switch to its header', () => {
  const view = (diagnosticsEnabled: boolean, over: Record<string, unknown> = {}) =>
    render(
      <ChatView
        chat={{ ...chat, ...over }}
        messages={[]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        sidebarOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
        onToggleSidebar={vi.fn()}
        diagnosticsEnabled={diagnosticsEnabled}
      />,
    );

  it.each([
    ['on, an ordinary chat', true, {}, 1],
    ['off', false, {}, 0],
    ['on, a benchmark trial chat', true, { benchmarkId: 'bench-1' }, 0],
  ])('%s', async (_name, enabled, over, count) => {
    const user = userEvent.setup();
    view(enabled, over);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await screen.findByRole('menuitem', { name: 'Delete' });
    expect(screen.queryAllByRole('menuitem', { name: 'Download chat diagnostics' })).toHaveLength(count);
  });
});
