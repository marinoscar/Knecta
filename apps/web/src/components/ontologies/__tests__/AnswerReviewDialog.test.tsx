import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render } from '../../../__tests__/utils/test-utils';
import { AnswerFeedbackReviewPanel } from '../AnswerFeedbackReviewPanel';
import type { AnswerFeedbackQueueItem, AnswerReview, AnswerReviewPayload } from '../../../types';

const review: AnswerReview = {
  messageId: 'm-1',
  chatId: 'c-1',
  ontologyId: 'ont-1',
  rootCause: 'wrong_filter_or_date',
  expectedOutcome: 'answer',
  expectedDatasets: ['work_orders'],
  expectedConcepts: ['WorkOrder'],
  correctedSql: 'SELECT 1',
  correctedSqlCheckedAt: '2026-12-22T10:00:00Z',
  note: 'Leave out orders on hold',
  keepTraces: true,
  keepTracesSetAt: '2026-12-22T10:00:00Z',
  createdBy: { id: 'u-2', displayName: 'María López' },
  updatedBy: { id: 'u-3', displayName: 'Javier Castillo' },
  createdAt: '2026-12-22T10:00:00Z',
  updatedAt: '2026-12-22T11:00:00Z',
};

const item: AnswerFeedbackQueueItem = {
  id: 'fb-1',
  messageId: 'm-1',
  chatId: 'c-1',
  ontologyId: 'ont-1',
  question: 'Overdue work orders by region',
  sql: 'SELECT region FROM work_orders',
  canSaveVerified: { allowed: true, reason: null, sql: 'SELECT region FROM work_orders' },
  evidenceSummary: null,
  outcome: 'answer',
  user: { id: 'u-4', displayName: 'Lucía Fernández' },
  resolvedBy: null,
  resolvedAt: null,
  rating: 'down',
  reason: 'wrong_number',
  comment: null,
  reviewRequested: true,
  reviewStatus: 'open',
  messageCreatedAt: '2026-12-21T09:00:00Z',
  createdAt: '2026-12-21T10:00:00Z',
  updatedAt: '2026-12-21T10:00:00Z',
  review: null,
  tracesPurged: false,
};

const CONCEPTS = [
  { name: 'Asset', displayName: null },
  { name: 'WorkOrder', displayName: 'Work order' },
];

let puts: AnswerReviewPayload[];
let conceptQueries: URLSearchParams[];
/** Any call that would change the feedback status or create a verified query. */
let otherWrites: string[];

/** The queue with one item whose stored review is `stored`; PUT answers what was sent. */
function setup(stored: AnswerReview | null = null, patch: Partial<AnswerFeedbackQueueItem> = {}) {
  puts = [];
  conceptQueries = [];
  otherWrites = [];
  server.use(
    http.get('*/api/ontologies/:id/answer-feedback', () =>
      HttpResponse.json({ data: { items: [{ ...item, review: stored, ...patch }], total: 1, page: 1, pageSize: 20, totalPages: 1 } }),
    ),
    http.get('*/api/ontologies/:id/answer-reviews/:messageId', () =>
      stored ? HttpResponse.json({ data: stored }) : HttpResponse.json({ message: 'No review' }, { status: 404 }),
    ),
    http.put('*/api/ontologies/:id/answer-reviews/:messageId', async ({ request }) => {
      const body = (await request.json()) as AnswerReviewPayload;
      puts.push(body);
      return HttpResponse.json({ data: { ...review, ...body } });
    }),
    http.get('*/api/ontologies/:id/graph/overview', () =>
      HttpResponse.json({
        data: {
          ontologyId: 'o1',
          datasets: [
            { name: 'work_orders', label: 'Work orders', fieldCount: 1 },
            { name: 'permits', label: 'Permits', fieldCount: 0 },
          ],
          relationships: [],
          metrics: [],
          totals: { datasets: 2, fields: 1, relationships: 0, metrics: 0 },
          truncated: false,
        },
      }),
    ),
    http.get('*/api/ontologies/:id/business/concepts', ({ request }) => {
      const q = new URL(request.url).searchParams;
      conceptQueries.push(q);
      const text = (q.get('q') ?? '').toLowerCase();
      const items = CONCEPTS.filter((c) => (c.displayName ?? c.name).toLowerCase().includes(text));
      return HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 50, totalPages: 1 } });
    }),
    http.get('*/api/ontologies/:id/business/attributes', ({ request }) => {
      const asked = new URL(request.url).searchParams.getAll('concept');
      return HttpResponse.json({
        data: { items: asked.filter((n) => CONCEPTS.some((c) => c.name === n)).map((concept) => ({ concept, total: 0, attributes: [] })), layerVersion: 1 },
      });
    }),
    http.patch('*/api/ontologies/:id/answer-feedback/:feedbackId', ({ request }) => {
      otherWrites.push(request.url);
      return HttpResponse.json({ data: item });
    }),
    http.post('*/api/ontologies/:id/verified-queries', ({ request }) => {
      otherWrites.push(request.url);
      return HttpResponse.json({ data: {} });
    }),
  );
  const onNotify = vi.fn();
  render(<AnswerFeedbackReviewPanel ontologyId="ont-1" onNotify={onNotify} />);
  return { user: userEvent.setup(), onNotify };
}

