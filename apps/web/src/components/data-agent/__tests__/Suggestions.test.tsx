import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render } from '../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../__tests__/utils/viewport';
import { FollowUpSuggestions } from '../FollowUpSuggestions';
import { StarterQuestions } from '../StarterQuestions';
import { WelcomeScreen } from '../WelcomeScreen';
import { ChatView } from '../ChatView';
import type { DataChat, DataChatMessage, FollowUp, StarterQuestion } from '../../../types';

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
vi.mock('../PhaseIndicator', () => ({ PhaseIndicator: () => null }));

const STARTERS: StarterQuestion[] = [
  { text: 'Net revenue by region for a quarter', source: 'verified_query' },
  { text: 'Average order value per customer segment', source: 'verified_query' },
  { text: 'Total revenue by territory', source: 'template' },
  { text: 'Return rate by product', source: 'template' },
];

const FOLLOW_UPS: FollowUp[] = [
  { text: 'Break Permian down by asset type', kind: 'drill' },
  { text: 'Compare with last month', kind: 'compare' },
];

function starterHandler(items: StarterQuestion[] | 'error', seen?: string[]) {
  return http.get('*/api/data-agent/ontologies/:id/starter-questions', ({ params }) => {
    seen?.push(String(params.id));
    if (items === 'error') {
      return HttpResponse.json({ code: 'ONTOLOGY_NOT_AVAILABLE', message: 'Not available' }, { status: 409 });
    }
    return HttpResponse.json({ ontologyId: String(params.id), questions: items });
  });
}

