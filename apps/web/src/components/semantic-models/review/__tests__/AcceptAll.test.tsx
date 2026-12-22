/**
 * #466 "Accept all" on the Datasets tab and "Accept all in this dataset":
 * the buttons, the confirmation filled from a dry run, the checkbox that asks
 * again, the apply with If-Match, the stale-version message and the 0 case.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { DatasetsReviewTab } from '../DatasetsReviewTab';
import type { ModelElement } from '../../../../services/semanticModelElements';

const MODEL = 'model-1';
const VERSION = 7;

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function makeDocument() {
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'retail_sales',
        datasets: [
          {
            name: 'orders',
            source: 'retail.public.orders',
            primary_key: ['order_id'],
            fields: [
              { name: 'order_id', expression: expr('order_id') },
              { name: 'order_date', expression: expr('order_date') },
              { name: 'cust_seg_cd', expression: expr('cust_seg_cd') },
            ],
          },
          { name: 'customers', source: 'retail.public.customers', fields: [{ name: 'customer_id', expression: expr('customer_id') }] },
        ],
      },
    ],
  };
}

function element(over: Partial<ModelElement>): ModelElement {
  return {
    id: 'x',
    kind: 'dataset',
    key: 'x',
    name: 'x',
    dataset: null,
    summary: {},
    origin: 'generated',
    reviewStatus: 'needs_review',
    checkStatus: 'not_checked',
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

let datasets: ModelElement[];
const FIELDS: ModelElement[] = [
  element({ id: 'f-1', kind: 'field', key: 'orders.order_id', name: 'order_id', dataset: 'orders', reviewStatus: 'accepted' }),
  element({ id: 'f-2', kind: 'field', key: 'orders.order_date', name: 'order_date', dataset: 'orders' }),
  element({ id: 'f-3', kind: 'field', key: 'orders.cust_seg_cd', name: 'cust_seg_cd', dataset: 'orders', checkStatus: 'failed', reasonCode: 'expression_error' }),
];

interface BulkCall {
  body: Record<string, unknown>;
  ifMatch: string | null;
}
let bulkCalls: BulkCall[];
let applyAnswer: 'ok' | 'stale';

function page(rows: ModelElement[], params: URLSearchParams) {
  const size = Number(params.get('pageSize') ?? 50);
  return { items: rows.slice(0, size), total: rows.length, page: 1, pageSize: size, totalPages: Math.max(1, Math.ceil(rows.length / size)), modelVersion: VERSION };
}

/** Dry-run counts by scope and checkbox, as the API would compute them. */
function countsFor(body: { filter?: { dataset?: string }; includeFailedChecks?: boolean }) {
  const include = body.includeFailedChecks === true;
  if (body.filter?.dataset === 'orders') {
    return { counts: { dataset: 1, field: include ? 2 : 1, total: include ? 3 : 2 }, excluded: { failedChecks: include ? 0 : 1, rejected: 1 } };
  }
  return { counts: { dataset: 10, field: include ? 138 : 133, total: include ? 148 : 143 }, excluded: { failedChecks: include ? 0 : 5, rejected: 8 } };
}

function serve() {
  bulkCalls = [];
  applyAnswer = 'ok';
  server.use(
    http.get('*/api/semantic-models/:id/elements', ({ request }) => {
      const params = new URL(request.url).searchParams;
      const ds = params.get('dataset');
      let rows = params.get('kind') === 'field' ? FIELDS : datasets;
      if (ds) rows = rows.filter((r) => r.key === ds || r.key.startsWith(`${ds}.`));
      if (params.get('check') === 'failed') rows = rows.filter((r) => r.checkStatus === 'failed');
      if (params.get('status')) rows = rows.filter((r) => r.reviewStatus === params.get('status'));
      return HttpResponse.json({ data: page(rows, params) });
    }),
    http.post('*/api/semantic-models/:id/elements/bulk', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bulkCalls.push({ body, ifMatch: request.headers.get('If-Match') });
      const counts = countsFor(body as never);
      if (body.dryRun) return HttpResponse.json({ data: { dryRun: true, ...counts } });
      if (applyAnswer === 'stale') return HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
      return HttpResponse.json({ data: { ...counts, modelVersion: VERSION + 1, keys: [] } });
    }),
  );
}

