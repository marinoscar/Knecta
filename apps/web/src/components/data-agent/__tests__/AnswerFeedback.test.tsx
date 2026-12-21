import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render } from '../../../__tests__/utils/test-utils';
import { AnswerFeedback } from '../AnswerFeedback';
import { ChatMessage } from '../ChatMessage';
import type { DataChatMessage } from '../../../types';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div />,
  LineChart: () => <div />,
  PieChart: () => <div />,
  ScatterChart: () => <div />,
}));
vi.mock('react-syntax-highlighter', () => ({
  Prism: ({ children }: { children: string }) => <pre>{children}</pre>,
}));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));

const URL = '*/api/data-agent/chats/:chatId/messages/:messageId/feedback';

function captureFeedback() {
  const calls: { method: string; body: unknown; params: Record<string, unknown> }[] = [];
  server.use(
    http.put(URL, async ({ request, params }) => {
      const body = await request.json();
      calls.push({ method: 'PUT', body, params });
      return HttpResponse.json({ data: { id: 'fb-1', ...(body as object) } });
    }),
    http.delete(URL, ({ params }) => {
      calls.push({ method: 'DELETE', body: null, params });
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

const message: DataChatMessage = {
  id: 'm-1',
  chatId: 'c-1',
  role: 'assistant',
  content: 'Permian has the most overdue work orders.',
  status: 'complete',
  createdAt: '2026-12-21T10:00:00Z',
} as DataChatMessage;

describe('AnswerFeedback', () => {
  it('records "Helpful" and removes it on a second click', async () => {
    const calls = captureFeedback();
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" />);

    const helpful = screen.getByRole('button', { name: /helpful/i });
    expect(helpful).toHaveAttribute('aria-pressed', 'false');
    await user.click(helpful);
    await waitFor(() => expect(helpful).toHaveAttribute('aria-pressed', 'true'));
    expect(calls[0]).toMatchObject({ method: 'PUT', body: { rating: 'up', reviewRequested: false }, params: { chatId: 'c-1', messageId: 'm-1' } });
    expect(screen.getByRole('status')).toHaveTextContent(/thanks/i);

    await user.click(helpful);
    await waitFor(() => expect(helpful).toHaveAttribute('aria-pressed', 'false'));
    expect(calls[1].method).toBe('DELETE');
  });

  it('opens the form on "Not right" and sends the reason, comment and review request', async () => {
    const calls = captureFeedback();
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" />);

    await user.click(screen.getByRole('button', { name: /not right/i }));
    const form = await screen.findByRole('form', { name: /what is not right/i });
    expect(form).toBeInTheDocument();
    await user.click(screen.getByLabelText('It used the wrong data'));
    await user.type(screen.getByLabelText(/comment/i), 'Should exclude cancelled orders');
    await user.click(screen.getByLabelText('Ask for a review'));
    await user.click(screen.getByRole('button', { name: /send feedback/i }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({
      rating: 'down',
      reason: 'wrong_data',
      comment: 'Should exclude cancelled orders',
      reviewRequested: true,
    });
    await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /not right/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /review requested/i })).toBeInTheDocument();
  });

  it('"Request review" opens the form with "Ask for a review" ticked', async () => {
    captureFeedback();
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" />);
    await user.click(screen.getByRole('button', { name: /request review/i }));
    expect(await screen.findByLabelText('Ask for a review')).toBeChecked();
  });

  it('shows the feedback the user gave before and lets them remove it', async () => {
    const calls = captureFeedback();
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" initial={{ rating: 'down', reason: 'wrong_number', reviewRequested: false }} />);
    expect(screen.getByRole('button', { name: /not right/i })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /not right/i }));
    expect(screen.getByLabelText('A number is wrong')).toBeChecked();
    await user.click(screen.getByRole('button', { name: /remove feedback/i }));
    await waitFor(() => expect(calls[0]?.method).toBe('DELETE'));
  });

  it('shows the server error', async () => {
    server.use(http.put(URL, () => HttpResponse.json({ message: 'Benchmark chats take no feedback' }, { status: 409 })));
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" />);
    await user.click(screen.getByRole('button', { name: /helpful/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Benchmark chats take no feedback');
  });

  it('sends no comment with a review request on a helpful answer', async () => {
    const calls = captureFeedback();
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" initial={{ rating: 'up', reason: null, reviewRequested: false }} />);
    await user.click(screen.getByRole('button', { name: /request review/i }));
    expect(screen.queryByLabelText(/comment/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /send feedback/i }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ rating: 'up', reviewRequested: true }));
  });

  it('keeps the comment within 1,000 characters', async () => {
    captureFeedback();
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" />);
    await user.click(screen.getByRole('button', { name: /not right/i }));
    expect(screen.getByLabelText(/comment/i)).toHaveAttribute('maxLength', '1000');
  });
});

describe('ChatMessage feedback row', () => {
  it('shows the row on a completed answer when a chat id is given', () => {
    render(<ChatMessage message={message} feedbackChatId="c-1" />);
    expect(screen.getByRole('group', { name: /feedback on this answer/i })).toBeInTheDocument();
  });

  it('hides it without a chat id (shared views, benchmark chats)', () => {
    render(<ChatMessage message={message} />);
    expect(screen.queryByRole('group', { name: /feedback on this answer/i })).not.toBeInTheDocument();
  });

  it('hides it while the answer is still being written', () => {
    render(<ChatMessage message={{ ...message, status: 'generating' }} feedbackChatId="c-1" />);
    expect(screen.queryByRole('group', { name: /feedback on this answer/i })).not.toBeInTheDocument();
  });

  it('starts from the feedback the message carries', () => {
    render(<ChatMessage message={{ ...message, feedback: { rating: 'up', reason: null, reviewRequested: false } } as DataChatMessage} feedbackChatId="c-1" />);
    expect(screen.getByRole('button', { name: /helpful/i })).toHaveAttribute('aria-pressed', 'true');
  });

  it('inline variant: no divider of its own, 44 px icon buttons named like the full ones, same form', async () => {
    const calls = captureFeedback();
    const user = userEvent.setup();
    render(<AnswerFeedback chatId="c-1" messageId="m-1" inline />);

    const root = screen.getByTestId('answer-feedback');
    expect(root).toHaveAttribute('data-variant', 'inline');
    expect(getComputedStyle(root).borderTopStyle).not.toBe('solid');
    for (const name of ['Helpful', 'Not right', 'Request review']) {
      const button = screen.getByRole('button', { name });
      expect(button).not.toHaveTextContent(name);
      expect(getComputedStyle(button).height).toBe('44px');
    }

    await user.click(screen.getByRole('button', { name: 'Not right' }));
    expect(screen.getByRole('button', { name: 'Not right' })).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: /send feedback/i }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', body: { rating: 'down', reason: 'wrong_number' } });
  });
});
