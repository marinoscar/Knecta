/** Shared chats over several connections (#649): no sign-in, no link to the model, rows of parts left out. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type React from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { render } from '../utils/test-utils';
import SharedChatPage from '../../pages/SharedChatPage';
import * as api from '../../services/api';
import type { SharedChatData } from '../../types';
import { crossSourceMessage, refusalMessage } from '../fixtures/crossSourceMessage';

vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));
vi.mock('react-syntax-highlighter', () => ({ Prism: ({ children }: { children?: React.ReactNode }) => <pre>{children}</pre> }));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));
vi.mock('../../services/api', () => ({ getSharedChat: vi.fn(), getSemanticModel: vi.fn() }));
vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual<typeof import('react-router-dom')>('react-router-dom')),
  useParams: vi.fn().mockReturnValue({ shareToken: 'abc123def456' }),
}));

const shared = (message: typeof crossSourceMessage, metadata: object) =>
  ({
    chatName: 'Overdue balance', ontologyName: 'Sales', sharedAt: '2026-12-24T12:00:00Z',
    messages: [
      { role: 'user', content: 'Who owes the most?', status: 'complete', createdAt: '2026-12-24T12:00:00Z' },
      { role: 'assistant', content: message.content, status: 'complete', createdAt: '2026-12-24T12:01:00Z', metadata },
    ],
  }) as unknown as SharedChatData;

const { sourcesUsed: _s, crossSource: _c, executedQueries: _q, ...publicMetadata } = crossSourceMessage.metadata!;

describe('SharedChatPage: several connections', () => {
  beforeEach(() => vi.clearAllMocks());

  it('names the connections and shows no part as a step', async () => {
    vi.mocked(api.getSharedChat).mockResolvedValue(
      shared(crossSourceMessage, { ...publicMetadata, stepResults: publicMetadata.stepResults!.filter((s) => s.partOf === undefined) }),
    );
    render(<SharedChatPage />);
    expect(await screen.findByTestId('connections-read')).toHaveTextContent('2 connections: finanzas, ventas');
    fireEvent.click(screen.getByRole('button', { name: /^details/i, hidden: true }));
    expect(screen.getByText(/Joined in Knecta: 405 of 412 keys/)).toBeInTheDocument();
    expect(screen.getAllByText('Customers by overdue balance').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Read from connection/)).not.toBeInTheDocument();
    expect(api.getSemanticModel).not.toHaveBeenCalled();
  });

  it('words a refusal, with no way into the model', async () => {
    vi.mocked(api.getSharedChat).mockResolvedValue(shared(refusalMessage, refusalMessage.metadata!));
    render(<SharedChatPage />);
    expect(await screen.findByTestId('source-refusal')).toHaveTextContent('finanzas, ventas');
    expect(screen.queryByRole('link', { name: 'Check the relationship', hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByText('connection_link_not_checked')).not.toBeInTheDocument();
  });
});
