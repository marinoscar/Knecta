import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render } from '../../../__tests__/utils/test-utils';
import { AnswerFeedbackReviewPanel } from '../AnswerFeedbackReviewPanel';
import type { AnswerFeedbackQueueItem } from '../../../types';

const item = {
  id: 'fb-1',
  messageId: 'm-1',
  chatId: 'c-1',
  question: 'Overdue work orders by region',
  sql: 'SELECT region, COUNT(*) FROM work_orders GROUP BY region',
  canSaveVerified: { allowed: true, reason: null, sql: 'SELECT region, COUNT(*) FROM work_orders GROUP BY region' },
  evidenceSummary: { datasets: ['Work orders', 'Assets'], concepts: [], metrics: [], queryCount: 1, rowCount: 6, timeWindow: null, grain: null, verification: 'passed', findings: [] },
  user: { id: 'u-2', displayName: 'María López' },
  rating: 'down',
  reason: 'wrong_number',
  comment: 'Permian should be 121',
  reviewRequested: true,
  reviewStatus: 'open',
  createdAt: '2026-12-21T10:00:00Z',
} as unknown as AnswerFeedbackQueueItem;

function useQueue(items: AnswerFeedbackQueueItem[], seen: URL[] = []) {
  server.use(
    http.get('*/api/ontologies/:id/answer-feedback', ({ request }) => {
      seen.push(new URL(request.url));
      return HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 } });
    }),
  );
  return seen;
}

