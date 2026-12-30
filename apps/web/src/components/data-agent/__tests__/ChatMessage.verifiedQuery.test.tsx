import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render, mockUser } from '../../../__tests__/utils/test-utils';
import { ChatMessage } from '../ChatMessage';
import { ChatView } from '../ChatView';
import { executedSqlOf, questionFor, savableSqlOf } from '../verifiedQuery';
import type { AccessLevel, DataChat, DataChatMessage } from '../../../types';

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

type Metadata = NonNullable<DataChatMessage['metadata']>;

/** A stored report; one without `status` is the shape of messages stored before `status` existed. */
function report(value: { status?: string; passed: boolean }): Metadata {
  return { verificationReport: value } as unknown as Metadata;
}

const FAILED_REPORTS: [string, Metadata][] = [
  ['status "failed"', report({ status: 'failed', passed: false })],
  ['a legacy report with only passed: false', report({ passed: false })],
];

/** Stored result rows are what give a completed answer the card layout. */
const CARD_METADATA = {
  stepResults: [
    {
      stepId: 1,
      description: 'Revenue by region',
      sqlResult: { columns: ['region', 'revenue'], rows: [['EMEA', 10]], rowCount: 1 },
    },
  ],
} as unknown as Metadata;

const LAYOUTS: [string, Metadata, boolean][] = [
  ['plain', {}, false],
  ['card', CARD_METADATA, true],
];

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

describe('savableSqlOf', () => {
  it.each(FAILED_REPORTS)('returns null for %s', (_name, metadata) => {
    expect(savableSqlOf(answer(metadata))).toBeNull();
  });

  it.each<[string, Metadata]>([
    ['passed', report({ status: 'passed', passed: true })],
    ['inconclusive', report({ status: 'inconclusive', passed: false })],
    ['skipped', report({ status: 'skipped', passed: false })],
    ['a legacy passed: true', report({ passed: true })],
    ['no report', {}],
  ])('returns the executed SQL for %s', (_name, metadata) => {
    expect(savableSqlOf(answer(metadata))).toBe(SQL);
  });

  it('returns null for a user message', () => {
    expect(savableSqlOf({ ...answer(), role: 'user' })).toBeNull();
  });

  it.each(['generating', 'failed', 'clarification_needed'] as const)('returns null for a %s answer', (status) => {
    expect(savableSqlOf({ ...answer(), status: status as DataChatMessage['status'] })).toBeNull();
  });
});

describe('ChatMessage verified query label', () => {
  it('shows "Based on a verified query" when the answer used one', () => {
    render(<ChatMessage message={answer({ verifiedQueryUsed: { id: 'vq-1', question: 'Revenue by region' } })} />);
    const chip = screen.getByText('Based on a verified query').closest('.MuiChip-root') as HTMLElement;
    expect(chip).toHaveAttribute('data-status', 'succeeded');
  });

  describe.each(LAYOUTS)('in the %s layout', (_layout, layoutMetadata, isCard) => {
    const renderAnswer = (metadata: Metadata) => {
      const used = { verifiedQueryUsed: { id: 'vq-1', question: 'Revenue by region' } };
      const view = render(<ChatMessage message={answer({ ...layoutMetadata, ...used, ...metadata })} />);
      expect(screen.queryByTestId('answer-card') !== null).toBe(isCard);
      return view;
    };

    it.each(FAILED_REPORTS)('hides the label for %s', (_name, failed) => {
      const { container } = renderAnswer(failed);
      expect(screen.getByText('Verification failed')).toBeInTheDocument();
      expect(screen.queryByText('Based on a verified query')).not.toBeInTheDocument();
      expect(container.querySelector('.MuiBox-root:empty')).toBeNull();
    });

    it.each([
      ['inconclusive', false],
      ['passed', true],
    ])('keeps the label for status "%s"', (status, passed) => {
      renderAnswer(report({ status, passed }));
      expect(screen.getByText('Based on a verified query')).toBeInTheDocument();
    });
  });

  it('shows no label otherwise, and no action without the handler', () => {
    render(<ChatMessage message={answer()} />);
    expect(screen.queryByText('Based on a verified query')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /as verified/i })).not.toBeInTheDocument();
  });

  it('shows "Save as verified query" when given the handler', async () => {
    const user = userEvent.setup();
    const onMark = vi.fn();
    render(<ChatMessage message={answer()} onMarkVerified={onMark} />);
    await user.click(screen.getByRole('button', { name: /^save as verified query$/i }));
    expect(onMark).toHaveBeenCalledTimes(1);
  });
});

