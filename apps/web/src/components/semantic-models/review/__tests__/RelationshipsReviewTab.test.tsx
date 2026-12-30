import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation, useNavigate } from 'react-router-dom';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { RelationshipsReviewTab } from '../RelationshipsReviewTab';
import type { ElementCounts, ModelElement } from '../../../../services/semanticModelElements';
import { proofSentence, relationshipStatus, ORIGIN_LABEL } from '../relationshipEvidence';

const MODEL = 'model-1';
const VERSION = 7;

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const ext = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const DOCUMENT = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'retail_sales',
      datasets: [
        { name: 'orders', source: 'db.public.orders', fields: [field('order_id'), field('store_code'), field('customer_id')] },
        { name: 'stores', source: 'db.public.stores', fields: [field('code'), field('store_id'), field('region_id')] },
        { name: 'customers', source: 'db.public.customers', fields: [field('customer_id'), field('region_id')] },
      ],
      relationships: [
        {
          name: 'orders_to_stores',
          from: 'orders',
          to: 'stores',
          from_columns: ['store_code'],
          to_columns: ['code'],
          ai_context: 'Use this join for questions about sales by store or region.',
          custom_extensions: ext({ source: 'naming_pattern', cardinality: 'many_to_one', check_status: 'passed' }),
        },
      ],
    },
  ],
};

