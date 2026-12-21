import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render, mockUser } from '../../../__tests__/utils/test-utils';
import { ChatMessage } from '../ChatMessage';
import { ChatView } from '../ChatView';
import { executedSqlOf, questionFor } from '../verifiedQuery';
import type { DataChat, DataChatMessage } from '../../../types';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div />,
  LineChart: () => <div />,
  PieChart: () => <div />,
  ScatterChart: () => <div />,
}));
vi.mock('react-syntax-highlighter', () => ({
  Prism: ({ children }: any) => <pre>{children}</pre>,
}));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));
vi.mock('../AgentProgressFeed', () => ({ AgentProgressFeed: () => null }));

const SQL = 'SELECT region, SUM(amount) AS revenue FROM sales GROUP BY region';

const question: DataChatMessage = {
  id: 'u1',
  chatId: 'chat-1',
  role: 'user',
  content: 'What is revenue by region?',
  status: 'complete',
  createdAt: '2026-01-01T00:00:00Z',
};

function answer(metadata: DataChatMessage['metadata'] = {}): DataChatMessage {
  return {
    id: 'a1',
    chatId: 'chat-1',
    role: 'assistant',
    content: 'EMEA leads.',
    status: 'complete',
    createdAt: '2026-01-01T00:00:01Z',
    metadata: {
      toolCalls: [
        { phase: 'executor', name: 'query_database', args: { sql: 'SELECT 1 LIMIT 10' }, result: 'Pilot OK: 1 rows' },
        { phase: 'executor', name: 'query_database', args: { sql: SQL }, result: '3 rows' },
      ],
      ...metadata,
    },
  };
}

const chat: DataChat = {
  id: 'chat-1',
  name: 'Revenue',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('verified query helpers', () => {
  it('takes the last executed query, skipping pilots', () => {
    expect(executedSqlOf(answer())).toBe(SQL);
    expect(executedSqlOf({ ...answer(), metadata: { toolCalls: [] } })).toBeNull();
  });

  it('finds the question an answer replies to', () => {
    expect(questionFor([question, answer()], 1)).toBe('What is revenue by region?');
    expect(questionFor([answer()], 0)).toBe('');
  });
});

describe('ChatMessage verified query label', () => {
  it('shows "Based on a verified query" when the answer used one', () => {
    render(<ChatMessage message={answer({ verifiedQueryUsed: { id: 'vq-1', question: 'Revenue by region' } })} />);
    const chip = screen.getByText('Based on a verified query').closest('.MuiChip-root') as HTMLElement;
    expect(chip).toHaveAttribute('data-status', 'succeeded');
  });

  it('shows no label otherwise, and no action without the handler', () => {
    render(<ChatMessage message={answer()} />);
    expect(screen.queryByText('Based on a verified query')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark as verified/i })).not.toBeInTheDocument();
  });

  it('shows "Mark as verified" when given the handler', async () => {
    const user = userEvent.setup();
    const onMark = vi.fn();
    render(<ChatMessage message={answer()} onMarkVerified={onMark} />);
    await user.click(screen.getByRole('button', { name: /mark as verified/i }));
    expect(onMark).toHaveBeenCalledTimes(1);
  });
});

describe('ChatView "Mark as verified"', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  const renderView = (permissions: string[]) =>
    render(
      <ChatView
        chat={chat}
        messages={[question, answer()]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        sidebarOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
        onToggleSidebar={vi.fn()}
      />,
      { wrapperOptions: { user: { ...mockUser, permissions } } },
    );

  it('is hidden without ontologies:write', () => {
    renderView(['ontologies:read', 'data_agent:read']);
    expect(screen.queryByRole('button', { name: /mark as verified/i })).not.toBeInTheDocument();
  });

  it('opens prefilled with the question and executed SQL, lets the user edit, and saves', async () => {
    const user = userEvent.setup();
    let body: any = null;
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', async ({ request, params }) => {
        body = { ontologyId: params.id, ...(await request.json()) as object };
        return HttpResponse.json({ data: { id: 'vq-1', ...body } }, { status: 201 });
      }),
    );
    renderView(['ontologies:read', 'ontologies:write']);

    await user.click(screen.getByRole('button', { name: /mark as verified/i }));
    const dialog = await screen.findByRole('dialog');
    const questionField = within(dialog).getByLabelText(/^question/i) as HTMLTextAreaElement;
    expect(questionField.value).toBe('What is revenue by region?');
    expect((within(dialog).getByLabelText(/^sql/i) as HTMLTextAreaElement).value).toBe(SQL);

    await user.clear(questionField);
    await user.type(questionField, 'Revenue per region');
    await user.click(within(dialog).getByRole('button', { name: /save as verified/i }));

    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toMatchObject({ ontologyId: 'ont-1', question: 'Revenue per region', sql: SQL, sourceMessageId: 'a1' });
    expect(await screen.findByText(/saved as a verified query/i)).toBeInTheDocument();
  });

  it('keeps the dialog open with the reason when the dry run fails', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', () =>
        HttpResponse.json(
          {
            code: 'BAD_REQUEST',
            message: 'The SQL failed the warehouse dry run; it cannot be saved as an active verified query',
            details: { stage: 'dry_run', error: 'column "regoin" does not exist' },
          },
          { status: 400 },
        ),
      ),
    );
    renderView(['ontologies:write']);
    await user.click(screen.getByRole('button', { name: /mark as verified/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /save as verified/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('column "regoin" does not exist');
  });
});