function renderTab(props: Partial<React.ComponentProps<typeof DatasetsReviewTab>> = {}) {
  const onChanged = vi.fn();
  const onReload = vi.fn();
  render(
    <DatasetsReviewTab modelId={MODEL} document={makeDocument()} modelVersion={VERSION} canWrite onChanged={onChanged} onReload={onReload} waitingCount={148} {...props} />,
    { route: `/semantic-models/${MODEL}/datasets` },
  );
  return { onChanged, onReload };
}

const dryRuns = () => bulkCalls.filter((c) => c.body.dryRun === true);
const applies = () => bulkCalls.filter((c) => !c.body.dryRun);

let restoreViewport: (() => void) | null = null;

describe('Accept all on the Datasets tab (#466)', () => {
  beforeEach(() => {
    datasets = [
      element({ id: 'd-1', key: 'orders', name: 'orders', dataset: 'orders', reviewCounts: { total: 4, needs_review: 3, accepted: 0, rejected: 1 } }),
      element({ id: 'd-2', key: 'customers', name: 'customers', dataset: 'customers', reviewStatus: 'accepted', reviewCounts: { total: 2, needs_review: 0, accepted: 2, rejected: 0 } }),
    ];
    serve();
    restoreViewport = mockViewportWidth(1400);
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it('shows "Accept all (N)" and a confirmation filled from a dry run, with counts by kind', async () => {
    const user = userEvent.setup();
    renderTab();
    const button = await screen.findByRole('button', { name: 'Accept all (148)' });
    expect(screen.getByText('148 waiting for review')).toBeInTheDocument();
    await user.click(button);

    const dialog = await screen.findByRole('dialog', { name: 'Accept everything in all datasets?' });
    expect(await within(dialog).findByRole('button', { name: 'Accept 143' })).toBeEnabled();
    const counts = within(dialog).getByRole('list', { name: 'What is accepted' });
    expect(within(counts).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Datasets10', 'Fields133', 'Fields whose checks failed, left out5']);
    expect(within(dialog).getByText('Rejected elements stay rejected (8).')).toBeInTheDocument();
    expect(within(dialog).getByText('Relationships and metrics are not touched: review them in their tabs.')).toBeInTheDocument();
    expect(within(dialog).getByText('You can undo it per element with Reopen.')).toBeInTheDocument();
    const box = within(dialog).getByRole('checkbox', { name: /Include elements whose checks failed \(5\)/ });
    expect(box).not.toBeChecked();

    expect(dryRuns()).toHaveLength(1);
    expect(dryRuns()[0].body).toEqual({ action: 'accept', filter: { kind: ['dataset', 'field'], reviewStatus: ['needs_review'] }, includeFailedChecks: false, dryRun: true });
    expect(dryRuns()[0].ifMatch).toBe(`"${VERSION}"`);
  });

  it('asks the dry run again when "Include elements whose checks failed" changes', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Accept all (148)' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('button', { name: 'Accept 143' });

    await user.click(within(dialog).getByRole('checkbox', { name: /Include elements whose checks failed/ }));
    expect(await within(dialog).findByRole('button', { name: 'Accept 148' })).toBeEnabled();
    expect(dryRuns().at(-1)!.body).toMatchObject({ includeFailedChecks: true, dryRun: true });
    const counts = within(dialog).getByRole('list', { name: 'What is accepted' });
    await waitFor(() =>
      expect(within(counts).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Datasets10', 'Fields138', 'Elements whose checks failed, included5']),
    );
    // The label keeps the count from the dry run without them
    expect(within(dialog).getByRole('checkbox', { name: /\(5\)/ })).toBeChecked();
  });

  it('applies with the same body and If-Match, then refreshes the lists and the summary', async () => {
    const user = userEvent.setup();
    const { onChanged } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Accept all (148)' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Accept 143' }));

    await waitFor(() => expect(applies()).toHaveLength(1));
    expect(applies()[0].body).toEqual({ action: 'accept', filter: { kind: ['dataset', 'field'], reviewStatus: ['needs_review'] }, includeFailedChecks: false });
    expect(applies()[0].ifMatch).toBe(`"${VERSION}"`);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('143 elements accepted')).toBeInTheDocument();
  });

  it('shows the standard stale-version message with Reload on a 409', async () => {
    const user = userEvent.setup();
    const { onReload, onChanged } = renderTab();
    applyAnswer = 'stale';
    await user.click(await screen.findByRole('button', { name: 'Accept all (148)' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Accept 143' }));

    expect(await within(dialog).findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Accept 143' })).toBeDisabled();
    expect(onChanged).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('accepts all in one dataset with a smaller confirmation that names failed fields', async () => {
    const user = userEvent.setup();
    renderTab();
    const detail = await screen.findByRole('region', { name: 'orders' });
    await user.click(await within(detail).findByRole('button', { name: 'Accept all in this dataset (3)' }));

    const dialog = await screen.findByRole('dialog', { name: 'Accept the orders dataset and its 3 fields?' });
    expect(await within(dialog).findByRole('button', { name: 'Accept 2' })).toBeEnabled();
    expect(within(dialog).getByText('1 dataset, 1 field')).toBeInTheDocument();
    expect(within(dialog).getByText(/Rejected fields stay rejected \(1\)\. Undo per field with Reopen\./)).toBeInTheDocument();
    expect(await within(dialog).findByText('cust_seg_cd')).toBeInTheDocument();
    expect(dryRuns()[0].body).toEqual({ action: 'accept', filter: { kind: ['dataset', 'field'], reviewStatus: ['needs_review'], dataset: 'orders' }, includeFailedChecks: false, dryRun: true });

    await user.click(within(dialog).getByRole('checkbox', { name: /Include elements whose checks failed \(1\)/ }));
    await user.click(await within(dialog).findByRole('button', { name: 'Accept 3' }));
    await waitFor(() => expect(applies()).toHaveLength(1));
    expect(applies()[0].body).toEqual({ action: 'accept', filter: { kind: ['dataset', 'field'], reviewStatus: ['needs_review'], dataset: 'orders' }, includeFailedChecks: true });
    expect(applies()[0].ifMatch).toBe(`"${VERSION}"`);
    expect(await screen.findByText('3 elements accepted in orders')).toBeInTheDocument();
  });

  it('disables both buttons when nothing waits for review, and the dialog button at 0', async () => {
    const user = userEvent.setup();
    datasets = [element({ id: 'd-1', key: 'orders', name: 'orders', dataset: 'orders', reviewStatus: 'accepted', reviewCounts: { total: 4, needs_review: 0, accepted: 4, rejected: 0 } })];
    renderTab({ waitingCount: 0 });
    expect(await screen.findByRole('button', { name: 'Accept all (0)' })).toBeDisabled();
    expect(screen.getByText('Nothing waiting for review')).toBeInTheDocument();
    const detail = await screen.findByRole('region', { name: 'orders' });
    expect(await within(detail).findByRole('button', { name: 'Accept all in this dataset (0)' })).toBeDisabled();
  });

  it('cannot apply when the dry run finds nothing', async () => {
    const user = userEvent.setup();
    // A summary that is out of date: the dry run finds nothing, so the dialog cannot apply
    server.use(
      http.post('*/api/semantic-models/:id/elements/bulk', () =>
        HttpResponse.json({ data: { dryRun: true, counts: { dataset: 0, field: 0, total: 0 }, excluded: { failedChecks: 0, rejected: 0 } } }),
      ),
    );
    renderTab({ waitingCount: 2 });
    await user.click(await screen.findByRole('button', { name: 'Accept all (2)' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: 'Accept 0' })).toBeDisabled();
    expect(within(dialog).getByText('Nothing is waiting for review.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('is not offered without semantic_models:write', async () => {
    renderTab({ canWrite: false });
    await screen.findByRole('region', { name: 'orders' });
    expect(screen.queryByRole('button', { name: /Accept all/ })).not.toBeInTheDocument();
  });

  it('on a phone: full-width button and the confirmation as a bottom sheet', async () => {
    restoreViewport?.();
    restoreViewport = mockViewportWidth(390);
    const user = userEvent.setup();
    renderTab();
    const button = await screen.findByRole('button', { name: 'Accept all (148)' });
    expect(button).toHaveClass('MuiButton-fullWidth');
    await user.click(button);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: 'Accept 143' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });
});
