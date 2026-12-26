import { describe, it, expect, vi } from 'vitest';
import { act, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { heldAnswer, stateChangesDuring } from '../../../__tests__/helpers/lateAnswer';
import { render } from '../../../__tests__/utils/test-utils';
import { VerifiedQueriesPanel } from '../VerifiedQueriesPanel';
import type { VerifiedQuery } from '../../../types';

const base: VerifiedQuery = {
  id: 'vq-1',
  ontologyId: 'ont-1',
  question: 'Revenue by region',
  sql: 'SELECT region, SUM(amount) FROM sales GROUP BY region',
  notes: 'Excludes test orders',
  sourceMessageId: null,
  createdByUserId: 'u1',
  status: 'active',
  lastValidatedAt: '2026-12-01T10:00:00Z',
  lastValidationError: null,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
};
const broken: VerifiedQuery = {
  ...base,
  id: 'vq-2',
  question: 'Orders by channel',
  sql: 'SELECT channel FROM orders',
  notes: null,
  status: 'disabled',
  lastValidationError: 'column "channel" does not exist',
};

function useList(items: VerifiedQuery[]) {
  server.use(http.get('*/api/ontologies/:id/verified-queries', () => HttpResponse.json({ data: { items, total: items.length } })));
}

describe('VerifiedQueriesPanel', () => {
  it('lists active and disabled queries with the validation error', async () => {
    useList([base, broken]);
    render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite={false} />);
    expect(await screen.findAllByText('Revenue by region')).not.toHaveLength(0);
    expect(screen.getAllByText('column "channel" does not exist').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Disabled').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Active').length).toBeGreaterThan(0);
  });

  it('offers no changes without ontologies:write', async () => {
    useList([base]);
    render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite={false} />);
    await screen.findAllByText('Revenue by region');
    expect(screen.queryByRole('button', { name: /add verified query/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete revenue by region/i })).not.toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    useList([]);
    render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite />);
    expect(await screen.findByText('No verified queries yet')).toBeInTheDocument();
  });

  it('adds a verified query', async () => {
    const user = userEvent.setup();
    useList([]);
    let posted: any = null;
    server.use(
      http.post('*/api/ontologies/:id/verified-queries', async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ data: { ...base, ...posted, id: 'vq-new' } }, { status: 201 });
      }),
    );
    const onNotify = vi.fn();
    render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite onNotify={onNotify} />);
    await screen.findByText('No verified queries yet');
    await user.click(screen.getAllByRole('button', { name: /add verified query/i })[0]);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^question/i), 'Active customers');
    await user.type(within(dialog).getByLabelText(/^sql/i), 'SELECT COUNT(*) FROM customers');
    await user.click(within(dialog).getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(posted).toEqual({ question: 'Active customers', sql: 'SELECT COUNT(*) FROM customers', notes: null }));
    expect(onNotify).toHaveBeenCalledWith('Verified query saved', 'success');
    expect((await screen.findAllByText('Active customers')).length).toBeGreaterThan(0);
  });

  it('validates now and reports a failure that disables the query', async () => {
    const user = userEvent.setup();
    useList([base]);
    server.use(
      http.post('*/api/ontologies/:id/verified-queries/:qid/validate', () =>
        HttpResponse.json({
          data: {
            validation: { ok: false, stage: 'dry_run', error: 'relation "sales" does not exist' },
            item: { ...base, status: 'disabled', lastValidationError: 'relation "sales" does not exist' },
          },
        }),
      ),
    );
    const onNotify = vi.fn();
    render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite onNotify={onNotify} />);
    await user.click((await screen.findAllByRole('button', { name: /validate revenue by region/i }))[0]);
    await waitFor(() =>
      expect(onNotify).toHaveBeenCalledWith('The query failed the dry run and was disabled: relation "sales" does not exist', 'error'),
    );
    expect(screen.getAllByText('Disabled').length).toBeGreaterThan(0);
  });

  it('deletes after confirmation', async () => {
    const user = userEvent.setup();
    useList([base]);
    let deleted = false;
    server.use(
      http.delete('*/api/ontologies/:id/verified-queries/:qid', () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite />);
    await user.click((await screen.findAllByRole('button', { name: /delete revenue by region/i }))[0]);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(deleted).toBe(true));
    expect(await screen.findByText('No verified queries yet')).toBeInTheDocument();
  });
});

describe('VerifiedQueriesPanel, a request that settles too late', () => {
  /** Each list request stays open until the test answers it, in any order. */
  function holdLists() {
    const open: Array<{ ontologyId: string; answer: (response: Response) => Promise<void> }> = [];
    server.use(
      http.get('*/api/ontologies/:id/verified-queries', ({ params }) => {
        const { held, answer } = heldAnswer();
        open.push({ ontologyId: String(params.id), answer: (response) => act(() => answer(response)) });
        return held;
      }),
    );
    return open;
  }
  const list = (...items: VerifiedQuery[]) => HttpResponse.json({ data: { items, total: items.length } });
  const refused = () => HttpResponse.json({ code: 'INTERNAL', message: 'The old list failed' }, { status: 500 });

  it('keeps the list of the new ontology when the old one answers last', async () => {
    const open = holdLists();
    const { rerender } = render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite={false} />);
    await waitFor(() => expect(open).toHaveLength(1));
    rerender(<VerifiedQueriesPanel ontologyId="ont-2" canWrite={false} />);
    await waitFor(() => expect(open.map((o) => o.ontologyId)).toEqual(['ont-1', 'ont-2']));

    await open[1].answer(list({ ...base, id: 'vq-9', ontologyId: 'ont-2', question: 'Invoices by month' }));
    expect(screen.getAllByText('Invoices by month').length).toBeGreaterThan(0);
    await open[0].answer(list(base));

    expect(screen.getAllByText('Invoices by month').length).toBeGreaterThan(0);
    expect(screen.queryByText('Revenue by region')).not.toBeInTheDocument();
  });

  it('shows no error of the old ontology over the list of the new one', async () => {
    const open = holdLists();
    const { rerender } = render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite={false} />);
    await waitFor(() => expect(open).toHaveLength(1));
    rerender(<VerifiedQueriesPanel ontologyId="ont-2" canWrite={false} />);
    await waitFor(() => expect(open).toHaveLength(2));

    await open[1].answer(list({ ...base, id: 'vq-9', ontologyId: 'ont-2', question: 'Invoices by month' }));
    await open[0].answer(refused());

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByText('Invoices by month').length).toBeGreaterThan(0);
  });

  it('keeps the newer list after a reload when the earlier read answers last', async () => {
    const open = holdLists();
    const { rerender } = render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite={false} reloadKey={0} />);
    await waitFor(() => expect(open).toHaveLength(1));
    rerender(<VerifiedQueriesPanel ontologyId="ont-1" canWrite={false} reloadKey={1} />);
    await waitFor(() => expect(open).toHaveLength(2));

    await open[1].answer(list({ ...base, status: 'disabled' }));
    await open[0].answer(list(base));

    expect(screen.getAllByText('Disabled').length).toBeGreaterThan(0);
    expect(screen.queryByText('Active')).not.toBeInTheDocument();
  });

  it.each([
    ['answers', () => list(base)],
    ['fails', refused],
  ])('changes no state when the request %s after the panel is gone', async (_name, response) => {
    const open = holdLists();
    const { unmount } = render(<VerifiedQueriesPanel ontologyId="ont-1" canWrite={false} />);
    await waitFor(() => expect(open).toHaveLength(1));
    unmount();

    expect(await stateChangesDuring(() => open[0].answer(response()))).toBe(0);
  });
});
