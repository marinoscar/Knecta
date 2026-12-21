import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render } from '../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../__tests__/utils/viewport';
import { FollowUpSuggestions } from '../FollowUpSuggestions';
// #356's starter questions moved to home with the welcome screen's removal (HOME.10)
import { StarterQuestions } from '../../home/StarterQuestions';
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

describe('StarterQuestions on home', () => {
  const FIVE: StarterQuestion[] = [...STARTERS, { text: 'Orders by sales channel', source: 'template' }];

  it('shows at most four of the API questions in order, "Verified" on verified ones, and hands over the chosen one', async () => {
    const seen: string[] = [];
    server.use(starterHandler(FIVE, seen));
    const onChoose = vi.fn();
    render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" onChoose={onChoose} />);

    const section = await screen.findByRole('region', { name: 'Questions Sales answers well' });
    expect(seen).toEqual(['o-1']);
    const buttons = within(section).getAllByRole('button');
    expect(buttons).toHaveLength(4);
    expect(buttons.map((b) => b.getAttribute('data-source'))).toEqual(['verified_query', 'verified_query', 'template', 'template']);
    expect(buttons[0]).toHaveTextContent('Net revenue by region for a quarterVerified');
    expect(buttons[3]).toHaveTextContent(/^Return rate by product$/);
    expect(buttons[0]).toHaveStyle({ minHeight: '44px' });

    await userEvent.click(buttons[1]);
    expect(onChoose).toHaveBeenCalledWith('Average order value per customer segment');
  });

  it('lays the buttons out in two columns from sm, one below it', async () => {
    server.use(starterHandler(STARTERS));
    const wide = render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" onChoose={vi.fn()} />);
    const section = await screen.findByRole('region', { name: 'Questions Sales answers well' });
    expect(within(section).getByRole('list')).toHaveStyle({ display: 'grid', gridTemplateColumns: '1fr 1fr' });
    wide.unmount();

    const restore = mockViewportWidth(390);
    try {
      render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" onChoose={vi.fn()} />);
      const narrow = await screen.findByRole('region', { name: 'Questions Sales answers well' });
      expect(within(narrow).getByRole('list')).toHaveStyle({ gridTemplateColumns: '1fr' });
    } finally {
      restore();
    }
  });

  it('renders nothing when the list is empty (suggestions switched off)', async () => {
    const seen: string[] = [];
    server.use(starterHandler([], seen));
    const { container } = render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" onChoose={vi.fn()} />);
    await waitFor(() => expect(seen).toEqual(['o-1']));
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when the ontology is not available (409) or unknown (404)', async () => {
    server.use(starterHandler('error'));
    const { container, unmount } = render(<StarterQuestions ontologyId="o-1" ontologyName="Sales" onChoose={vi.fn()} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container).toBeEmptyDOMElement();
    unmount();

    server.use(
      http.get('*/api/data-agent/ontologies/:id/starter-questions', () =>
        HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 }),
      ),
    );
    const second = render(<StarterQuestions ontologyId="o-404" ontologyName="Gone" onChoose={vi.fn()} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(second.container).toBeEmptyDOMElement();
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