describe('ChatView "Save as verified query"', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  // "Can edit" on the ontology of the chat, besides the permission
  let level: AccessLevel;
  beforeEach(() => {
    level = 'edit';
    server.use(http.get('*/api/ontologies/:id', ({ params }) => HttpResponse.json({ data: { id: params.id, access: { level, owner: null } } })));
  });

  const renderView = (permissions: string[], message: DataChatMessage = answer()) =>
    render(
      <ChatView
        chat={chat}
        messages={[question, message]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
      />,
      { wrapperOptions: { user: { ...mockUser, permissions } } },
    );

  it('is hidden without ontologies:write', () => {
    renderView(['ontologies:read', 'data_agent:read']);
    expect(screen.queryByRole('button', { name: /as verified/i })).not.toBeInTheDocument();
  });

  it('is hidden with "Can use" on the ontology', async () => {
    level = 'use';
    const asked = vi.fn();
    server.events.on('response:mocked', asked);
    renderView(['ontologies:read', 'ontologies:write']);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /as verified/i })).not.toBeInTheDocument();
    server.events.removeAllListeners();
  });

  describe.each(LAYOUTS)('in the %s layout', (_layout, layoutMetadata, isCard) => {
    const expectLayout = () => expect(screen.queryByTestId('answer-card') !== null).toBe(isCard);

    it.each(FAILED_REPORTS)('offers no save action for %s', (_name, failed) => {
      renderView(['ontologies:read', 'ontologies:write'], answer({ ...layoutMetadata, ...failed }));
      expectLayout();
      expect(screen.getByText('Verification failed')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /as verified/i })).not.toBeInTheDocument();
    });

    it('keeps the save action for an inconclusive answer', async () => {
      renderView(
        ['ontologies:read', 'ontologies:write'],
        answer({ ...layoutMetadata, ...report({ status: 'inconclusive', passed: false }) }),
      );
      expectLayout();
      expect(screen.getByText('Verification inconclusive')).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: /^save as verified query$/i })).toBeInTheDocument();
    });
  });

  it('keeps the save action for a partly verified answer (#564)', async () => {
    renderView(
      ['ontologies:read', 'ontologies:write'],
      answer(
        report({
          status: 'inconclusive',
          passed: false,
          checks: [
            { name: 'grain', passed: true, message: '', outcome: 'ok' },
            { name: 'ids', passed: false, message: '', outcome: 'not_checked' },
          ],
        }),
      ),
    );
    expect(screen.getByText('Partly verified')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^save as verified query$/i })).toBeInTheDocument();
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

    await user.click(await screen.findByRole('button', { name: /^save as verified query$/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Save as verified query' })).toBeInTheDocument();
    const questionField = within(dialog).getByLabelText(/^question/i) as HTMLTextAreaElement;
    expect(questionField.value).toBe('What is revenue by region?');
    expect((within(dialog).getByLabelText(/^sql/i) as HTMLTextAreaElement).value).toBe(SQL);

    await user.clear(questionField);
    await user.type(questionField, 'Revenue per region');
    await user.click(within(dialog).getByRole('button', { name: /^save as verified$/i }));

    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toMatchObject({ ontologyId: 'ont-1', question: 'Revenue per region', sql: SQL, sourceMessageId: 'a1' });
    expect(await screen.findByText(/saved as a verified query/i)).toBeInTheDocument();
    // #1062: an answer takes one verified query, so the save is not offered again
    await waitFor(() => expect(screen.queryByRole('button', { name: /^save as verified query$/i })).not.toBeInTheDocument());
  });

  it("says the API's sentence when the answer already has one, and offers the save no longer (#1062)", async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', () =>
        HttpResponse.json(
          { code: 'ANSWER_ALREADY_VERIFIED', message: 'A verified query was already saved from this answer', details: { verifiedQueryId: 'vq-0' } },
          { status: 409 },
        ),
      ),
    );
    renderView(['ontologies:write']);
    await user.click(await screen.findByRole('button', { name: /^save as verified query$/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^save as verified$/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A verified query was already saved from this answer');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^save as verified query$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/saved as a verified query for this ontology/i)).not.toBeInTheDocument();
  });

  it('keeps the save action after a refusal for another reason', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', () =>
        HttpResponse.json({ code: 'BAD_REQUEST', message: 'The SQL failed the warehouse dry run', details: { stage: 'dry_run', error: 'no such column' } }, { status: 400 }),
      ),
    );
    renderView(['ontologies:write']);
    await user.click(await screen.findByRole('button', { name: /^save as verified query$/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^save as verified$/i }));
    await within(dialog).findByRole('alert');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: /^save as verified query$/i })).toBeInTheDocument();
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
    await user.click(await screen.findByRole('button', { name: /^save as verified query$/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^save as verified$/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('column "regoin" does not exist');
  });
});