function rel(over: Partial<ModelElement>): ModelElement {
  return {
    id: 'r-x',
    kind: 'relationship',
    key: 'x',
    name: 'x',
    dataset: null,
    summary: {},
    origin: 'inferred',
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

const PROVEN = {
  uniqueness: { status: 'declared' },
  probe: { status: 'hit', castToText: false },
  containment: { ratio: 0.989, fromRows: 55640, fromDistinct: 180, matchedDistinct: 178 },
  orphanRows: 612,
  decoys: { status: 'passed', count: 2, bestContainment: 0.02, margin: 0.969, requiredMargin: 0.2 },
  denseIntegers: { status: 'not_applicable' },
  cardinality: 'many_to_one',
  fullyMatching: false,
};

const declared = rel({
  id: 'r-1',
  key: 'order_items_to_orders',
  name: 'order_items_to_orders',
  origin: 'declared',
  reviewStatus: 'accepted',
  summary: { from: 'order_items', to: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'], cardinality: 'many_to_one' },
  evidence: { ...PROVEN, containment: { ratio: 1, fromRows: 10, fromDistinct: 5, matchedDistinct: 5 }, orphanRows: 0, fullyMatching: true },
});
const stores = rel({
  id: 'r-2',
  key: 'orders_to_stores',
  name: 'orders_to_stores',
  summary: { from: 'orders', to: 'stores', fromColumns: ['store_code'], toColumns: ['code'], cardinality: 'many_to_one', note: 'Use this join for questions about sales by store or region.' },
  evidence: PROVEN,
});
const notUnique = rel({
  id: 'r-3',
  key: 'customers_to_stores',
  name: 'customers_to_stores',
  origin: 'model_suggested',
  checkStatus: 'inconclusive',
  reasonCode: 'target_not_unique',
  summary: { from: 'customers', to: 'stores', fromColumns: ['region_id'], toColumns: ['region_id'] },
  evidence: { ...PROVEN, uniqueness: { status: 'not_unique' } },
});
const chance = rel({
  id: 'r-4',
  key: 'products_to_stores',
  name: 'products_to_stores',
  reviewStatus: 'rejected',
  checkStatus: 'failed',
  reasonCode: 'no_better_than_chance',
  inModel: false,
  summary: { from: 'products', to: 'stores', fromColumns: ['supplier_id'], toColumns: ['store_id'] },
  evidence: { ...PROVEN, decoys: { status: 'failed', count: 2, bestContainment: 0.61, margin: 0.05, requiredMargin: 0.2 } },
});
const ALL = [declared, stores, notUnique, chance];

const COUNTS: ElementCounts = { total: 4, needs_review: 2, accepted: 1, rejected: 1, checks: { passed: 2, failed: 1, inconclusive: 1, not_checked: 0 } };

let listCalls: URLSearchParams[] = [];

function serveList(items: ModelElement[] = ALL, waitingProven = 1) {
  listCalls = [];
  server.use(
    http.get('*/api/semantic-models/:id/elements', ({ request }) => {
      const params = new URL(request.url).searchParams;
      listCalls.push(params);
      let rows = items;
      if (params.get('status')) rows = rows.filter((r) => r.reviewStatus === params.get('status'));
      if (params.get('check')) rows = rows.filter((r) => params.get('check')!.split(',').includes(r.checkStatus));
      if (params.get('origin')) rows = rows.filter((r) => params.get('origin')!.split(',').includes(r.origin));
      const q = params.get('q');
      if (q) rows = rows.filter((r) => JSON.stringify(r.summary).includes(q));
      if (params.get('status') === 'needs_review' && params.get('check') === 'passed' && params.get('pageSize') === '1') {
        return HttpResponse.json({ data: { items: [], total: waitingProven, page: 1, pageSize: 1, totalPages: 1, modelVersion: VERSION } });
      }
      const pageSize = Number(params.get('pageSize'));
      return HttpResponse.json({ data: { items: rows.slice(0, pageSize), total: rows.length, page: 1, pageSize, totalPages: 1, modelVersion: VERSION } });
    }),
  );
}

function renderTab(props: Partial<React.ComponentProps<typeof RelationshipsReviewTab>> = {}) {
  const onChanged = vi.fn();
  const onReload = vi.fn();
  render(
    <RelationshipsReviewTab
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

const table = () => screen.getByRole('table', { name: 'Relationships' });

describe('RelationshipsReviewTab', () => {
  beforeEach(() => serveList());

  it('lists each join with cardinality, how it was found, its proof and status, one page at a time', async () => {
    renderTab();
    expect(await screen.findByText('orders.store_code → stores.code')).toBeInTheDocument();
    const rows = within(table()).getAllByRole('row');
    expect(rows).toHaveLength(5);
    expect(within(rows[0]).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['From and to', 'Cardinality', 'How it was found', 'Proof', 'Status']);
    expect(within(rows[1]).getByText('Declared key')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Join returned rows. 100% match')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Accepted')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Many to one')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Inferred from names')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Join returned rows. 98.9% match')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Needs review')).toBeInTheDocument();
    expect(within(rows[3]).getByText('Suggested by the model')).toBeInTheDocument();
    expect(within(rows[3]).getByText('Not proven: target is not unique')).toBeInTheDocument();
    expect(within(rows[3]).getByText('Not proven')).toBeInTheDocument();
    expect(within(rows[4]).getByText('Match no better than chance')).toBeInTheDocument();
    expect(within(rows[4]).getByText('Rejected by checks')).toBeInTheDocument();
    const main = listCalls.find((p) => p.get('pageSize') === '50')!;
    expect(main.get('kind')).toBe('relationship');
  });

  it('shows counts on the filters and asks the API for the chosen origin or check', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByText('orders.store_code → stores.code');
    expect(screen.getByRole('button', { name: 'All · 4' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByRole('button', { name: 'Declared in the database · 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inferred · 3' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Not proven · 2' }));
    await waitFor(() => expect(listCalls.at(-1)!.get('check')).toBe('inconclusive,failed,not_checked'));
    await waitFor(() => expect(within(table()).queryByText('orders.store_code → stores.code')).not.toBeInTheDocument());
    expect(within(table()).getByText('customers.region_id → stores.region_id')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Declared in the database · 1' }));
    await waitFor(() => expect(listCalls.at(-1)!.get('origin')).toBe('declared'));
  });

  it('searches by dataset or column through the API', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByText('orders.store_code → stores.code');
    await user.type(screen.getByRole('searchbox', { name: /search relationships/i }), 'store_code');
    await waitFor(() => expect(listCalls.some((p) => p.get('q') === 'store_code')).toBe(true));
    await waitFor(() => expect(within(table()).getAllByRole('row')).toHaveLength(2));
  });

  it('opens the panel: join, cardinality, origin, proof list, verdict and note for AI', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByText('orders.store_code → stores.code'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByRole('heading', { name: 'orders to stores' })).toBeInTheDocument();
    expect(within(panel).getByText('orders.store_code = stores.code')).toBeInTheDocument();
    const proof = within(panel).getByRole('list', { name: 'Proof' });
    expect(within(proof).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      'Values of store_code found in stores.code98.9%',
      'Join probe returned rowsPassed',
      'Better than a decoy columnPassed',
      'stores.code is uniqueA declared key of the table.Passed',
      'Rows of orders with no match in stores612 rows',
    ]);
    expect(within(panel).getByRole('note')).toHaveTextContent(
      'The database does not declare this key. The data supports it, but 1.1% of orders rows point to no row of stores. Accept it if those rows are expected.',
    );
    expect(within(panel).getByText('Use this join for questions about sales by store or region.')).toBeInTheDocument();
    for (const name of ['Accept', 'Reject', 'Run the proof again', 'Edit']) expect(within(panel).getByRole('button', { name })).toBeEnabled();
  });

  it('accepts a relationship that could not be proven', async () => {
    const user = userEvent.setup();
    let sent: { body: unknown; ifMatch: string | null } | null = null;
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request }) => {
        sent = { body: await request.json(), ifMatch: request.headers.get('if-match') };
        return HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 1, keys: ['customers_to_stores'] } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('customers.region_id → stores.region_id'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(sent).toEqual({ body: { reviewStatus: 'accepted' }, ifMatch: '"7"' }));
    expect(onChanged).toHaveBeenCalled();
  });

  it('does not offer to accept a relationship whose proof failed, and says what to do', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByText('products.supplier_id → stores.store_id'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByRole('note')).toHaveTextContent('It was kept out of the model. To use it, reopen it, change its columns and check it again.');
    expect(within(panel).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Accept' })).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Accept' })).toHaveAccessibleDescription(/reopen it, change its columns/);
  });

  it('reopens an accepted relationship with If-Match, for writers only (SMS.7)', async () => {
    const user = userEvent.setup();
    let sent: { body: unknown; ifMatch: string | null } | null = null;
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request }) => {
        sent = { body: await request.json(), ifMatch: request.headers.get('if-match') };
        return HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 1, keys: ['order_items_to_orders'] } });
      }),
    );
    const { onChanged } = renderTab();
    // Waiting for review: Accept and Reject, no Reopen
    await user.click(await screen.findByText('orders.store_code → stores.code'));
    expect(within(await screen.findByRole('complementary')).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();

    await user.click(screen.getByText('order_items.order_id → orders.order_id'));
    const panel = await screen.findByRole('complementary');
    await waitFor(() => expect(within(panel).queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument());
    await user.click(within(panel).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(sent).toEqual({ body: { reviewStatus: 'needs_review' }, ifMatch: '"7"' }));
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('order_items_to_orders reopened for review')).toBeInTheDocument();
  });

  it('offers Reopen on a rejected relationship', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByText('products.supplier_id → stores.store_id'));
    expect(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Reopen' })).toBeEnabled();
  });

  it('hides Reopen without semantic_models:write', async () => {
    const user = userEvent.setup();
    renderTab({ canWrite: false });
    await user.click(await screen.findByText('order_items.order_id → orders.order_id'));
    expect(within(await screen.findByRole('complementary')).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
  });

  it('runs the proof again and updates the evidence and the status without a reload', async () => {
    const user = userEvent.setup();
    let ifMatch: string | null = null;
    const after = rel({ ...notUnique, checkStatus: 'passed', reasonCode: null, evidence: { ...PROVEN, uniqueness: { status: 'unique' }, containment: { ratio: 0.95, fromRows: 100, fromDistinct: 20, matchedDistinct: 19 }, orphanRows: 0 } });
    server.use(
      http.post('*/api/semantic-models/:id/elements/:elementId/recheck', ({ request, params }) => {
        ifMatch = request.headers.get('if-match');
        expect(params.elementId).toBe('r-3');
        return HttpResponse.json({ data: { element: after, modelVersion: VERSION + 1 } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('customers.region_id → stores.region_id'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByText('Not proven')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Run the proof again' }));
    await waitFor(() => expect(within(panel).getByText('Needs review')).toBeInTheDocument());
    expect(ifMatch).toBe('"7"');
    expect(within(panel).getByText('95%')).toBeInTheDocument();
    const row = within(table()).getByText('customers.region_id → stores.region_id').closest('tr')!;
    expect(within(row).getByText('Join returned rows. 95% match')).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows an edited join as Not checked until it is rechecked', async () => {
    const user = userEvent.setup();
    serveList([rel({ ...stores, checkStatus: 'not_checked', editedByUser: true, evidence: { joinEdited: true } })]);
    renderTab();
    const row = (await screen.findByText('orders.store_code → stores.code')).closest('tr')!;
    expect(within(row).getByText('Not checked since it was edited')).toBeInTheDocument();
    expect(within(row).getByText('Not checked')).toBeInTheDocument();
    await user.click(within(row).getByText('orders.store_code → stores.code'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByRole('note')).toHaveTextContent('The join was edited after its proof. Run the proof again');
  });

  it('edits a relationship with pickers limited to the two datasets, with If-Match, then stores its check', async () => {
    const user = userEvent.setup();
    const sent: { body: any; ifMatch: string | null }[] = [];
    let recheckIfMatch: string | null = null;
    server.use(
      http.put('*/api/semantic-models/:id/elements/:elementId', async ({ request, params }) => {
        expect(params.elementId).toBe('r-2');
        sent.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
        return HttpResponse.json({ data: { modelVersion: VERSION + 1, element: { ...stores, checkStatus: 'not_checked' }, dependents: [] } });
      }),
      http.post('*/api/semantic-models/:id/elements/:elementId/recheck', ({ request }) => {
        recheckIfMatch = request.headers.get('if-match');
        return HttpResponse.json({ data: { element: stores, modelVersion: VERSION + 2 } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('orders.store_code → stores.code'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit orders_to_stores' });
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();

    await user.click(within(dialog).getByRole('combobox', { name: /Column of stores/ }));
    const options = await screen.findByRole('listbox');
    expect(within(options).getAllByRole('option').map((o) => o.textContent)).toEqual(['code', 'store_id', 'region_id']);
    await user.click(within(options).getByRole('option', { name: 'store_id' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].ifMatch).toBe('"7"');
    expect(sent[0].body.fragment.to_columns).toEqual(['store_id']);
    expect(JSON.parse(sent[0].body.fragment.custom_extensions[0].data).knecta).toMatchObject({ cardinality: 'many_to_one', source: 'naming_pattern' });
    await waitFor(() => expect(recheckIfMatch).toBe('"8"'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(await screen.findByText('orders_to_stores saved')).toBeInTheDocument();
  });

  it('after a stale save, Reload shows a relationship renamed elsewhere as it is now, and does not undo the rename', async () => {
    const user = userEvent.setup();
    const renamed = { ...DOCUMENT.semantic_model[0].relationships[0], name: 'sales_by_store', ai_context: 'Theirs' };
    const { name: _name, summary: _summary, ...row } = stores;
    const sent: { name: string; ifMatch: string | null }[] = [];
    server.use(
      http.get('*/api/semantic-models/:id/elements/r-2', () => HttpResponse.json({ data: { ...row, key: 'sales_by_store', fragment: renamed, regeneratedProposal: null, modelVersion: 8 } })),
      http.put('*/api/semantic-models/:id/elements/r-2', async ({ request }) => {
        const body = (await request.json()) as { fragment: { name: string } };
        sent.push({ name: body.fragment.name, ifMatch: request.headers.get('if-match') });
        return HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
      }),
    );
    const latest = { ...DOCUMENT, semantic_model: [{ ...DOCUMENT.semantic_model[0], relationships: [renamed] }] };
    function Page() {
      const [version, setVersion] = useState(VERSION);
      return (
        <RelationshipsReviewTab modelId={MODEL} document={version === VERSION ? DOCUMENT : latest} modelVersion={version} counts={COUNTS} canWrite onChanged={vi.fn()} onReload={() => setVersion(8)} />
      );
    }
    render(<Page />);
    await user.click(await screen.findByText('orders.store_code → stores.code'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit orders_to_stores' });
    const description = () => within(dialog).getByRole('textbox', { name: /Description/ });
    await user.type(description(), '!');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(description()).toHaveValue('Theirs'));
    expect(screen.getByRole('dialog', { name: 'Edit sales_by_store' })).toBe(dialog);
    await user.type(description(), '!');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ name: 'sales_by_store', ifMatch: '"8"' });
  });

  it('asks before "Accept all proven" with the count from the API', async () => {
    const user = userEvent.setup();
    serveList(ALL, 3);
    let bulk: unknown = null;
    server.use(
      http.post('*/api/semantic-models/:id/elements/bulk', async ({ request }) => {
        bulk = await request.json();
        return HttpResponse.json({ data: { changed: 3, modelVersion: VERSION + 1, keys: [] } });
      }),
    );
    renderTab();
    await screen.findByText('orders.store_code → stores.code');
    await user.click(screen.getByRole('button', { name: 'Accept all proven' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Accept 3 relationships whose proof passed');
    await user.click(within(dialog).getByRole('button', { name: 'Accept 3' }));
    await waitFor(() => expect(bulk).toEqual({ action: 'accept', kind: 'relationship', filter: { status: 'needs_review' } }));
    expect(await screen.findByText('3 relationships accepted')).toBeInTheDocument();
  });

  it('hides every write control without semantic_models:write', async () => {
    const user = userEvent.setup();
    renderTab({ canWrite: false });
    await user.click(await screen.findByText('orders.store_code → stores.code'));
    const panel = await screen.findByRole('complementary');
    expect(screen.queryByRole('button', { name: 'Accept all proven' })).not.toBeInTheDocument();
    for (const name of ['Accept', 'Reject', 'Run the proof again', 'Edit']) expect(within(panel).queryByRole('button', { name })).not.toBeInTheDocument();
    expect(within(panel).getByRole('list', { name: 'Proof' })).toBeInTheDocument();
  });

  it('says the model changed and offers Reload when a recheck is stale', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/semantic-models/:id/elements/:elementId/recheck', () =>
        HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 }),
      ),
    );
    const { onReload } = renderTab();
    await user.click(await screen.findByText('orders.store_code → stores.code'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Run the proof again' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model since you opened it');
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
  });

  it('on a phone lists cards and opens the panel full screen', async () => {
    const restore = mockViewportWidth(390);
    try {
      const user = userEvent.setup();
      renderTab();
      await user.click(await screen.findByRole('button', { name: 'Open orders to stores' }));
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      const drawer = await screen.findByRole('presentation');
      expect(within(drawer).getByRole('heading', { name: 'orders to stores' })).toBeInTheDocument();
      expect(within(drawer).getByRole('button', { name: 'Run the proof again' })).toBeInTheDocument();
      await user.click(within(drawer).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'orders to stores' })).not.toBeInTheDocument());
    } finally {
      restore();
    }
  });
});

describe('relationship words', () => {
  it('gives every check status and origin its own words', () => {
    const labels = (['passed', 'failed', 'inconclusive', 'not_checked'] as const).map((c) => relationshipStatus('needs_review', c).label);
    expect(new Set(labels).size).toBe(4);
    expect(relationshipStatus('rejected', 'failed').label).toBe('Rejected by checks');
    expect(new Set(Object.values(ORIGIN_LABEL)).size).toBe(Object.keys(ORIGIN_LABEL).length);
    expect(proofSentence({ checkStatus: 'failed', reasonCode: 'join_empty', evidence: {} })).toBe('Join returned no rows');
    expect(proofSentence({ checkStatus: 'inconclusive', reasonCode: 'timeout', evidence: {} })).toBe('Not proven: the warehouse did not answer in time');
  });
});

describe('RelationshipsReviewTab: Add relationship (#624)', () => {
  beforeEach(() => serveList());

  it('is offered to writers only', async () => {
    renderTab({ canWrite: false });
    await screen.findByText('orders.store_code → stores.code');
    expect(screen.queryByRole('button', { name: 'Add relationship' })).not.toBeInTheDocument();
  });

  it('adds one by hand, and keeps a warning when its check could not be stored', async () => {
    const user = userEvent.setup();
    let body: any = null;
    server.use(
      http.post('*/api/semantic-models/:id/elements', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ data: { modelVersion: VERSION + 1, element: rel({ id: 'r-9', name: 'customers_to_stores_2', checkStatus: 'not_checked' }) } });
      }),
      http.post('*/api/semantic-models/:id/elements/:elementId/recheck', () =>
        HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 }),
      ),
    );
    const { onChanged } = renderTab();
    await screen.findByText('orders.store_code → stores.code');
    await user.click(screen.getByRole('button', { name: 'Add relationship' }));
    const dialog = await screen.findByRole('dialog', { name: 'New relationship' });
    for (const [box, option] of [
      [/From dataset/, 'customers'],
      [/To dataset/, 'stores'],
      [/Column of customers/, 'region_id'],
      [/Column of stores/, 'region_id'],
    ] as const) {
      await user.click(within(dialog).getByRole('combobox', { name: box }));
      await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: option }));
    }
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/was saved\. The check result of customers_to_stores_2 could not be stored/)).toBeInTheDocument();
    expect(body).toMatchObject({ kind: 'relationship', fragment: { from: 'customers', to: 'stores' } });
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'New relationship' })).not.toBeInTheDocument();
  });
});