const ontology = (id: string, name: string, description: string | null = null) => ({
  id,
  name,
  description,
  semanticModelId: 'm-1',
  semanticModel: { name: 'Sales and customers', status: 'ready' },
  status: 'ready',
  nodeCount: 232,
  relationshipCount: 268,
  errorMessage: null,
  dataAgentEnabled: true,
  createdByUserId: 'u-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

function ontologiesHandler(items: ReturnType<typeof ontology>[]) {
  return http.get('*/api/ontologies', () =>
    HttpResponse.json({ items, total: items.length, page: 1, pageSize: 100, totalPages: 1 }),
  );
}

describe('FollowUpSuggestions', () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  it('renders one 44 px button per follow-up and sends the text when chosen', async () => {
    const onSelect = vi.fn();
    render(<FollowUpSuggestions followUps={FOLLOW_UPS} onSelect={onSelect} />);

    const nav = screen.getByRole('navigation', { name: 'Suggested next questions' });
    const buttons = within(nav).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveAttribute('data-kind', 'drill');
    expect(buttons[0]).toHaveStyle({ minHeight: '44px' });

    await userEvent.click(screen.getByRole('button', { name: 'Compare with last month' }));
    expect(onSelect).toHaveBeenCalledWith('Compare with last month');
  });

  it('renders nothing for an empty list and shows at most three', () => {
    const { container, rerender } = render(<FollowUpSuggestions followUps={[]} onSelect={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();

    rerender(
      <FollowUpSuggestions
        followUps={[...FOLLOW_UPS, { text: 'Show Permian on its own', kind: 'detail' }, { text: 'Fourth', kind: 'drill' }]}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('button')).toHaveLength(3);
  });

  it('stacks the buttons in a column below sm', () => {
    restore = mockViewportWidth(390);
    render(<FollowUpSuggestions followUps={FOLLOW_UPS} onSelect={vi.fn()} />);
    const list = screen.getByRole('list');
    expect(list).toHaveStyle({ flexDirection: 'column' });
    expect(screen.getAllByRole('button')[0]).toHaveStyle({ width: '100%' });
  });
});

describe('StarterQuestions', () => {
  it('shows the API questions in order, capped at max, and asks the chosen one', async () => {
    server.use(starterHandler(STARTERS));
    const onAsk = vi.fn();
    render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" max={3} onAsk={onAsk} />);

    const list = await screen.findByRole('list', { name: 'Suggested questions for Sales' });
    const buttons = within(list).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(STARTERS.slice(0, 3).map((q) => q.text));
    expect(buttons[0]).toHaveAttribute('data-source', 'verified_query');
    expect(buttons[2]).toHaveAttribute('data-source', 'template');
    expect(buttons[0]).toHaveStyle({ minHeight: '44px' });

    await userEvent.click(buttons[1]);
    expect(onAsk).toHaveBeenCalledWith('Average order value per customer segment');
  });

  it('renders nothing when the list is empty (suggestions switched off)', async () => {
    server.use(starterHandler([]));
    render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" onAsk={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('starter-questions-loading')).not.toBeInTheDocument());
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('renders nothing when the ontology is not available (409)', async () => {
    server.use(starterHandler('error'));
    render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" onAsk={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('starter-questions-loading')).not.toBeInTheDocument());
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('WelcomeScreen', () => {
  it('shows name and description first, counts on a secondary line, and starter questions as buttons', async () => {
    server.use(
      ontologiesHandler([
        ontology('o-1', 'Sales knowledge graph', 'Customers, orders, products and territories'),
        ontology('o-2', 'Asset maintenance graph', 'Wells, equipment and work orders'),
      ]),
      starterHandler(STARTERS),
    );
    render(<WelcomeScreen onOntologySelect={vi.fn()} />);

    const card = await screen.findByTestId('ontology-card-o-1');
    const texts = Array.from(card.querySelectorAll('h6, p, span'))
      .map((el) => el.textContent)
      .filter(Boolean);
    const nameAt = texts.indexOf('Sales knowledge graph');
    const descAt = texts.indexOf('Customers, orders, products and territories');
    expect(nameAt).toBeGreaterThanOrEqual(0);
    expect(descAt).toBeGreaterThan(nameAt);
    expect(within(card).getByTestId('ontology-card-counts')).toHaveTextContent('232 nodes · 268 links');
    // No count chips any more
    expect(within(card).queryByText('232 nodes')).not.toBeInTheDocument();

    const list = await within(card).findByRole('list', { name: 'Suggested questions for Sales knowledge graph' });
    // Several ontologies: three questions per card
    expect(within(list).getAllByRole('button')).toHaveLength(3);
  });

  it('starts a chat on the ontology with the chosen starter question', async () => {
    server.use(ontologiesHandler([ontology('o-1', 'Sales knowledge graph', 'Customers')]), starterHandler(STARTERS));
    const onSelect = vi.fn();
    render(<WelcomeScreen onOntologySelect={onSelect} />);

    const list = await screen.findByRole('list', { name: 'Suggested questions for Sales knowledge graph' });
    // A single ontology shows every question the API returned (at most six)
    expect(within(list).getAllByRole('button')).toHaveLength(4);
    await userEvent.click(within(list).getByRole('button', { name: 'Total revenue by territory' }));
    expect(onSelect).toHaveBeenCalledWith('o-1', 'Sales knowledge graph', 'Total revenue by territory');
  });

  it('still starts an empty chat from the card itself', async () => {
    server.use(ontologiesHandler([ontology('o-1', 'Sales knowledge graph')]), starterHandler([]));
    const onSelect = vi.fn();
    render(<WelcomeScreen onOntologySelect={onSelect} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Start a chat on Sales knowledge graph' }));
    expect(onSelect).toHaveBeenCalledWith('o-1', 'Sales knowledge graph', undefined);
  });

  it('fetches starter questions per ontology card', async () => {
    const seen: string[] = [];
    server.use(
      ontologiesHandler([ontology('o-1', 'Sales'), ontology('o-2', 'Assets')]),
      starterHandler(STARTERS, seen),
    );
    render(<WelcomeScreen onOntologySelect={vi.fn()} />);
    await waitFor(() => expect(seen.sort()).toEqual(['o-1', 'o-2']));
  });
});

describe('ChatView follow-ups', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  const chat: DataChat = {
    id: 'chat-1',
    name: 'Overdue work orders',
    ontologyId: 'o-2',
    ownerId: 'u-1',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  } as DataChat;

  const question: DataChatMessage = {
    id: 'u1',
    chatId: 'chat-1',
    role: 'user',
    content: 'Which regions have the most overdue work orders this month?',
    status: 'complete',
    createdAt: '2026-01-01T00:00:00Z',
  };

  const answer = (followUps?: FollowUp[], status: DataChatMessage['status'] = 'complete'): DataChatMessage => ({
    id: 'a1',
    chatId: 'chat-1',
    role: 'assistant',
    content: 'Permian has the most.',
    status,
    createdAt: '2026-01-01T00:00:01Z',
    metadata: followUps ? { followUps } : {},
  });

  const renderView = (messages: DataChatMessage[], props: { isStreaming?: boolean; onFollowUp?: (q: string) => void } = {}) =>
    render(
      <ChatView
        chat={chat}
        messages={messages}
        streamEvents={[]}
        isStreaming={props.isStreaming ?? false}
        insightsPanelOpen={false}
        sidebarOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
        onToggleSidebar={vi.fn()}
        onFollowUp={props.onFollowUp}
      />,
    );

  it('shows the follow-ups under the latest completed answer and sends the chosen one as the next question', async () => {
    const onFollowUp = vi.fn();
    renderView([question, answer(FOLLOW_UPS)], { onFollowUp });

    await userEvent.click(screen.getByRole('button', { name: 'Break Permian down by asset type' }));
    expect(onFollowUp).toHaveBeenCalledTimes(1);
    expect(onFollowUp).toHaveBeenCalledWith('Break Permian down by asset type');
  });

  it('shows none while streaming, for an answer without follow-ups, or for an older answer', () => {
    const { rerender } = renderView([question, answer(FOLLOW_UPS, 'generating')], { onFollowUp: vi.fn(), isStreaming: true });
    expect(screen.queryByTestId('follow-up-suggestions')).not.toBeInTheDocument();

    rerender(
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
        onFollowUp={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('follow-up-suggestions')).not.toBeInTheDocument();

    rerender(
      <ChatView
        chat={chat}
        messages={[question, answer(FOLLOW_UPS), { ...question, id: 'u2' }]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        sidebarOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
        onToggleSidebar={vi.fn()}
        onFollowUp={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('follow-up-suggestions')).not.toBeInTheDocument();
  });

  it('shows none when the page gives no send handler (ontology switched off)', () => {
    renderView([question, answer(FOLLOW_UPS)]);
    expect(screen.queryByTestId('follow-up-suggestions')).not.toBeInTheDocument();
  });
});
