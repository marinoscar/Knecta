import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { render } from '../utils/test-utils';
import SharedChatPage from '../../pages/SharedChatPage';
import * as api from '../../services/api';
import type { SharedChatData, SharedLlmTrace } from '../../types';

// Mock MUI X Charts (canvas-based, cannot render in jsdom)
vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div data-testid="bar-chart" />,
  LineChart: () => <div data-testid="line-chart" />,
  PieChart: () => <div data-testid="pie-chart" />,
  ScatterChart: () => <div data-testid="scatter-chart" />,
}));

vi.mock('../../services/api', () => ({
  getSharedChat: vi.fn(),
  getChatShareStatus: vi.fn(),
  createChatShare: vi.fn(),
  revokeChatShare: vi.fn(),
}));

// Mock useParams to provide the shareToken without needing a matching route pattern
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useParams: vi.fn().mockReturnValue({ shareToken: 'abc123def456' }),
  };
});

const mockSharedChat: SharedChatData = {
  chatName: 'Test Chat',
  ontologyName: 'Test Ontology',
  sharedAt: '2026-02-22T12:00:00Z',
  messages: [
    {
      role: 'user',
      content: 'What is the total revenue?',
      status: 'complete',
      createdAt: '2026-02-22T12:01:00Z',
    },
    {
      role: 'assistant',
      content: 'The total revenue is $1,234,567.',
      status: 'complete',
      createdAt: '2026-02-22T12:02:00Z',
      metadata: {
        plan: { complexity: 'simple', intent: 'revenue query', steps: [] },
        dataLineage: {
          datasets: ['orders'],
          joins: [],
          grain: 'aggregate',
          rowCount: 1,
        },
      },
    },
  ],
};