describe('RelationshipsReviewTab: order and source (#1350)', () => {
  beforeEach(() => serveList());

  it('stays on page 2 when no search was typed (#1350)', async () => {
    listCalls = [];
    server.use(
      http.get('*/api/semantic-models/:id/elements', ({ request }) => {
        const params = new URL(request.url).searchParams;
        listCalls.push(params);
        return HttpResponse.json({ data: { items: [stores], total: 60, page: Number(params.get('page') ?? 1), pageSize: 50, totalPages: 2, modelVersion: VERSION } });
      }),
    );
    renderTab();
    const page = () => listCalls.filter((c) => c.get('pageSize') === '50').at(-1)!.get('page');
    fireEvent.click(within(await screen.findByRole('navigation', { name: 'Pages of relationships' })).getByRole('button', { name: 'Go to page 2' }));
    await waitFor(() => expect(page()).toBe('2'));

    // A letter typed and deleted at once is no search either.
    const box = screen.getByRole('searchbox', { name: 'Search relationships by dataset or column' });
    fireEvent.change(box, { target: { value: 'x' } });
    fireEvent.change(box, { target: { value: '' } });
    await new Promise((done) => setTimeout(done, 450)); // past the search delay
    expect(page()).toBe('2');
  });

  it('asks for review order by default, offers Name and the names filter (#1350)', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByText('orders.store_code → stores.code');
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
    expect(await screen.findByText('This model has no relationships')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'No source beyond names' }));
    expect(await screen.findByText('No relationships match')).toBeInTheDocument();
    expect(screen.getByText('Try another filter or search.')).toBeInTheDocument();
  });

  it('says where a row comes from, also a row without `review` (#1350)', async () => {
    serveList([{ ...stores, provenance: [{ kind: 'query_history', statements: 14 }] }]);
    renderTab();
    expect(await screen.findByText('Seen in 14 queries')).toBeInTheDocument();
  });
});