describe('AnswerFeedbackReviewPanel', () => {
  it('lists open feedback with its question, reason, comment and SQL', async () => {
    const seen = useQueue([item]);
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    expect((await screen.findAllByText('Overdue work orders by region')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/A number is wrong/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Permian should be 121/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Not right/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Data: Work orders, Assets · 1 query · 6 rows · Checks: passed/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/by María López/).length).toBeGreaterThan(0);
    expect(seen[0].searchParams.get('reviewStatus')).toBe('open');
    expect(seen[0].searchParams.get('rating')).toBeNull();
  });

  it('opens the answer on the page of the ontology, never in Administration (#977)', async () => {
    useQueue([item]);
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    const links = await screen.findAllByRole('link', { name: 'Open the answer' });
    for (const link of links) expect(link).toHaveAttribute('href', '/ontologies/ont-1/answers/m-1');
  });

  // #1017: a Deep research report has SQL too, but only that of one sub-question
  it.each([
    ['no_sql', null],
    ['no_sql', item.sql],
    ['verification_failed', item.sql],
    ['cross_connection', item.sql],
    ['not_finished', item.sql],
    // #1062: an active verified query was saved from the answer
    ['already_verified', item.sql],
  ] as const)('offers no "Save as verified query" when the API says %s (SQL: %s)', async (reason, sql) => {
    useQueue([{ ...item, sql, canSaveVerified: { allowed: false, reason, sql: null } }]);
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Overdue work orders by region');
    expect(screen.queryByRole('button', { name: /save as verified query/i })).not.toBeInTheDocument();
    // The rest of the item stays
    expect(screen.getAllByRole('link', { name: 'Open the answer' }).length).toBeGreaterThan(0);
    if (sql) expect(screen.getAllByText(sql).length).toBeGreaterThan(0);
  });

  it('starts the verified query from the SQL that may be saved, not from the displayed one (#1017)', async () => {
    useQueue([{ ...item, canSaveVerified: { allowed: true, reason: null, sql: 'SELECT region FROM assets' } }]);
    const user = userEvent.setup();
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Overdue work orders by region');
    expect(screen.getAllByText(item.sql!).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /save as verified query/i })[0]);
    expect(within(await screen.findByRole('dialog')).getByLabelText(/^sql/i)).toHaveValue('SELECT region FROM assets');
  });

  it('shows an empty state', async () => {
    useQueue([]);
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    expect(await screen.findByText('Nothing matches these filters')).toBeInTheDocument();
  });

  it('filters by rating', async () => {
    const seen = useQueue([item]);
    const user = userEvent.setup();
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Overdue work orders by region');
    await user.click(screen.getByRole('combobox', { name: 'Rating' }));
    await user.click(screen.getByRole('option', { name: 'Helpful' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('rating')).toBe('up'));
  });

  it('resolves an item, which leaves the open list', async () => {
    useQueue([item]);
    let patched: unknown = null;
    server.use(
      http.patch('*/api/ontologies/:id/answer-feedback/:feedbackId', async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({ data: { ...item, reviewStatus: 'resolved' } });
      }),
    );
    const user = userEvent.setup();
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Overdue work orders by region');
    await user.click(screen.getAllByRole('button', { name: 'Resolve' })[0]);
    await waitFor(() => expect(patched).toEqual({ reviewStatus: 'resolved' }));
    expect(await screen.findByText('Nothing matches these filters')).toBeInTheDocument();
  });

  it('"Save as verified query" opens the verified-query dialog prefilled and saves through its endpoint', async () => {
    useQueue([item]);
    let created: unknown = null;
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', async ({ request }) => {
        created = await request.json();
        return HttpResponse.json({ data: { id: 'vq-1', ...(created as object) } }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Overdue work orders by region');
    await user.click(screen.getAllByRole('button', { name: /save as verified query/i })[0]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/question/i)).toHaveValue('Overdue work orders by region');
    expect(within(dialog).getByLabelText(/^sql/i)).toHaveValue('SELECT region, COUNT(*) FROM work_orders GROUP BY region');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(created).toEqual({
        question: 'Overdue work orders by region',
        sql: 'SELECT region, COUNT(*) FROM work_orders GROUP BY region',
        notes: null,
        sourceMessageId: 'm-1',
      }),
    );
  });

  // #1062: an answer takes one verified query
  it('offers no second save after a save, for every item of that answer, and keeps it for the others', async () => {
    useQueue([item, { ...item, id: 'fb-3', user: { id: 'u-3', displayName: 'Diego Herrera' } }, { ...item, id: 'fb-2', messageId: 'm-2', question: 'Assets by region' }]);
    server.use(http.post('*/api/ontologies/:id/verified-queries', () => HttpResponse.json({ data: { id: 'vq-1' } }, { status: 201 })));
    const user = userEvent.setup();
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Assets by region');
    const offers = () => screen.queryAllByRole('button', { name: /save as verified query/i }).length;
    const before = offers();
    await user.click(screen.getAllByRole('button', { name: /save as verified query/i })[0]);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Two of the three items are of the saved answer
    expect(offers()).toBe(before / 3);
    expect(offers()).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /save as verified query/i })[0]);
    expect(within(await screen.findByRole('dialog')).getByLabelText(/question/i)).toHaveValue('Assets by region');
  });

  it('says the API\'s sentence when the answer already has one, and offers the save no longer', async () => {
    useQueue([item]);
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', () =>
        HttpResponse.json({ code: 'ANSWER_ALREADY_VERIFIED', message: 'A verified query was already saved from this answer', details: { verifiedQueryId: 'vq-0' } }, { status: 409 }),
      ),
    );
    const user = userEvent.setup();
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Overdue work orders by region');
    await user.click(screen.getAllByRole('button', { name: /save as verified query/i })[0]);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A verified query was already saved from this answer');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /save as verified query/i })).not.toBeInTheDocument();
  });

  it('links the verified query to the answer it was opened from, also with an edited SQL (#1017)', async () => {
    useQueue([item, { ...item, id: 'fb-2', messageId: 'm-2', question: 'Assets by region' }]);
    const created: Array<Record<string, unknown>> = [];
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', async ({ request }) => {
        created.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ data: { id: `vq-${created.length}` } }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    render(<AnswerFeedbackReviewPanel ontologyId="ont-1" />);
    await screen.findAllByText('Assets by region');
    const save = async (index: number, sql?: string) => {
      await user.click(screen.getAllByRole('button', { name: /save as verified query/i })[index]);
      const dialog = await screen.findByRole('dialog');
      if (sql) {
        await user.clear(within(dialog).getByLabelText(/^sql/i));
        await user.type(within(dialog).getByLabelText(/^sql/i), sql);
      }
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    };
    await save(1, 'SELECT region FROM assets');
    await save(0);
    expect(created.map((c) => [c.question, c.sql, c.sourceMessageId])).toEqual([
      ['Assets by region', 'SELECT region FROM assets', 'm-2'],
      [item.question, item.sql, 'm-1'],
    ]);
  });
});