async function open(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog');
}
const openNew = (user: ReturnType<typeof userEvent.setup>) => open(user, /record the correct answer/i);
const openEdit = (user: ReturnType<typeof userEvent.setup>) => open(user, /edit review/i);

async function chooseCause(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: RegExp) {
  await user.click(within(dialog).getByRole('combobox', { name: /what went wrong/i }));
  await user.click(await screen.findByRole('option', { name }));
}

describe('Answer review (DIAG2.3)', () => {
  beforeEach(() => {
    puts = [];
  });

  it('records a review with every field and shows it on the item, leaving the status alone', async () => {
    const { user, onNotify } = setup();
    const dialog = await openNew(user);
    expect(within(dialog).getByText('Overdue work orders by region')).toBeInTheDocument();
    expect(within(dialog).getByText(/does not change the status of the feedback and does not create a verified query/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/leave it out/i)).toBeInTheDocument();

    await chooseCause(user, dialog, /^wrong filter or dates/i);
    await user.click(within(dialog).getByRole('combobox', { name: /should have done/i }));
    await user.click(await screen.findByRole('option', { name: 'Answer the question' }));
    await user.click(within(dialog).getByRole('button', { name: /start from the sql/i }));
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: ' Exclude permits on hold ' } });
    const keep = within(dialog).getByRole('checkbox', { name: /keep the ai traces/i });
    expect(keep).not.toBeChecked();
    expect(keep).toHaveAccessibleDescription(/can hold data values.*deleted after the retention period/i);
    await user.click(keep);
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(puts).toEqual([
      {
        rootCause: 'wrong_filter_or_date',
        expectedOutcome: 'answer',
        expectedDatasets: [],
        expectedConcepts: [],
        correctedSql: 'SELECT region FROM work_orders',
        note: 'Exclude permits on hold',
        keepTraces: true,
      },
    ]);
    const saved = screen.getByRole('group', { name: 'Recorded review' });
    expect(within(saved).getByText('Wrong filter or dates')).toBeInTheDocument();
    expect(within(saved).getByText('Traces kept')).toBeInTheDocument();
    expect(within(saved).getByText('Expected: answer the question')).toBeInTheDocument();
    expect(within(saved).getByText(/by Javier Castillo/)).toBeInTheDocument();
    expect(onNotify).toHaveBeenCalledWith('Review saved', 'success');
    expect(otherWrites).toEqual([]);
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeInTheDocument();
  });

  it('finds datasets and concepts by typing, a page of concepts at a time', async () => {
    const { user } = setup({ ...review, expectedDatasets: [], expectedConcepts: [] });
    const dialog = await openEdit(user);
    const datasets = within(dialog).getByRole('combobox', { name: /datasets/i });
    await user.click(datasets);
    fireEvent.change(datasets, { target: { value: 'perm' } });
    fireEvent.click(await screen.findByRole('option', { name: /permits/i }));
    expect(within(dialog).getByRole('button', { name: /^Permits/ })).toBeInTheDocument();
    const concepts = within(dialog).getByRole('combobox', { name: /concepts/i });
    await user.click(concepts);
    fireEvent.change(concepts, { target: { value: 'work' } });
    await waitFor(() => expect(conceptQueries.map((q) => q.get('q'))).toContain('work'));
    fireEvent.click(await screen.findByRole('option', { name: /work order/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save review' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ expectedDatasets: ['permits'], expectedConcepts: ['WorkOrder'] });
    expect(await screen.findByText('Expected data: permits')).toBeInTheDocument();
    // The search endpoint, never the whole layer.
    expect(conceptQueries.every((q) => Number(q.get('pageSize')) <= 50)).toBe(true);
  });

  it('asks for a cause before it sends anything', async () => {
    const { user } = setup();
    const dialog = await openNew(user);
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    expect(within(dialog).getByText('Choose what went wrong.')).toBeInTheDocument();
    expect(within(dialog).getByRole('combobox', { name: /what went wrong/i })).toHaveFocus();
    expect(puts).toEqual([]);
  });

  it('sends the unchanged fields too when one is edited', async () => {
    const { user } = setup(review);
    const dialog = await openEdit(user);
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'New note' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      rootCause: 'wrong_filter_or_date',
      expectedOutcome: 'answer',
      expectedDatasets: ['work_orders'],
      expectedConcepts: ['WorkOrder'],
      correctedSql: 'SELECT 1',
      note: 'New note',
      keepTraces: true,
    });
  });

  it('starts from the latest review, not from the one in the loaded list', async () => {
    const { user } = setup(review, { review: { ...review, note: 'Old note' } });
    const dialog = await openEdit(user);
    expect(within(dialog).getByLabelText('Note')).toHaveValue('Leave out orders on hold');
  });

  it('clears fields explicitly', async () => {
    const { user } = setup(review);
    const dialog = await openEdit(user);
    await user.click(within(dialog).getByRole('combobox', { name: /should have done/i }));
    await user.click(await screen.findByRole('option', { name: 'Not specified' }));
    await user.click(within(dialog).getByRole('combobox', { name: /datasets/i }));
    await user.keyboard('{Backspace}');
    await user.click(within(dialog).getByRole('combobox', { name: /concepts/i }));
    await user.keyboard('{Backspace}');
    await user.clear(within(dialog).getByLabelText('Corrected SQL'));
    await user.clear(within(dialog).getByLabelText('Note'));
    await user.click(within(dialog).getByRole('checkbox', { name: /keep the ai traces/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      rootCause: 'wrong_filter_or_date',
      expectedOutcome: null,
      expectedDatasets: [],
      expectedConcepts: [],
      correctedSql: null,
      note: null,
      keepTraces: false,
    });
  });

  it('removes a review after a confirmation that names the kept traces', async () => {
    const { user, onNotify } = setup(review);
    let removed = 0;
    server.use(
      http.delete('*/api/ontologies/:id/answer-reviews/:messageId', () => {
        removed += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const dialog = await openEdit(user);
    await user.click(within(dialog).getByRole('button', { name: 'Remove review' }));
    let ask = await screen.findByRole('dialog', { name: 'Remove this review?' });
    expect(within(ask).getByText(/traces kept for this answer will then follow normal deletion/i)).toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(removed).toBe(0);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Remove this review?' })).not.toBeInTheDocument());
    await user.click(within(dialog).getByRole('button', { name: 'Remove review' }));
    ask = await screen.findByRole('dialog', { name: 'Remove this review?' });
    await user.click(within(ask).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith('Review removed', 'success'));
    expect(removed).toBe(1);
    expect(screen.queryByRole('group', { name: 'Recorded review', hidden: true })).not.toBeInTheDocument();
  });

  it('puts the problems of a 422 next to their fields and keeps the input', async () => {
    const { user } = setup(review);
    server.use(
      http.put('*/api/ontologies/:id/answer-reviews/:messageId', () =>
        HttpResponse.json(
          {
            code: 'REVIEW_INVALID',
            message: 'The review is not valid',
            details: {
              problems: [
                { field: 'expectedDatasets', code: 'UNKNOWN_DATASET', value: 'work_orders' },
                { field: 'expectedConcepts', code: 'UNKNOWN_CONCEPT', value: 'WorkOrder' },
                { field: 'correctedSql', code: 'SQL_CHECK_FAILED', message: 'column "regoin" does not exist' },
              ],
            },
          },
          { status: 422 },
        ),
      ),
    );
    const dialog = await openEdit(user);
    fireEvent.change(within(dialog).getByLabelText('Corrected SQL'), { target: { value: 'SELECT regoin FROM work_orders' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    const sql = within(dialog).getByLabelText('Corrected SQL');
    await waitFor(() => expect(sql).toHaveAccessibleDescription(/dry run on the warehouse failed: column "regoin" does not exist/i));
    expect(sql).toHaveValue('SELECT regoin FROM work_orders');
    expect(sql).toBeInvalid();
    const datasets = within(dialog).getByRole('combobox', { name: /datasets/i });
    expect(datasets).toHaveAccessibleDescription(/not a dataset of this ontology: “work_orders”/i);
    expect(datasets).toHaveFocus();
    expect(within(dialog).getByRole('combobox', { name: /concepts/i })).toHaveAccessibleDescription(/not a concept of this ontology: “WorkOrder”/i);
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    // Editing the field clears its message only.
    fireEvent.change(sql, { target: { value: 'SELECT region FROM work_orders' } });
    expect(sql).not.toBeInvalid();
    expect(datasets).toBeInvalid();
  });

  it('shows a refused permission as a banner and keeps the input', async () => {
    const { user } = setup();
    server.use(
      http.put('*/api/ontologies/:id/answer-reviews/:messageId', () => HttpResponse.json({ code: 'FORBIDDEN', message: 'Insufficient permissions' }, { status: 403 })),
    );
    const dialog = await openNew(user);
    await chooseCause(user, dialog, /^something else/i);
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'My note' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Insufficient permissions');
    expect(within(dialog).getByLabelText('Note')).toHaveValue('My note');
  });

  it('does not open the form when the review cannot be read', async () => {
    const { user, onNotify } = setup(review);
    server.use(http.get('*/api/ontologies/:id/answer-reviews/:messageId', () => HttpResponse.json({ message: 'Insufficient permissions' }, { status: 403 })));
    await user.click(await screen.findByRole('button', { name: /edit review/i }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith('Insufficient permissions', 'error'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cannot switch on keeping traces that were already deleted', async () => {
    const { user } = setup(null, { tracesPurged: true });
    const dialog = await openNew(user);
    const keep = within(dialog).getByRole('checkbox', { name: /keep the ai traces/i });
    expect(keep).toBeDisabled();
    expect(keep).toHaveAccessibleDescription(/already deleted/i);
  });

  it('keeps stored names that no longer exist, marked and removable', async () => {
    const { user } = setup({ ...review, expectedDatasets: ['work_orders', 'old_orders'], expectedConcepts: ['OldConcept'] });
    const dialog = await openEdit(user);
    const datasets = within(dialog).getByRole('combobox', { name: /datasets/i });
    await waitFor(() => expect(datasets).toHaveAccessibleDescription(/no longer in this ontology: old_orders/i));
    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: /concepts/i })).toHaveAccessibleDescription(/no longer in this ontology: OldConcept/i),
    );
    const chip = within(dialog).getByRole('button', { name: /^old_orders, not a dataset/i });
    fireEvent.click(within(chip).getByTestId('CancelIcon'));
    expect(within(dialog).queryByRole('button', { name: /^old_orders/i })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].expectedDatasets).toEqual(['work_orders']);
    expect(puts[0].expectedConcepts).toEqual(['OldConcept']);
  });

  it('offers no more names once 20 are chosen', async () => {
    const { user } = setup({ ...review, expectedDatasets: Array.from({ length: 20 }, (_, i) => `d_${i}`) });
    const dialog = await openEdit(user);
    const datasets = within(dialog).getByRole('combobox', { name: /datasets/i });
    expect(datasets).toHaveAccessibleDescription(/20 is the most you can choose/i);
    await user.click(datasets);
    expect(await screen.findByRole('option', { name: /permits/i })).toHaveAttribute('aria-disabled', 'true');
  });

  it('asks before an accidental close loses input, and closes at once without changes', async () => {
    const { user } = setup();
    let dialog = await openNew(user);
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'Half a note' } });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    const ask = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    await user.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).not.toBeInTheDocument());
    expect(within(dialog).getByLabelText('Note')).toHaveValue('Half a note');
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: '' } });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    dialog = await openNew(user);
    expect(within(dialog).getByLabelText('Note')).toHaveValue('');
  });
});