describe('the filter in the address (#1351)', () => {
  beforeEach(() => serveList());

  function Address() {
    const { search } = useLocation();
    const navigate = useNavigate();
    return (
      <>
        <output data-testid="address">{search}</output>
        <button onClick={() => navigate('?check=inconclusive')}>Follow a link</button>
        <button onClick={() => navigate(-1)}>Go back</button>
      </>
    );
  }

  const show = (route: string) =>
    render(
      <>
        <RelationshipsReviewTab modelId={MODEL} document={DOCUMENT} modelVersion={VERSION} counts={COUNTS} canWrite onChanged={vi.fn()} onReload={vi.fn()} />
        <Address />
      </>,
      { wrapperOptions: { route } },
    );
  const pressed = () => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent);

  it.each(['inconclusive', 'failed', 'not_checked'])('opens Not proven from ?check=%s', async (check) => {
    show(`/semantic-models/model-1/relationships?check=${check}`);
    await screen.findByText('customers.region_id → stores.region_id');
    expect(pressed()).toEqual(['Not proven · 2']);
    expect(listCalls.filter((p) => p.get('pageSize') === '50').map((p) => p.get('check'))).toEqual(['inconclusive,failed,not_checked']);
    expect(within(table()).queryByText('orders.store_code → stores.code')).not.toBeInTheDocument();
  });

  it('opens everything for a value it does not know', async () => {
    show('/semantic-models/model-1/relationships?check=nonsense');
    await screen.findByText('orders.store_code → stores.code');
    expect(pressed()).toEqual(['All · 4']);
  });

  it('ignores ?origin=across in a model with one connection', async () => {
    show('/semantic-models/model-1/relationships?origin=across');
    await screen.findByText('orders.store_code → stores.code');
    expect(pressed()).toEqual(['All · 4']);
  });

  it('writes the choice into the address, follows a link and goes back', async () => {
    const user = userEvent.setup();
    show('/semantic-models/model-1/relationships?keep=1');
    await screen.findByText('orders.store_code → stores.code');
    await user.click(screen.getByRole('button', { name: /^Declared in the database/ }));
    const address = () => new URLSearchParams(screen.getByTestId('address').textContent!);
    expect(address().get('origin')).toBe('declared');
    expect(address().get('keep')).toBe('1');
    await user.click(screen.getByRole('button', { name: 'Follow a link' }));
    await waitFor(() => expect(pressed()).toEqual(['Not proven · 2']));
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(pressed()[0]).toMatch(/^Declared in the database/));
    await waitFor(() => expect(within(table()).queryByText('customers.region_id → stores.region_id')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(address().get('origin')).toBeNull();
    expect(address().get('keep')).toBe('1');
  });
});

describe('the table beside the panel (#1351)', () => {
  beforeEach(() => serveList());

  it.each([
    [1200, ['From and to', 'Proof', 'Status']],
    [1024, ['From and to', 'Cardinality', 'How it was found', 'Proof', 'Status']],
  ])('at %i px', async (width, headers) => {
    const restore = mockViewportWidth(width);
    try {
      const user = userEvent.setup();
      renderTab();
      await user.click(await screen.findByText('orders.store_code → stores.code'));
      expect(await screen.findByRole('heading', { name: 'orders to stores' })).toBeInTheDocument();
      const shown = [...document.querySelectorAll('table[aria-label="Relationships"] th')].map((h) => h.textContent);
      expect(shown).toEqual(headers);
    } finally {
      restore();
    }
  });
});