describe('SharedChatPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Loading state', () => {
    it('should show loading spinner initially', () => {
      // Keep the promise pending so loading state persists
      vi.mocked(api.getSharedChat).mockReturnValue(new Promise(() => {}));

      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      expect(screen.getByRole('progressbar')).toBeInTheDocument();
    });
  });

  describe('Successful load', () => {
    beforeEach(() => {
      vi.mocked(api.getSharedChat).mockResolvedValue(mockSharedChat);
    });

    it('should render chat name after loading', async () => {
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('Test Chat')).toBeInTheDocument();
      });
    });

    it('should render ontology chip after loading', async () => {
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });
    });

    it('should render user message', async () => {
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('What is the total revenue?')).toBeInTheDocument();
      });
    });

    it('should render assistant message', async () => {
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('The total revenue is $1,234,567.')).toBeInTheDocument();
      });
    });

    it('should show "Shared from Knecta Data Agent" footer', async () => {
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText(/shared from knecta data agent/i)).toBeInTheDocument();
      });
    });

    it('should NOT render any input field or send button', async () => {
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('Test Chat')).toBeInTheDocument();
      });

      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /send/i })).not.toBeInTheDocument();
    });

    it('should NOT render sidebar or navigation', async () => {
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('Test Chat')).toBeInTheDocument();
      });

      expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    });
  });

  describe('Limitations and evidence receipt (DA4.5)', () => {
    it('shows the caveats and the receipt of a shared answer', async () => {
      vi.mocked(api.getSharedChat).mockResolvedValue({
        ...mockSharedChat,
        messages: [
          mockSharedChat.messages[0],
          {
            ...mockSharedChat.messages[1],
            metadata: {
              ...mockSharedChat.messages[1].metadata,
              caveats: ['December is not complete.'],
              evidence: {
                concepts: [], path: [], mappings: [], metrics: [],
                datasets: ['orders'], columns: ['orders.amount'], joins: [], filters: [],
                timeWindow: null, grain: 'total',
                queries: [{ sql: 'SELECT SUM(amount) FROM orders', engine: 'warehouse', rowCount: 1, truncated: false }],
                verifiedQuery: { question: 'Total revenue', verifiedAt: '2026-11-01T00:00:00Z' },
                checks: [], caveats: ['December is not complete.'], source: 'parsed_sql',
              },
            },
          },
        ],
      });
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByTestId('answer-limitations')).toHaveTextContent('December is not complete.');
      });
      expect(screen.getByTestId('evidence-receipt')).toBeInTheDocument();
      // The insights drawer is open on a narrow screen, so the chat behind it is aria-hidden.
      fireEvent.click(within(screen.getByTestId('evidence-receipt')).getByRole('button', { name: /how this was answered/i, hidden: true }));
      const receipt = screen.getByTestId('evidence-receipt');
      expect(receipt).toHaveTextContent('SELECT SUM(amount) FROM orders');
      expect(receipt).toHaveTextContent('“Total revenue”');
    });

    it('shows a check that could not be decided as "Could not check" (#564)', async () => {
      vi.mocked(api.getSharedChat).mockResolvedValue({
        ...mockSharedChat,
        messages: [
          mockSharedChat.messages[0],
          {
            ...mockSharedChat.messages[1],
            metadata: {
              ...mockSharedChat.messages[1].metadata,
              verificationReport: {
                status: 'inconclusive',
                passed: false,
                checks: [
                  { name: 'grain', passed: true, message: '', outcome: 'ok' },
                  { name: 'distinct ids', passed: false, message: 'no ids in the rows', outcome: 'not_checked' },
                ],
              },
            },
          },
        ],
      });
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });
      expect(await screen.findByText('Could not check')).toBeInTheDocument();
      // The message chip and the panel chip agree
      expect(screen.getAllByText('Partly verified')).toHaveLength(2);
    });

    it('shows neither on a shared answer without them', async () => {
      vi.mocked(api.getSharedChat).mockResolvedValue(mockSharedChat);
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });
      await waitFor(() => {
        expect(screen.getByText('The total revenue is $1,234,567.')).toBeInTheDocument();
      });
      expect(screen.queryByTestId('answer-limitations')).not.toBeInTheDocument();
      expect(screen.queryByTestId('evidence-receipt')).not.toBeInTheDocument();
    });
  });

  describe('Model calls', () => {
    const traces: SharedLlmTrace[] = [
      {
        callIndex: 0, phase: 'router', stepId: null, purpose: 'route', provider: 'openai', model: 'model-small',
        promptTokens: 1200, completionTokens: 80, totalTokens: 1280, durationMs: 900, timeToFirstTokenMs: null,
      },
      // stepId and purpose are optional in the shared response.
      {
        callIndex: 1, phase: 'explainer', provider: 'openai', model: 'model-large',
        promptTokens: 3000, completionTokens: 400, totalTokens: 3400, durationMs: 2500, timeToFirstTokenMs: 350,
      },
    ];

    const renderWithTraces = async (shared: SharedLlmTrace[]) => {
      vi.mocked(api.getSharedChat).mockResolvedValue({
        ...mockSharedChat,
        messages: [mockSharedChat.messages[0], { ...mockSharedChat.messages[1], traces: shared }],
      });
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });
      return screen.findByRole('list', { name: 'Model calls' });
    };

    it('lists phase, purpose, model, duration and tokens of each call', async () => {
      const rows = within(await renderWithTraces(traces)).getAllByRole('listitem');

      expect(rows).toHaveLength(2);
      for (const text of ['Router', 'route', 'model-small', '900ms', '1,200 in / 80 out']) {
        expect(rows[0]).toHaveTextContent(text);
      }
      for (const text of ['Explainer', 'model-large', '2.5s', '3,000 in / 400 out']) {
        expect(rows[1]).toHaveTextContent(text);
      }
      expect(screen.getByText('2 calls')).toBeInTheDocument();
      expect(screen.getByText('4,680 total')).toBeInTheDocument();
    });

    it('gives the rows unique React keys without an id', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await renderWithTraces(traces);
        const keyWarnings = consoleError.mock.calls.filter((args) => /key/i.test(String(args[0])));
        expect(keyWarnings).toEqual([]);
      } finally {
        consoleError.mockRestore();
      }
    });

    it('shows no prompt or reply text when the response contains those fields', async () => {
      const older = traces.map((trace) => ({
        ...trace,
        temperature: 0,
        structuredOutput: false,
        promptMessages: [{ role: 'system', content: 'Prompt about María López' }],
        responseContent: 'Reply about Javier Castillo',
        reasoningSummary: 'Reasoning about Lucía Fernández',
        toolCalls: [{ name: 'lookup_customer', args: { name: 'Diego Ramírez' } }],
        error: 'Error about Carmen Ortega',
      }));
      const list = await renderWithTraces(older);

      // Rows are plain: nothing opens or expands to more detail.
      expect(within(list).queryAllByRole('button')).toEqual([]);
      expect(screen.queryByText(/view full/i)).not.toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(
        /María López|Javier Castillo|Lucía Fernández|Diego Ramírez|lookup_customer|Carmen Ortega/,
      );
    });

    it('shows no list when a message has no calls', async () => {
      vi.mocked(api.getSharedChat).mockResolvedValue(mockSharedChat);
      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });
      await screen.findByText('The total revenue is $1,234,567.');
      expect(screen.queryByRole('list', { name: 'Model calls' })).not.toBeInTheDocument();
    });
  });

  describe('Error states', () => {
    it('should show "Link Expired" for 410 errors', async () => {
      const err: any = new Error('Gone');
      err.status = 410;
      vi.mocked(api.getSharedChat).mockRejectedValue(err);

      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('Link Expired')).toBeInTheDocument();
        expect(screen.getByText(/expired or been revoked/i)).toBeInTheDocument();
      });
    });

    it('should show "Not Found" for 404 errors', async () => {
      const err: any = new Error('Not Found');
      err.status = 404;
      vi.mocked(api.getSharedChat).mockRejectedValue(err);

      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('Not Found')).toBeInTheDocument();
        expect(screen.getByText(/was not found/i)).toBeInTheDocument();
      });
    });

    it('should show generic error for other failures', async () => {
      const err: any = new Error('Internal Server Error');
      err.status = 500;
      vi.mocked(api.getSharedChat).mockRejectedValue(err);

      render(<SharedChatPage />, { wrapperOptions: { route: '/share/abc123def456' } });

      await waitFor(() => {
        expect(screen.getByText('Error')).toBeInTheDocument();
        expect(screen.getByText(/failed to load shared conversation/i)).toBeInTheDocument();
      });
    });
  });
});
