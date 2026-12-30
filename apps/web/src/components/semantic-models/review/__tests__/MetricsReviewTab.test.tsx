import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { MetricsReviewTab } from '../MetricsReviewTab';
import type { ElementCounts, ModelElement } from '../../../../services/semanticModelElements';

const MODEL = 'model-1';
const VERSION = 7;

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const DOCUMENT = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'retail_sales',
      datasets: [{ name: 'orders', source: 'db.orders', fields: [], metrics: [{ name: 'sum_store_id', expression: expr('SUM(orders.store_id)') }] }],
      metrics: [
        {
          name: 'total_revenue',
          expression: expr('SUM(orders.amount)'),
          ai_context: { synonyms: ['sales'], examples: ['What was revenue last quarter?'] },
        },
      ],
    },
  ],
};

const CHECK_IDS = ['parses', 'columns_exist', 'join_path', 'not_key', 'not_code', 'not_plain_aggregate', 'not_duplicate', 'dry_run'];
/** The check record check_metrics writes: every check passed but the ones given. */
function checks(over: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(CHECK_IDS.map((c) => [c, over[c] ?? 'passed']));
}

function metric(over: Partial<ModelElement>): ModelElement {
  return {
    id: 'm-x',
    kind: 'metric',
    key: 'x',
    name: 'x',
    dataset: null,
    summary: {},
    origin: 'generated',
    reviewStatus: 'needs_review',
    checkStatus: 'passed',
    reasonCode: null,
    evidence: {},
    inModel: true,
    editedByUser: false,
    decidedByUserId: null,
    decidedAt: null,
    runId: 'run-1',
    updatedAt: '2026-12-20T10:00:00Z',
    ...over,
  };
}

const revenue = metric({
  id: 'm-1',
  key: 'total_revenue',
  name: 'total_revenue',
  summary: { expression: 'SUM(orders.amount)', question: 'What was revenue last quarter?', synonyms: ['sales'] },
  evidence: { checks: checks(), datasetsUsed: ['orders'], dryRun: { outcome: 'passed', rows: 1, ms: 42 } },
});
const sumStoreId = metric({
  id: 'm-2',
  key: 'orders::sum_store_id',
  name: 'sum_store_id',
  dataset: 'orders',
  summary: { expression: 'SUM(orders.store_id)', synonyms: [] },
  reviewStatus: 'rejected',
  checkStatus: 'failed',
  reasonCode: 'aggregates_key',
  inModel: false,
  evidence: {
    checks: checks({ not_key: 'failed', dry_run: 'not_run' }),
    datasetsUsed: ['orders'],
    field: 'orders.store_id',
    basis: 'foreign_key',
  },
});
const ALL = [revenue, sumStoreId];

const COUNTS: ElementCounts = { total: 2, needs_review: 1, accepted: 0, rejected: 1, checks: { passed: 1, failed: 1, inconclusive: 0, not_checked: 0 } };

let listCalls: URLSearchParams[] = [];

function serveList(items: ModelElement[] = ALL, waitingPassed = 1) {
  listCalls = [];
  server.use(
    http.get('*/api/semantic-models/:id/elements', ({ request }) => {
      const params = new URL(request.url).searchParams;
      listCalls.push(params);
      let rows = items;
      if (params.get('status')) rows = rows.filter((r) => r.reviewStatus === params.get('status'));
      if (params.get('check')) rows = rows.filter((r) => r.checkStatus === params.get('check'));
      const q = params.get('q');
      if (q) rows = rows.filter((r) => r.key.includes(q) || (r.summary.question ?? '').toLowerCase().includes(q.toLowerCase()));
      // The count request of "Accept all that passed"
      if (params.get('status') === 'needs_review' && params.get('check') === 'passed' && params.get('pageSize') === '1') {
        return HttpResponse.json({ data: { items: [], total: waitingPassed, page: 1, pageSize: 1, totalPages: waitingPassed, modelVersion: VERSION } });
      }
      return HttpResponse.json({ data: { items: rows, total: rows.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: VERSION } });
    }),
  );
}

