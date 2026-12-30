/** #998: the chat of a person who is near or at the daily AI budget. Real `useDataChat`, question box and notice. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import { aiBudget, nearBudget, serveBudget } from '../helpers/aiBudget';
import DataAgentPage from '../../pages/DataAgentPage';
import type { DataChatMessage } from '../../types';

vi.mock('../../hooks/useDataAgent', () => ({
  useDataAgent: () => ({ chats: [], isLoading: false, error: null, fetchChats: vi.fn(), deleteChat: vi.fn(), renameChat: vi.fn() }),
}));
vi.mock('../../hooks/useAgentPreferences', () => ({ useAgentPreferences: () => ({ preferences: [], fetchPreferences: vi.fn() }) }));
vi.mock('../../hooks/useLlmModels', async () => {
  const { SONNET } = await import('../helpers/models');
  const answer = { models: [SONNET], isLoading: false, error: null, refresh: async () => {} };
  return { useLlmModels: () => answer };
});
vi.mock('../../hooks/useUserSettings', () => ({ useUserSettings: () => ({ settings: null }) }));
vi.mock('../../hooks/useSystemSettings', () => ({ useSystemSettings: () => ({ settings: null }) }));
vi.mock('../../components/data-agent/AgentInsightsPanel', () => ({ AgentInsightsPanel: () => null }));
vi.mock('../../components/data-agent/ChatView', () => ({
  ChatView: ({ messages, error, onFollowUp, onInvestigateFurther }: { messages: DataChatMessage[]; error: string | null; onFollowUp?: (q: string) => void; onInvestigateFurther?: (q: string) => void }) => (
    <div>
      <ul aria-label="Messages">{messages.map((m) => <li key={m.id}>{`${m.status}: ${m.content}`}</li>)}</ul>
      {error && <p role="alert">{error}</p>}
      {onFollowUp && <button onClick={() => onFollowUp('And by month?')}>Follow up</button>}
      {onInvestigateFurther && <button>Investigate further</button>}
    </div>
  ),
}));

const REFUSAL = () => {
  const { limit, used, resetsAt } = aiBudget();
  return HttpResponse.json({ code: 'TOKEN_BUDGET_EXCEEDED', message: "You reached today's AI budget.", details: { limit, used, resetsAt } }, { status: 429 });
};
const box = () => screen.getByLabelText('Your question');
const encoder = new TextEncoder();
let feed: ReadableStreamDefaultController<Uint8Array>;
const push = (event: object) => feed.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));

function open(state?: { initialQuestion: string }) {
  render(
    <Routes>
      <Route path="/agent/:chatId" element={<DataAgentPage />} />
    </Routes>,
    { wrapperOptions: { route: state ? ({ pathname: '/agent/ch-1', state } as unknown as string) : '/agent/ch-1' } },
  );
}

describe('DataAgentPage and the daily AI budget', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  beforeEach(() => {
    window.localStorage.clear();
    server.use(
      http.get('*/api/data-agent/chats/ch-1', () =>
        HttpResponse.json({ data: { id: 'ch-1', name: 'Ventas', ontologyId: 'o-1', ontology: { id: 'o-1', name: 'Ventas', status: 'ready' }, ownerId: 'u', createdAt: '', updatedAt: '', messages: [] } }),
      ),
      http.post('*/api/data-agent/chats/ch-1/messages', () => HttpResponse.json({ data: { userMessage: { id: 'u-1' }, assistantMessage: { id: 'a-1' } } })),
      http.post('*/api/data-agent/chats/ch-1/messages/a-1/stream', () => new HttpResponse(new ReadableStream({ start: (c) => void (feed = c) }), { headers: { 'Content-Type': 'text/event-stream' } })),
    );
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['no cap', aiBudget({ limit: null, source: 'none', state: 'none' })],
    ['far from the cap', aiBudget({ state: 'ok', used: 10 })],
    ['a budget that cannot be read', null],
  ])('shows and switches off nothing: %s', async (_name, budget) => {
    const served = serveBudget(budget);
    open();
    await waitFor(() => expect(box()).toBeEnabled());
    await waitFor(() => expect(served.reads).toBe(1));
    expect(screen.queryByText(/AI budget/)).not.toBeInTheDocument();
    expect(screen.queryByText(/You can ask again/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Follow up' })).toBeInTheDocument();
  });

  it('warning: above the box, which stays open', async () => {
    serveBudget(nearBudget());
    open();
    expect(await screen.findByText(/You used 86% of today's AI budget/)).toBeInTheDocument();
    expect(box()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Follow up' })).toBeInTheDocument();
  });

  it('reached: the box is off with the reason under it, and so are the follow-ups', async () => {
    serveBudget(aiBudget());
    open();
    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    expect(box()).toBeDisabled();
    expect(screen.getByText('You can ask again at 12:00 AM UTC')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Follow up' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Investigate further' })).not.toBeInTheDocument();
  });

  it('reached while an answer is written: the answer ends, and then the box is off', async () => {
    const served = serveBudget(aiBudget({ state: 'ok', used: 10 }));
    open();
    await waitFor(() => expect(box()).toBeEnabled());
    await userEvent.type(box(), 'Ventas por región');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Messages' })).toHaveTextContent('generating'));
    served.current = aiBudget();
    act(() => push({ type: 'message_chunk', content: 'Oeste ' }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Messages' })).toHaveTextContent('Oeste'));
    expect(served.reads).toBe(1);
    act(() => {
      push({ type: 'message_complete', content: 'Oeste lidera.', status: 'complete', metadata: {} });
      feed.close();
    });
    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    expect(served.reads).toBe(2);
    expect(screen.getByRole('list', { name: 'Messages' })).toHaveTextContent('complete: Oeste lidera.');
    expect(box()).toBeDisabled();
    expect(box()).toHaveValue('');
  });

  it.each([
    ['the stream', '*/api/data-agent/chats/ch-1/messages/a-1/stream'],
    ['the message', '*/api/data-agent/chats/ch-1/messages'],
  ])('a refusal of %s shows the notice and no error, and keeps the question in the box', async (_name, route) => {
    const served = serveBudget(aiBudget({ state: 'ok', used: 10 }));
    server.use(http.post(route, REFUSAL));
    open();
    await waitFor(() => expect(box()).toBeEnabled());
    await userEvent.type(box(), 'Ventas por región');
    served.current = aiBudget();
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));

    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Messages' })).toBeEmptyDOMElement();
    expect(box()).toHaveValue('Ventas por región');
    expect(box()).toBeDisabled();
  });

  it('a refused follow-up goes into the box', async () => {
    const served = serveBudget(aiBudget({ state: 'ok', used: 10 }));
    server.use(http.post('*/api/data-agent/chats/ch-1/messages', REFUSAL));
    open();
    await waitFor(() => expect(box()).toBeEnabled());
    served.current = null;
    await userEvent.click(screen.getByRole('button', { name: 'Follow up' }));
    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    expect(box()).toHaveValue('And by month?');
  });

  it('opens the box again when the count starts again, without a reload', async () => {
    const served = serveBudget(aiBudget({ resetsAt: new Date(Date.now() + 500).toISOString() }));
    open();
    expect(await screen.findByText("You reached today's AI budget.")).toBeInTheDocument();
    served.current = aiBudget({ state: 'ok', used: 0 });
    await waitFor(() => expect(box()).toBeEnabled());
    expect(screen.queryByText(/AI budget/)).not.toBeInTheDocument();
    expect(served.reads).toBe(2);
  });
});