function renderTab(props: Partial<React.ComponentProps<typeof MetricsReviewTab>> = {}) {
  const onChanged = vi.fn();
  const onReload = vi.fn();
  render(
    <MetricsReviewTab
      modelId={MODEL}
      document={DOCUMENT}
      modelVersion={VERSION}
      counts={COUNTS}
      canWrite
      onChanged={onChanged}
      onReload={onReload}
      {...props}
    />,
  );
  return { onChanged, onReload };
}

const table = () => screen.getByRole('table', { name: 'Metrics' });

describe('MetricsReviewTab', () => {
  beforeEach(() => serveList());

  it('lists metrics of every scope with question, evidence and status, and asks for one page of metrics', async () => {
    renderTab();
    expect(await screen.findByText('What was revenue last quarter?')).toBeInTheDocument();
    const rows = within(table()).getAllByRole('row');
    expect(rows).toHaveLength(3); // header + 2
    expect(within(rows[1]).getByText('Model metric')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Passed 8 of 8 checks. Dry run returned one value.')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Needs review')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Dataset metric · orders')).toBeInTheDocument();
    expect(within(rows[2]).getByText('No business question given')).toBeInTheDocument();
    expect(within(rows[2]).getByText('It sums or averages orders.store_id, a key (a foreign key). The result has no meaning.')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Rejected by checks')).toBeInTheDocument();
    expect(listCalls[0].get('kind')).toBe('metric');
    expect(listCalls[0].get('pageSize')).toBe('50');
  });

  it('shows live counts on the filters and asks the API for the chosen one', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByText('What was revenue last quarter?');
    expect(screen.getByRole('button', { name: 'All · 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Needs review · 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accepted · 0' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rejected by checks · 1' }));
    await waitFor(() => expect(listCalls.at(-1)!.get('check')).toBe('failed'));
    await waitFor(() => expect(screen.queryByText('What was revenue last quarter?')).not.toBeInTheDocument());
    expect(within(table()).getByText('sum_store_id')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Accepted · 0' }));
    expect(await screen.findByText('No metrics match')).toBeInTheDocument();
    expect(listCalls.at(-1)!.get('status')).toBe('accepted');
  });

  it('searches by name or question through the API', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByText('What was revenue last quarter?');
    await user.type(screen.getByRole('searchbox', { name: /search metrics/i }), 'quarter');
    await waitFor(() => expect(listCalls.at(-1)!.get('q')).toBe('quarter'));
    await waitFor(() => expect(within(table()).queryByText('sum_store_id')).not.toBeInTheDocument());
  });

  it('opens the panel of a metric: expression, question, dry run, checks, reason and synonyms', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByText('sum_store_id'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByRole('heading', { name: 'sum_store_id' })).toBeInTheDocument();
    expect(within(panel).getByText('SUM(orders.store_id)')).toBeInTheDocument();
    expect(within(panel).getByText('No business question given')).toBeInTheDocument();
    // The dry run did not run (an earlier check failed): never a value, never passed
    expect(within(panel).getByText('Not run')).toBeInTheDocument();
    const checks = within(panel).getByRole('list', { name: 'Checks' });
    const items = within(checks).getAllByRole('listitem');
    const KEY = 'It sums or averages orders.store_id, a key (a foreign key). The result has no meaning.';
    expect(items.map((i) => i.textContent)).toEqual([
      'Formula parsesPassed',
      'Columns existPassed',
      'Join path declaredPassed',
      `Not a sum or average of a key${KEY}Failed`,
      'Not a sum or average of a codePassed',
      'Not a plain aggregate of one columnPassed',
      'Not a duplicatePassed',
      'Dry run on the warehouseNot checked',
    ]);
    expect(within(panel).getByRole('note')).toHaveTextContent(KEY);
    expect(within(panel).getByText('None')).toBeInTheDocument();
    // Rejected and out of the model: Accept, no Reject, Edit and View YAML disabled
    expect(within(panel).getByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(within(panel).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'View YAML' })).toBeDisabled();

    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('accepts one metric with If-Match and reports the change', async () => {
    const user = userEvent.setup();
    let sent: { body: unknown; ifMatch: string | null } | null = null;
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request, params }) => {
        sent = { body: await request.json(), ifMatch: request.headers.get('if-match') };
        return HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 1, keys: [params.elementId] } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('total_revenue'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByText('Returned one value in 42 ms')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(sent).toEqual({ body: { reviewStatus: 'accepted' }, ifMatch: '"7"' }));
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('total_revenue accepted')).toBeInTheDocument();
  });

  it('asks before "Accept all that passed" with the count from the API, and sends nothing on Cancel', async () => {
    const user = userEvent.setup();
    serveList(ALL, 4);
    let bulk: { body: unknown; ifMatch: string | null } | null = null;
    server.use(
      http.post('*/api/semantic-models/:id/elements/bulk', async ({ request }) => {
        bulk = { body: await request.json(), ifMatch: request.headers.get('if-match') };
        return HttpResponse.json({ data: { changed: 4, modelVersion: VERSION + 1, keys: [] } });
      }),
    );
    const { onChanged } = renderTab();
    await screen.findByText('total_revenue');

    await user.click(screen.getByRole('button', { name: 'Accept all that passed' }));
    let dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Accept 4 metrics that passed every check');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bulk).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Accept all that passed' }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Accept 4' }));
    await waitFor(() =>
      expect(bulk).toEqual({ body: { action: 'accept', kind: 'metric', filter: { status: 'needs_review' } }, ifMatch: '"7"' }),
    );
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('4 metrics accepted')).toBeInTheDocument();
  });

  it('asks before "Delete rejected" with the count, then deletes the rejected metrics', async () => {
    const user = userEvent.setup();
    let bulk: unknown = null;
    server.use(
      http.post('*/api/semantic-models/:id/elements/bulk', async ({ request }) => {
        bulk = await request.json();
        return HttpResponse.json({ data: { deleted: 1, modelVersion: VERSION + 1, keys: ['orders::sum_store_id'] } });
      }),
    );
    renderTab();
    await screen.findByText('total_revenue');
    await user.click(screen.getByRole('button', { name: 'Delete rejected' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Delete 1 rejected metric for good?');
    await user.click(within(dialog).getByRole('button', { name: 'Delete 1' }));
    await waitFor(() => expect(bulk).toEqual({ action: 'delete_rejected', kind: 'metric' }));
    expect(await screen.findByText('1 rejected metric deleted')).toBeInTheDocument();
  });

  it('hides every write control without semantic_models:write', async () => {
    const user = userEvent.setup();
    renderTab({ canWrite: false });
    await user.click(await screen.findByText('total_revenue'));
    const panel = await screen.findByRole('complementary');
    expect(screen.queryByRole('button', { name: 'Accept all that passed' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete rejected' })).not.toBeInTheDocument();
    for (const name of ['Accept', 'Reject', 'Edit']) {
      expect(within(panel).queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(within(panel).getByRole('button', { name: 'View YAML' })).toBeEnabled();
  });

  it('says the model changed and offers Reload on a stale version (409)', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', () =>
        HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'The semantic model changed since you loaded it; reload and try again' }, { status: 409 }),
      ),
    );
    const { onReload, onChanged } = renderTab();
    await user.click(await screen.findByText('total_revenue'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Reject' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model since you opened it');
    expect(onChanged).not.toHaveBeenCalled();
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
  });

  it('names the elements that use a metric when a rejection is refused', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', () =>
        HttpResponse.json(
          { code: 'ELEMENT_REFERENCED', message: 'Other elements of the model use this element', details: { conflicts: [{ key: 'total_revenue', reason: 'referenced', keys: ['margin'] }] } },
          { status: 409 },
        ),
      ),
    );
    renderTab();
    await user.click(await screen.findByText('total_revenue'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('total_revenue (used by margin)');
  });

  it('reopens a rejected metric with If-Match; no Reopen while it waits for review or without write permission (SMS.7)', async () => {
    const user = userEvent.setup();
    let sent: { url: string; body: unknown; ifMatch: string | null } | null = null;
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request, params }) => {
        sent = { url: String(params.elementId), body: await request.json(), ifMatch: request.headers.get('if-match') };
        return HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 1, keys: ['orders::sum_store_id'] } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('total_revenue'));
    expect(within(await screen.findByRole('complementary')).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();

    await user.click(screen.getByText('sum_store_id'));
    const panel = await screen.findByRole('complementary');
    await waitFor(() => expect(within(panel).getByRole('heading', { name: 'sum_store_id' })).toBeInTheDocument());
    await user.click(within(panel).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(sent).toEqual({ url: 'm-2', body: { reviewStatus: 'needs_review' }, ifMatch: '"7"' }));
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('sum_store_id reopened for review')).toBeInTheDocument();
  });

  it('hides Reopen without semantic_models:write', async () => {
    const user = userEvent.setup();
    renderTab({ canWrite: false });
    await user.click(await screen.findByText('sum_store_id'));
    expect(within(await screen.findByRole('complementary')).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
  });

  it('says the model changed and offers Reload when a reopen is stale (409)', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', () =>
        HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 }),
      ),
    );
    const { onReload, onChanged } = renderTab();
    await user.click(await screen.findByText('sum_store_id'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Reopen' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model since you opened it');
    expect(onChanged).not.toHaveBeenCalled();
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
  });

  it('edits a metric through the element API with If-Match, lists the problems of a 422, then checks it again', async () => {
    const user = userEvent.setup();
    const sent: { body: any; ifMatch: string | null }[] = [];
    const rechecks: (string | null)[] = [];
    let answer422 = true;
    server.use(
      http.put('*/api/semantic-models/:id/elements/m-1', async ({ request }) => {
        sent.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
        if (answer422) {
          return HttpResponse.json(
            { code: 'ELEMENT_INVALID', message: 'The metric does not match', details: { problems: [{ pointer: '/name', message: 'must match pattern' }] } },
            { status: 422 },
          );
        }
        return HttpResponse.json({ data: { modelVersion: VERSION + 1, element: revenue } });
      }),
      http.post('*/api/semantic-models/:id/elements/m-1/recheck', ({ request }) => {
        rechecks.push(request.headers.get('if-match'));
        return HttpResponse.json({ data: { modelVersion: VERSION + 2, element: revenue } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('total_revenue'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit total_revenue' });
    const question = within(dialog).getByLabelText('Business question');
    expect(question).toHaveValue('What was revenue last quarter?');
    await user.clear(question);
    await user.type(question, 'What did we sell?');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect((await within(dialog).findAllByText(/must match pattern/)).length).toBeGreaterThan(0);
    expect(sent[0].ifMatch).toBe('"7"');
    expect(sent[0].body.fragment.ai_context).toEqual({ synonyms: ['sales'], examples: ['What did we sell?'] });
    expect(onChanged).not.toHaveBeenCalled();

    // The draft waits for a change before it can be sent again
    answer422 = false;
    await user.type(question, ' And when?');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(rechecks).toEqual(['"8"']);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the YAML of a metric read-only to a reader', async () => {
    const user = userEvent.setup();
    renderTab({ canWrite: false });
    await user.click(await screen.findByText('total_revenue'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'View YAML' }));
    const dialog = await screen.findByRole('dialog', { name: 'total_revenue' });
    await waitFor(() => expect(dialog).toHaveTextContent('SUM(orders.amount)'));
    expect(within(dialog).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('on a phone lists cards and opens the panel full screen', async () => {
    const restore = mockViewportWidth(390);
    try {
      const user = userEvent.setup();
      renderTab();
      await user.click(await screen.findByRole('button', { name: 'Open sum_store_id' }));
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      const drawer = await screen.findByRole('presentation');
      expect(within(drawer).getByRole('heading', { name: 'sum_store_id' })).toBeInTheDocument();
      await user.click(within(drawer).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'sum_store_id' })).not.toBeInTheDocument());
    } finally {
      restore();
    }
  });

  describe('metrics that do not run on the data source (#563)', () => {
    const REASON = 'This formula does not run on the data source, so it cannot be used. Check it again, or regenerate its dataset.';
    const BROKEN = 'COUNT(*) FILTER (WHERE orders.amount > 0)';
    const broken = metric({
      id: 'm-3',
      key: 'paid_orders',
      name: 'paid_orders',
      summary: { expression: BROKEN },
      reviewStatus: 'rejected',
      checkStatus: 'failed',
      reasonCode: 'dry_run_failed',
      inModel: false,
      evidence: { checks: checks({ dry_run: 'failed' }), dryRun: { outcome: 'failed', reason: 'query_failed' } },
    });
    const fixed = metric({
      ...broken,
      summary: { expression: 'COUNT(CASE WHEN orders.amount > 0 THEN 1 END)' },
      checkStatus: 'passed',
      reasonCode: null,
      evidence: { checks: checks(), dryRun: { outcome: 'passed', rows: 1, ms: 12 }, repaired: true },
    });

    async function openPanel(user: ReturnType<typeof userEvent.setup>, name = 'paid_orders') {
      await user.click(await screen.findByText(name));
      return screen.findByRole('complementary');
    }

    it('disables Accept and Reopen of a rejected one, with the reason in the panel', async () => {
      const user = userEvent.setup();
      serveList([broken]);
      renderTab();
      const panel = await openPanel(user);
      expect(within(panel).getByRole('note', { name: 'This metric does not run' })).toHaveTextContent(REASON);
      for (const name of ['Accept', 'Reopen']) {
        const button = within(panel).getByRole('button', { name });
        expect(button).toBeDisabled();
        expect(button).toHaveAccessibleDescription(expect.stringContaining(REASON));
      }
      expect(within(panel).getByRole('button', { name: 'Check again' })).toBeEnabled();
    });

    it('warns about an accepted one that is in the model; Reject and Reopen stay available', async () => {
      const user = userEvent.setup();
      serveList([{ ...broken, reviewStatus: 'accepted', inModel: true }]);
      renderTab();
      const panel = await openPanel(user);
      const note = within(panel).getByRole('note', { name: 'This metric does not run' });
      expect(note).toHaveTextContent('it is in the model');
      expect(note).toHaveTextContent('Edit it and check it again, or reject it.');
      expect(within(panel).getByRole('button', { name: 'Edit' })).toBeEnabled();
      expect(note).toHaveTextContent('Check again also converts syntax the data source does not support');
      for (const name of ['Reject', 'Reopen', 'Check again']) expect(within(panel).getByRole('button', { name })).toBeEnabled();
    });

    it('checks again with If-Match, shows progress, then updates the panel, the list and the model', async () => {
      const user = userEvent.setup();
      serveList([broken]);
      let ifMatch: string | null = null;
      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      server.use(
        http.post('*/api/semantic-models/:id/elements/:elementId/recheck', async ({ request, params }) => {
          expect(params.elementId).toBe('m-3');
          ifMatch = request.headers.get('if-match');
          await gate;
          serveList([fixed]);
          return HttpResponse.json({ data: { element: fixed, modelVersion: VERSION + 1 } });
        }),
      );
      const { onChanged } = renderTab();
      const panel = await openPanel(user);
      await user.click(within(panel).getByRole('button', { name: 'Check again' }));
      expect(await within(panel).findByRole('button', { name: 'Checking…' })).toBeDisabled();
      expect(onChanged).not.toHaveBeenCalled();
      release();

      expect(await screen.findByText('paid_orders passed its checks and runs on the data source. Formula corrected for the data source.')).toBeInTheDocument();
      expect(ifMatch).toBe('"7"');
      expect(within(panel).getByText('COUNT(CASE WHEN orders.amount > 0 THEN 1 END)')).toBeInTheDocument();
      expect(within(panel).queryByRole('note')).not.toBeInTheDocument();
      expect(within(panel).getByRole('button', { name: 'Accept' })).toBeEnabled();
      expect(within(table()).getByText('Passed 8 of 8 checks. Dry run returned one value. Formula corrected for the data source.')).toBeInTheDocument();
      expect(onChanged).toHaveBeenCalled();
    });

    it.each([
      ['still fails', broken, 'paid_orders still does not run on the data source.'],
      [
        'could not run',
        { ...broken, checkStatus: 'inconclusive' as const, reasonCode: 'dry_run_unavailable', evidence: {} },
        'The check of paid_orders could not run. No warehouse connection was available for the dry run, so the result was not checked.',
      ],
      [
        'could not run its dry run and the earlier failure stands',
        { ...broken, evidence: { checks: checks({ dry_run: 'inconclusive' }), dryRun: { outcome: 'inconclusive', reason: 'dry_run_disabled' }, earlierDryRunFailed: true } },
        'The check of paid_orders could not run now. The dry run is switched off, so the result was not checked. Its earlier dry run failed, so it still cannot be used.',
      ],
      [
        'could not run for a reason that was not recorded',
        { ...broken, evidence: { earlierDryRunFailed: true } },
        'The check of paid_orders could not run now. Its earlier dry run failed, so it still cannot be used.',
      ],
      [
        'failed before the dry run and the earlier failure stands',
        { ...broken, evidence: { checks: checks({ columns_exist: 'failed', dry_run: 'not_run' }), missingColumns: ['orders.amt'], earlierDryRunFailed: true } },
        'paid_orders did not pass. A column it names does not exist: orders.amt. Its earlier dry run failed, so it still cannot be used.',
      ],
    ])('says when the check %s', async (_name, after, text) => {
      const user = userEvent.setup();
      serveList([broken]);
      server.use(http.post('*/api/semantic-models/:id/elements/:elementId/recheck', () => HttpResponse.json({ data: { element: after, modelVersion: VERSION } })));
      renderTab();
      const panel = await openPanel(user);
      await user.click(within(panel).getByRole('button', { name: 'Check again' }));
      expect(await screen.findByText(text)).toBeInTheDocument();
      // Blocked while the row still says the formula does not run
      if (after.reasonCode === 'dry_run_failed') expect(within(panel).getByRole('button', { name: 'Accept' })).toBeDisabled();
    });

    it('offers no Check again without semantic_models:write', async () => {
      const user = userEvent.setup();
      serveList([broken]);
      renderTab({ canWrite: false });
      const panel = await openPanel(user);
      expect(within(panel).queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
      expect(within(panel).queryByRole('note', { name: 'This metric does not run' })).not.toBeInTheDocument();
    });

    const refuse = (keys: string[]) => () =>
      HttpResponse.json({ code: 'METRIC_DOES_NOT_RUN', message: 'refused', details: { keys } }, { status: 409 });

    it('says why the API refused to accept one metric', async () => {
      const user = userEvent.setup();
      server.use(http.patch('*/api/semantic-models/:id/elements/:elementId', refuse(['total_revenue'])));
      renderTab();
      await user.click(within(await openPanel(user, 'total_revenue')).getByRole('button', { name: 'Accept' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('The formula of total_revenue does not run on the data source');
    });

    it('names the metrics when the API refuses a bulk accept', async () => {
      const user = userEvent.setup();
      server.use(http.post('*/api/semantic-models/:id/elements/bulk', refuse(['paid_orders', 'open_orders'])));
      renderTab();
      await screen.findByText('total_revenue');
      await user.click(screen.getByRole('button', { name: 'Accept all that passed' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Accept 1' }));
      expect(await screen.findByText(/The formulas of paid_orders, open_orders do not run on the data source/)).toBeInTheDocument();
    });
  });
});

// OD.8: the Ontology Doctor links to one metric.
describe('MetricsReviewTab with ?element=', () => {
  beforeEach(() => serveList());

  it('opens the panel of the linked dataset metric by its key', async () => {
    render(
      <MetricsReviewTab modelId={MODEL} document={DOCUMENT} modelVersion={VERSION} counts={COUNTS} canWrite onChanged={vi.fn()} onReload={vi.fn()} />,
      { wrapperOptions: { route: '/x?element=orders%3A%3Asum_store_id' } },
    );
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByRole('heading', { name: 'sum_store_id' })).toBeInTheDocument();
  });
});

describe('MetricsReviewTab: order and source (#1350)', () => {
  beforeEach(() => serveList());

  it('stays on page 2 when no search was typed (#1350)', async () => {
    listCalls = [];
    server.use(
      http.get('*/api/semantic-models/:id/elements', ({ request }) => {
        const params = new URL(request.url).searchParams;
        listCalls.push(params);
        return HttpResponse.json({ data: { items: [revenue], total: 60, page: Number(params.get('page') ?? 1), pageSize: 50, totalPages: 2, modelVersion: VERSION } });
      }),
    );
    renderTab();
    const page = () => listCalls.filter((c) => c.get('pageSize') === '50').at(-1)!.get('page');
    fireEvent.click(within(await screen.findByRole('navigation', { name: 'Pages of metrics' })).getByRole('button', { name: 'Go to page 2' }));
    await waitFor(() => expect(page()).toBe('2'));

    // A letter typed and deleted at once is no search either.
    const box = screen.getByRole('searchbox', { name: 'Search metrics by name or question' });
    fireEvent.change(box, { target: { value: 'x' } });
    fireEvent.change(box, { target: { value: '' } });
    await new Promise((done) => setTimeout(done, 450)); // past the search delay
    expect(page()).toBe('2');
  });

  it('asks for review order by default, offers Name and the names filter (#1350)', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByText('What was revenue last quarter?');
    const main = () => Object.fromEntries(listCalls.filter((c) => c.get('pageSize') === '50').at(-1)!);
    expect(main()).toMatchObject({ sort: 'review', page: '1' });
    expect(main().source).toBeUndefined();

    await user.click(screen.getByRole('combobox', { name: 'Order' }));
    await user.click(await screen.findByRole('option', { name: 'Name' }));
    await waitFor(() => expect(main().sort).toBe('name'));
    await user.click(screen.getByRole('checkbox', { name: 'No source beyond names' }));
    await waitFor(() => expect(main()).toMatchObject({ source: 'names_only', sort: 'name', page: '1' }));
  });

  it('says that nothing matches, not that the model has none, when the names filter is empty (#1350)', async () => {
    serveList([]);
    const user = userEvent.setup();
    renderTab();
    expect(await screen.findByText('This model has no metrics')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'No source beyond names' }));
    expect(await screen.findByText('No metrics match')).toBeInTheDocument();
    expect(screen.getByText('Try another filter or search.')).toBeInTheDocument();
  });

  it('says where a row comes from, also a row without `review` (#1350)', async () => {
    serveList([{ ...revenue, provenance: [{ kind: 'query_history', statements: 14 }] }]);
    renderTab();
    expect(await screen.findByText('Seen in 14 queries')).toBeInTheDocument();
  });
});

describe('the filter in the address (#1351)', () => {
  it.each([
    ['status=needs_review', 'Needs review', { status: 'needs_review', check: null }],
    ['check=failed', 'Rejected by checks', { status: null, check: 'failed' }],
    ['status=accepted', 'Accepted', { status: 'accepted', check: null }],
    ['status=nonsense', 'All', { status: null, check: null }],
  ])('?%s opens %s', async (query, label, expected) => {
    const asked: URLSearchParams[] = [];
    server.use(
      http.get('*/api/semantic-models/:id/elements', ({ request }) => {
        const params = new URL(request.url).searchParams;
        asked.push(params);
        return HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 50, totalPages: 0, modelVersion: VERSION } });
      }),
    );
    render(<MetricsReviewTab modelId={MODEL} document={DOCUMENT} modelVersion={VERSION} counts={COUNTS} canWrite onChanged={vi.fn()} onReload={vi.fn()} />, {
      wrapperOptions: { route: `/semantic-models/model-1/metrics?${query}` },
    });
    await waitFor(() => expect(asked.some((p) => p.get('pageSize') === '50')).toBe(true));
    expect(screen.getAllByRole('button', { pressed: true })[0]).toHaveTextContent(new RegExp(`^${label}`));
    const list = asked.find((p) => p.get('pageSize') === '50')!;
    expect({ status: list.get('status'), check: list.get('check') }).toEqual(expected);
  });
});
