import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { DatasetsReviewTab } from '../DatasetsReviewTab';
import type { ModelElement } from '../../../../services/semanticModelElements';
import type { SemanticModelLastRun } from '../../../../types';

const MODEL = 'model-1';
const VERSION = 7;

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const knecta = (data: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: data }) }];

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
            unique_keys: [['order_number'], ['order_ref'], ['order_code']],
            description: 'One row per customer order, with its status, store and totals.',
            ai_context: { synonyms: ['purchases', 'sales orders'], instructions: 'Count orders, not lines.' },
            custom_extensions: knecta({ label: 'Orders' }),
            fields: [
              { name: 'order_id', expression: expr('order_id'), label: 'Order id', description: 'Identifier of the order.', custom_extensions: knecta({ data_type: 'integer', is_primary_key: true }) },
              {
                name: 'order_date',
                expression: expr('order_date'),
                dimension: { is_time: true },
                label: 'Order date',
                description: 'Day the customer placed the order.',
                ai_context: { synonyms: ['purchase date'], instructions: 'Use for "when was it ordered".', examples: ['Orders by month'] },
                custom_extensions: knecta({ data_type: 'date' }),
              },
              { name: 'legacy_flag', expression: expr('legacy_flag'), label: 'Legacy flag' },
            ],
          },
          { name: 'customers', source: 'retail.public.customers', primary_key: ['customer_id'], fields: [{ name: 'customer_id', expression: expr('customer_id') }] },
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

const DATASETS: ModelElement[] = [
  element({
    id: 'd-1',
    key: 'orders',
    name: 'orders',
    dataset: 'orders',
    evidence: { uniqueKeys: [{ columns: ['order_number'], basis: 'declared' }, { columns: ['order_ref'], basis: 'sample' }, { columns: ['order_code'], basis: 'full' }] },
    reviewCounts: { total: 4, needs_review: 2, accepted: 2, rejected: 0 },
  }),
  element({ id: 'd-2', key: 'customers', name: 'customers', dataset: 'customers', reviewStatus: 'accepted', reviewCounts: { total: 2, needs_review: 0, accepted: 2, rejected: 0 } }),
];

const FIELDS: ModelElement[] = [
  element({ id: 'f-1', kind: 'field', key: 'orders.legacy_flag', name: 'legacy_flag', dataset: 'orders', summary: { label: 'Legacy flag' }, reasonCode: 'all_empty', evidence: { allEmpty: true, sampledRows: 1000 } }),
  element({ id: 'f-2', kind: 'field', key: 'orders.order_date', name: 'order_date', dataset: 'orders', summary: { dataType: 'date', isTime: true, description: 'Day the customer placed the order.' }, evidence: { distinctCount: 1096, emptyShare: 0, sampledRows: 1000, isUnique: false } }),
  element({ id: 'f-3', kind: 'field', key: 'orders.order_id', name: 'order_id', dataset: 'orders', reviewStatus: 'accepted', summary: { dataType: 'integer', description: 'Identifier of the order.' } }),
];

const LAST_RUN: SemanticModelLastRun = { id: 'run-1', outcome: 'completed_with_warnings', failedTables: [{ table: 'public.inventory_snapshots', reasonCode: 'timeout', message: 'timed out' }] };

let calls: URLSearchParams[] = [];
let datasets: ModelElement[] = DATASETS;
let fields: ModelElement[] = FIELDS;

function page(rows: ModelElement[], params: URLSearchParams) {
  const pageNo = Number(params.get('page') ?? 1);
  const size = Number(params.get('pageSize') ?? 50);
  return { items: rows.slice((pageNo - 1) * size, pageNo * size), total: rows.length, page: pageNo, pageSize: size, totalPages: Math.ceil(rows.length / size), modelVersion: VERSION };
}

function serve() {
  calls = [];
  server.use(
    http.get('*/api/llm/providers', () => HttpResponse.json({ data: { providers: [{ type: 'test', name: 'Test provider', enabled: true, isDefault: true }] } })),
    http.get('*/api/semantic-models/:id/elements', ({ request }) => {
      const params = new URL(request.url).searchParams;
      calls.push(params);
      const q = params.get('q')?.toLowerCase();
      const ds = params.get('dataset');
      let rows = params.get('kind') === 'field' ? fields : datasets;
      if (ds) rows = rows.filter((r) => r.key === ds || r.key.startsWith(`${ds}.`));
      if (q) rows = rows.filter((r) => r.key.toLowerCase().includes(q));
      return HttpResponse.json({ data: page(rows, params) });
    }),
  );
}

function renderTab(props: Partial<React.ComponentProps<typeof DatasetsReviewTab>> = {}, route = `/semantic-models/${MODEL}/datasets`) {
  const onChanged = vi.fn();
  const onReload = vi.fn();
  render(
    <DatasetsReviewTab modelId={MODEL} document={makeDocument()} modelVersion={VERSION} lastRun={LAST_RUN} canWrite onChanged={onChanged} onReload={onReload} {...props} />,
    { wrapperOptions: { route } },
  );
  return { onChanged, onReload };
}

const datasetList = () => screen.getByRole('list', { name: 'Datasets of the model' });
const code = (root: HTMLElement) => within(root).getByTestId('code') as HTMLTextAreaElement;

let restoreViewport: (() => void) | null = null;
function viewport(width: number) {
  restoreViewport = mockViewportWidth(width);
}

describe('DatasetsReviewTab', () => {
  beforeEach(() => {
    datasets = DATASETS;
    fields = FIELDS;
    serve();
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it('lists datasets with their chips, a failed table, and opens the first one with every property', async () => {
    viewport(1400);
    renderTab();
    const list = await screen.findByRole('list', { name: 'Datasets of the model' });
    const items = within(list).getAllByRole('button');
    expect(items.map((i) => i.textContent)).toEqual(['orders2 to review', 'customersReviewed', 'inventory_snapshotsFailed']);
    expect(calls[0].get('kind')).toBe('dataset');
    expect(calls[0].get('pageSize')).toBe('50');

    const detail = await screen.findByRole('region', { name: 'orders' });
    expect(within(detail).getByText('Orders')).toBeInTheDocument();
    expect(within(detail).getByText('One row per customer order, with its status, store and totals.')).toBeInTheDocument();
    expect(within(detail).getByText('retail.public.orders')).toBeInTheDocument();
    expect(within(detail).getByText('order_id')).toBeInTheDocument();
    // The unique keys come from the review row, which the tab sets in an effect after the detail first renders.
    await waitFor(() => expect(within(detail).getByText('order_number').parentElement).toHaveTextContent('Proven unique'));
    await waitFor(() => expect(within(detail).getByText('order_ref').parentElement).toHaveTextContent('Unique in sampled rows'));
    await waitFor(() => expect(within(detail).getByText('order_code').parentElement).toHaveTextContent('Checked on all rows'));
    expect(within(detail).getByText('purchases')).toBeInTheDocument();
    expect(within(detail).getByText('sales orders')).toBeInTheDocument();
    expect(within(detail).getByText('Count orders, not lines.')).toBeInTheDocument();
    // SMQ.16: regenerating needs semantic_models:generate (canGenerate); without it there is no button
    expect(within(detail).queryByRole('button', { name: 'Regenerate this dataset' })).not.toBeInTheDocument();

    const table = await screen.findByRole('table', { name: 'Fields of orders' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(rows[2]).toHaveTextContent('order_dateTimedateDay the customer placed the order.Needs review');
    expect(rows[3]).toHaveTextContent('order_idKeyintegerIdentifier of the order.Accepted');
    expect(rows[1]).toHaveTextContent('No description');
    const fieldCall = calls.find((c) => c.get('kind') === 'field')!;
    expect(fieldCall.get('dataset')).toBe('orders');
    expect(fieldCall.get('pageSize')).toBe('50');
  });

  it('shows why a failed table is missing', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab();
    await user.click(await within(await screen.findByRole('list', { name: 'Datasets of the model' })).findByText('inventory_snapshots'));
    expect(await screen.findByText(/A generation run could not build this table. The warehouse did not answer in time./)).toBeInTheDocument();
  });

  it('searches datasets and fields on the server', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('list', { name: 'Datasets of the model' });
    await user.type(screen.getByRole('searchbox', { name: 'Search datasets and fields' }), 'cust');
    await waitFor(() => expect(calls.some((c) => c.get('kind') === 'dataset' && c.get('q') === 'cust')).toBe(true));
    await waitFor(() => expect(within(datasetList()).queryByText('orders')).not.toBeInTheDocument());
    expect(within(datasetList()).getByText('customers')).toBeInTheDocument();
    // A search hides the failed tables, which are not elements
    expect(within(datasetList()).queryByText('inventory_snapshots')).not.toBeInTheDocument();
  });

  it('renders 300 datasets and 400 fields one page at a time', async () => {
    viewport(1400);
    const user = userEvent.setup();
    datasets = Array.from({ length: 300 }, (_, i) => element({ id: `d-${i}`, key: `t${String(i).padStart(3, '0')}`, name: `t${String(i).padStart(3, '0')}` }));
    fields = Array.from({ length: 400 }, (_, i) => element({ id: `f-${i}`, kind: 'field', key: `t000.c${String(i).padStart(3, '0')}`, name: `c${String(i).padStart(3, '0')}`, dataset: 't000' }));
    const doc = { semantic_model: [{ name: 'big', datasets: datasets.map((d) => ({ name: d.key, source: `db.${d.key}`, fields: d.key === 't000' ? fields.map((f) => ({ name: f.name, expression: expr(f.name) })) : [] })) }] };
    renderTab({ document: doc, lastRun: null });

    const list = await screen.findByRole('list', { name: 'Datasets of the model' });
    expect(within(list).getAllByRole('button')).toHaveLength(50);
    expect(screen.getByText('1–50 of 300')).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Fields of t000' });
    expect(within(table).getAllByRole('row')).toHaveLength(51);
    expect(screen.getByText('1–50 of 400')).toBeInTheDocument();
    expect(calls.every((c) => Number(c.get('pageSize')) <= 100)).toBe(true);

    await user.click(within(screen.getByRole('navigation', { name: 'Pages of fields' })).getByRole('button', { name: 'Go to page 2' }));
    await waitFor(() => expect(screen.getByText('51–100 of 400')).toBeInTheDocument());
    expect(calls.at(-1)!.get('page')).toBe('2');
    await user.click(within(screen.getByRole('navigation', { name: 'Pages of datasets' })).getByRole('button', { name: 'Go to page 6' }));
    await waitFor(() => expect(screen.getByText('251–300 of 300')).toBeInTheDocument());
    expect(within(datasetList()).getAllByRole('button')).toHaveLength(50);
  });

  it('opens a field: every property and the evidence from the data, never a profile value', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByText('order_date'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByRole('heading', { name: 'orders.order_date' })).toBeInTheDocument();
    expect(within(panel).getByLabelText('Display name')).toHaveValue('Order date');
    expect(within(panel).getByLabelText('Description')).toHaveValue('Day the customer placed the order.');
    expect(within(panel).getByText('date')).toBeInTheDocument();
    expect(within(panel).getByText('From the database catalog')).toBeInTheDocument();
    expect(within(panel).getByRole('checkbox', { name: 'Yes' })).toBeChecked();
    expect(within(panel).getByLabelText(/Expression/)).toHaveValue('order_date');
    expect(within(panel).getByText('purchase date')).toBeInTheDocument();
    expect(within(panel).getByLabelText('Instructions for AI')).toHaveValue('Use for "when was it ordered".');
    expect(within(panel).getByLabelText('Examples')).toHaveValue('Orders by month');
    const evidence = within(panel).getByRole('region', { name: 'Evidence from the data' });
    expect(evidence).toHaveTextContent('Distinct values:1,096');
    expect(evidence).toHaveTextContent('Empty:0%');
    expect(evidence).toHaveTextContent('Rows profiled:1,000');
    for (const name of ['Save and accept', 'Save', 'Reject']) expect(within(panel).getByRole('button', { name })).toBeInTheDocument();
  });

  it('saves a form edit with If-Match, then accepts with the new version', async () => {
    viewport(1400);
    const user = userEvent.setup();
    const patches: { url: string; ifMatch: string | null; body: any }[] = [];
    server.use(
      http.patch('*/api/semantic-models/:id', async ({ request }) => {
        patches.push({ url: request.url, ifMatch: request.headers.get('If-Match'), body: await request.json() });
        return HttpResponse.json({ data: { id: MODEL, modelVersion: VERSION + 1 } });
      }),
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request, params }) => {
        patches.push({ url: `element:${params.elementId}`, ifMatch: request.headers.get('If-Match'), body: await request.json() });
        return HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 2, keys: ['orders.order_date'] } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('order_date'));
    const panel = await screen.findByRole('complementary');
    const description = within(panel).getByLabelText('Description');
    await user.clear(description);
    // Pasted, not typed: every key stroke renders the whole panel
    await user.paste('Day the order was placed.');
    await user.click(within(panel).getByLabelText('New synonym'));
    await user.paste('date ordered');
    await user.click(within(panel).getByRole('button', { name: 'Add' }));
    await user.click(within(panel).getByLabelText('Remove purchase date'));
    const instructions = within(panel).getByLabelText('Instructions for AI');
    await user.clear(instructions);
    await user.paste('Prefer ship_date for delivery.');
    await user.click(within(panel).getByRole('button', { name: 'Save and accept' }));

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[0].ifMatch).toBe('"7"');
    const field = patches[0].body.model.semantic_model[0].datasets[0].fields[1];
    expect(field).toMatchObject({
      name: 'order_date',
      description: 'Day the order was placed.',
      ai_context: { synonyms: ['date ordered'], instructions: 'Prefer ship_date for delivery.', examples: ['Orders by month'] },
      dimension: { is_time: true },
    });
    // Knecta values stay where they were
    expect(field.custom_extensions).toEqual(knecta({ data_type: 'date' }));
    expect(patches[1]).toMatchObject({ url: 'element:f-2', ifMatch: '"8"', body: { reviewStatus: 'accepted' } });
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('orders.order_date saved and accepted')).toBeInTheDocument();
  });

  it('sets the number format of a field with no data type, and not for a date (#1489)', async () => {
    viewport(1400);
    const user = userEvent.setup();
    const bodies: any[] = [];
    server.use(
      http.patch('*/api/semantic-models/:id', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: { id: MODEL, modelVersion: VERSION + 1 } });
      }),
    );
    renderTab();
    await user.click(await screen.findByText('order_date'));
    let panel = await screen.findByRole('complementary');
    expect(within(panel).queryByRole('region', { name: 'Number format' })).not.toBeInTheDocument();
    await user.click(screen.getByText('legacy_flag'));
    panel = await screen.findByRole('complementary');
    const section = await within(panel).findByRole('region', { name: 'Number format' });
    await user.click(within(section).getByRole('combobox', { name: 'Kind' }));
    await user.click(await screen.findByRole('option', { name: 'Percent' }));
    expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(panel).toHaveTextContent('Choose how the value is stored to save.');
    await user.click(within(section).getByRole('radio', { name: '12.5 means 12.5%' }));
    await user.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    const field = bodies[0].model.semantic_model[0].datasets[0].fields[2];
    expect(field.custom_extensions).toEqual(knecta({ number_format: { kind: 'percent', decimals: 1, percent_scale: 'percent' } }));
  });

  it('lists the problems of a 422 and offers Reload on a stale version', async () => {
    viewport(1400);
    const user = userEvent.setup();
    let answer: 'stale' | 'invalid' = 'invalid';
    server.use(
      http.patch('*/api/semantic-models/:id', () =>
        answer === 'invalid'
          ? HttpResponse.json({ code: 'OSSIE_SCHEMA_INVALID', message: 'Invalid', details: { problems: [{ pointer: '/semantic_model/0/datasets/0/fields/1/label', message: 'must be string' }] } }, { status: 422 })
          : HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 }),
      ),
    );
    const { onReload } = renderTab();
    await user.click(await screen.findByText('order_date'));
    const panel = await screen.findByRole('complementary');
    await user.type(within(panel).getByLabelText('Display name'), ' x');
    await user.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(await within(panel).findByText('/semantic_model/0/datasets/0/fields/1/label: must be string')).toBeInTheDocument();

    answer = 'stale';
    await user.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(await within(panel).findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
  });

  it('asks before leaving a field with unsaved changes', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByText('order_date'));
    const panel = await screen.findByRole('complementary');
    await user.type(within(panel).getByLabelText('Display name'), ' changed');
    await user.click(within(screen.getByRole('table', { name: 'Fields of orders' })).getByText('order_id'));
    const dialog = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(screen.getByRole('complementary')).getByRole('heading', { name: 'orders.order_date' })).toBeInTheDocument();
    expect(within(screen.getByRole('complementary')).getByLabelText('Display name')).toHaveValue('Order date changed');

    await user.click(within(screen.getByRole('table', { name: 'Fields of orders' })).getByText('order_id'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await within(screen.getByRole('complementary')).findByRole('heading', { name: 'orders.order_id' })).toBeInTheDocument();
  });

  it('marks an Ossie schema problem on its line in the YAML tab', async () => {
    viewport(1400);
    const user = userEvent.setup();
    server.use(
      http.post('*/api/semantic-models/validate', async ({ request }) => {
        const body = (await request.json()) as any;
        const label = body.model.semantic_model[0].datasets[0].fields[1].label;
        const invalid = typeof label !== 'string';
        return HttpResponse.json({
          data: {
            isValid: !invalid,
            fatalIssues: [],
            fixedIssues: [],
            warnings: [],
            problems: invalid ? [{ pointer: '/semantic_model/0/datasets/0/fields/1/label', message: 'must be string' }] : [],
          },
        });
      }),
    );
    renderTab();
    await user.click(await screen.findByText('order_date'));
    const panel = await screen.findByRole('complementary');
    await user.click(within(panel).getByRole('tab', { name: 'YAML' }));
    expect(code(panel).value).toContain('name: order_date');
    const text = code(panel).value.replace('label: Order date', 'label:\n  - 1');
    fireEvent.change(code(panel), { target: { value: text } });
    const problems = await within(panel).findByTestId('yaml-problems', {}, { timeout: 3000 });
    const line = text.split('\n').findIndex((l) => l.startsWith('label:')) + 1;
    expect(problems).toHaveTextContent(`line ${line}`);
    expect(problems).toHaveTextContent('must be string');
    expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('is read-only without semantic_models:write', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab({ canWrite: false });
    expect(await screen.findByText(/Changing it needs “Can edit” access/)).toBeInTheDocument();
    const detail = await screen.findByRole('region', { name: 'orders' });
    expect(within(detail).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    await user.click(await screen.findByText('order_date'));
    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByLabelText('Display name')).toHaveAttribute('readonly');
    expect(within(panel).getByRole('checkbox', { name: 'Yes' })).toBeDisabled();
    expect(within(panel).queryByRole('textbox', { name: 'New synonym' })).not.toBeInTheDocument();
    for (const name of ['Save and accept', 'Save', 'Reject']) expect(within(panel).queryByRole('button', { name })).not.toBeInTheDocument();
    await user.click(within(panel).getByRole('tab', { name: 'YAML' }));
    expect(code(panel)).toHaveAttribute('readonly');
  });

  it('reopens an accepted field with If-Match; no Reopen on a field still to review (SMS.7)', async () => {
    viewport(1400);
    const user = userEvent.setup();
    const patches: { url: string; ifMatch: string | null; body: unknown }[] = [];
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request, params }) => {
        patches.push({ url: `element:${params.elementId}`, ifMatch: request.headers.get('If-Match'), body: await request.json() });
        return HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 1, keys: ['orders.order_id'] } });
      }),
    );
    const { onChanged } = renderTab();
    await user.click(await screen.findByText('order_date'));
    expect(within(await screen.findByRole('complementary')).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();

    await user.click(within(screen.getByRole('table', { name: 'Fields of orders' })).getByText('order_id'));
    const panel = await screen.findByRole('complementary');
    await waitFor(() => expect(within(panel).getByRole('heading', { name: 'orders.order_id' })).toBeInTheDocument());
    await user.click(within(panel).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(patches).toEqual([{ url: 'element:f-3', ifMatch: '"7"', body: { reviewStatus: 'needs_review' } }]));
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('orders.order_id reopened for review')).toBeInTheDocument();
  });

  it('reopens an accepted dataset, and shows the stale message with Reload on a 409', async () => {
    viewport(1400);
    const user = userEvent.setup();
    let answer: 'ok' | 'stale' = 'stale';
    const sent: { body: unknown; ifMatch: string | null }[] = [];
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request }) => {
        sent.push({ body: await request.json(), ifMatch: request.headers.get('If-Match') });
        return answer === 'stale'
          ? HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 })
          : HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 1, keys: ['customers'] } });
      }),
    );
    const { onChanged, onReload } = renderTab({}, `/semantic-models/${MODEL}/datasets?dataset=customers`);
    const detail = await screen.findByRole('region', { name: 'customers' });
    // The orders dataset still waits for review: no Reopen there
    await user.click(await within(detail).findByRole('button', { name: 'Reopen' }));
    const alert = await within(detail).findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model since you opened it');
    expect(onChanged).not.toHaveBeenCalled();
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();

    answer = 'ok';
    await user.click(within(detail).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(sent[1]).toEqual({ body: { reviewStatus: 'needs_review' }, ifMatch: '"7"' }));
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('customers reopened for review')).toBeInTheDocument();
  });

  it('shows no Reopen on a dataset still to review, and shows it on an accepted field', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab();
    const orders = await screen.findByRole('region', { name: 'orders' });
    expect(within(orders).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole('table', { name: 'Fields of orders' })).getByText('order_id'));
    expect(within(await screen.findByRole('complementary')).getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
  });

  it('hides Reopen on accepted datasets and fields without semantic_models:write', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab({ canWrite: false }, `/semantic-models/${MODEL}/datasets?dataset=customers`);
    const detail = await screen.findByRole('region', { name: 'customers' });
    await waitFor(() => expect(within(detail).getByText('Accepted')).toBeInTheDocument());
    expect(within(detail).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();

    // An accepted field neither
    await user.click(within(screen.getByRole('list', { name: 'Datasets of the model' })).getByText('orders'));
    await user.click(within(await screen.findByRole('table', { name: 'Fields of orders' })).getByText('order_id'));
    const panel = await screen.findByRole('complementary');
    await waitFor(() => expect(within(panel).getByRole('heading', { name: 'orders.order_id' })).toBeInTheDocument());
    expect(within(panel).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
  });

  it('reopens a rejected dataset, which is not in the model', async () => {
    viewport(1400);
    const user = userEvent.setup();
    datasets = [DATASETS[0], element({ id: 'd-2', key: 'customers', name: 'customers', dataset: 'customers', reviewStatus: 'rejected', inModel: false })];
    serve();
    let sent: { url: string; body: unknown; ifMatch: string | null } | null = null;
    server.use(
      http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request, params }) => {
        sent = { url: String(params.elementId), body: await request.json(), ifMatch: request.headers.get('If-Match') };
        return HttpResponse.json({ data: { changed: 1, modelVersion: VERSION + 1, keys: ['customers'] } });
      }),
    );
    const doc = makeDocument();
    doc.semantic_model[0].datasets = doc.semantic_model[0].datasets.filter((d) => d.name !== 'customers');
    const { onChanged } = renderTab({ document: doc }, `/semantic-models/${MODEL}/datasets?dataset=customers`);
    const detail = await screen.findByRole('region', { name: 'customers' });
    expect(await within(detail).findByText(/This dataset was rejected, so it is not in the model.*Reopen it to put it back/)).toBeInTheDocument();
    await user.click(within(detail).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(sent).toEqual({ url: 'd-2', body: { reviewStatus: 'needs_review' }, ifMatch: '"7"' }));
    expect(onChanged).toHaveBeenCalled();
  });

  it('edits a dataset through its form', async () => {
    viewport(1400);
    const user = userEvent.setup();
    let body: any = null;
    let ifMatch: string | null = null;
    server.use(
      http.put('*/api/semantic-models/:id/elements/:elementId', async ({ request, params }) => {
        body = await request.json();
        ifMatch = request.headers.get('If-Match');
        return HttpResponse.json({
          data: { modelVersion: VERSION + 1, element: { id: params.elementId, kind: 'dataset', key: 'orders', name: 'orders', reviewStatus: 'needs_review', checkStatus: 'not_checked' }, dependents: [] },
        });
      }),
    );
    const { onChanged } = renderTab();
    const detail = await screen.findByRole('region', { name: 'orders' });
    await user.click(within(detail).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit orders' });
    const synonyms = within(dialog).getByLabelText('Synonyms');
    await user.type(synonyms, 'tickets, returns desk{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(ifMatch).toBe('"7"');
    expect(body.fragment.name).toBe('orders');
    expect(body.fragment.ai_context).toEqual({ synonyms: ['purchases', 'sales orders', 'tickets', 'returns desk'], instructions: 'Count orders, not lines.' });
  });

  it('on a phone shows the list, then the dataset with its fields as cards, and the field full screen', async () => {
    viewport(390);
    const user = userEvent.setup();
    renderTab();
    const list = await screen.findByRole('list', { name: 'Datasets of the model' });
    expect(screen.queryByRole('region', { name: 'orders' })).not.toBeInTheDocument();
    await user.click(within(list).getByText('orders'));
    expect(await screen.findByRole('region', { name: 'orders' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Datasets of the model' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Open orders.order_date' }));
    const drawer = await screen.findByRole('presentation');
    expect(within(drawer).getByRole('heading', { name: 'orders.order_date' })).toBeInTheDocument();
    await user.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'orders.order_date' })).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'All datasets' }));
    expect(await screen.findByRole('list', { name: 'Datasets of the model' })).toBeInTheDocument();
  });

  // SMQ.16 (#324)
  it('regenerates the open dataset, retries a failed table and all of them, with semantic_models:generate', async () => {
    viewport(1400);
    const user = userEvent.setup();
    const onRegenerate = vi.fn();
    const failedTables = [{ table: 'public.inventory_snapshots', reasonCode: 'timeout', message: 'timed out', runId: 'run-0' }];
    renderTab({ canGenerate: true, onRegenerate, failedTables, lastRun: null });

    const detail = await screen.findByRole('region', { name: 'orders' });
    await user.click(within(detail).getByRole('button', { name: 'Regenerate this dataset' }));
    expect(onRegenerate).toHaveBeenLastCalledWith({ scope: 'datasets', datasets: ['orders'] });

    await user.click(screen.getByRole('button', { name: 'Retry the failed table' }));
    expect(onRegenerate).toHaveBeenLastCalledWith({ scope: 'failed_tables' });

    await user.click(within(datasetList()).getByText('inventory_snapshots'));
    await user.click(await screen.findByRole('button', { name: 'Retry this table' }));
    expect(onRegenerate).toHaveBeenLastCalledWith({ scope: 'failed_tables', tables: ['public.inventory_snapshots'] });
  });

  it('marks elements with a regenerated version waiting and shows the dataset notice', async () => {
    viewport(1400);
    datasets = [{ ...DATASETS[0], reviewStatus: 'accepted', regeneratedProposal: { runId: 'run-9', summary: {} } }, DATASETS[1]];
    fields = [FIELDS[0], FIELDS[1], { ...FIELDS[2], regeneratedProposal: { runId: 'run-9', summary: {} } }];
    renderTab({ lastRun: null });
    const list = await screen.findByRole('list', { name: 'Datasets of the model' });
    expect(within(list).getAllByRole('button')[0]).toHaveTextContent('ordersNew version available');
    const detail = await screen.findByRole('region', { name: 'orders' });
    expect(await within(detail).findByText(/A regeneration produced a different version of this dataset/)).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Fields of orders' });
    expect(within(table).getAllByRole('row')[3]).toHaveTextContent('New version available');
  });
});

/** #647: a dataset says which connection it is on, only when there are several. */
describe('connection of a dataset', () => {
  const sales = { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'retail' };
  const ops = { key: 'ops', connectionId: 'c-2', connectionName: 'Operations Snowflake', dbType: 'snowflake', databaseName: 'OPS' };

  it('names it with several connections', async () => {
    mockViewportWidth(1440);
    serve();
    renderTab({ sources: [sales, ops] }, `/semantic-models/${MODEL}/datasets?dataset=orders`);
    const detail = await screen.findByRole('region', { name: 'orders' });
    expect(within(detail).getByText('Connection')).toBeInTheDocument();
    expect(within(detail).getByText('Sales Postgres')).toBeInTheDocument();
  });

  it('shows nothing about it with one', async () => {
    mockViewportWidth(1440);
    serve();
    renderTab({ sources: [sales] }, `/semantic-models/${MODEL}/datasets?dataset=orders`);
    const detail = await screen.findByRole('region', { name: 'orders' });
    expect(within(detail).queryByText('Connection')).not.toBeInTheDocument();
    expect(within(detail).queryByText('Sales Postgres')).not.toBeInTheDocument();
  });

  const onOps = (name: string) => ({ name, source: `OPS.public.${name}`, fields: [], custom_extensions: knecta({ source_key: 'ops' }) });
  const withOps = (...names: string[]) => {
    const document = makeDocument();
    document.semantic_model[0].datasets.push(...(names.map(onOps) as unknown as (typeof document.semantic_model)[0]['datasets']));
    return document;
  };
  const choose = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(screen.getByRole('combobox', { name: 'Connection' }));
    await user.click(await screen.findByRole('option', { name }));
  };
  const names = () => within(screen.getByRole('list', { name: 'Datasets of the model' })).getAllByRole('button').map((b) => b.textContent);

  it('keeps the datasets of one connection over every page of the list, not only the page on screen', async () => {
    const user = userEvent.setup();
    mockViewportWidth(1440);
    serve();
    // 120 datasets of the first connection come before the only two of the second
    datasets = [
      ...Array.from({ length: 120 }, (_, i) => element({ id: `s-${i}`, key: `s_${i}`, name: `s_${i}`, summary: { source: `retail.public.s_${i}` } })),
      ...['returns', 'suppliers'].map((name) => element({ id: name, key: name, name, summary: { source: `OPS.public.${name}` } })),
    ];
    const failed = [
      { table: 'public.shipments', sourceKey: 'ops', reasonCode: 'timeout', message: 'x' },
      { table: 'public.stores', sourceKey: 'sales', reasonCode: 'timeout', message: 'x' },
    ];
    try {
      renderTab({ sources: [sales, ops], document: withOps('returns', 'suppliers'), failedTables: failed });
      expect(await screen.findByText('1–50 of 122')).toBeInTheDocument();
      await choose(user, 'Operations Snowflake');
      expect(await screen.findByText('1–2 of 2')).toBeInTheDocument();
      expect(names().map((t) => t?.split('Operations')[0])).toEqual(['returns', 'suppliers', 'shipments']);
      const read = calls.filter((c) => c.get('kind') === 'dataset' && c.get('pageSize') === '100');
      expect(read.map((c) => c.get('page'))).toEqual(['1', '2']);

      await choose(user, 'All connections');
      expect(await screen.findByText('1–50 of 122')).toBeInTheDocument();
    } finally {
      datasets = DATASETS;
    }
  });

  it('offers the datasets it cannot place as a choice of their own', async () => {
    const user = userEvent.setup();
    mockViewportWidth(1440);
    serve();
    datasets = [...DATASETS, element({ id: 'lost', key: 'lost', name: 'lost', reviewStatus: 'rejected', inModel: false, summary: { source: 'elsewhere.public.lost' } })];
    try {
      renderTab({ sources: [sales, ops], failedTables: [] });
      await screen.findByText('1–3 of 3');
      await choose(user, 'Not known');
      expect(await screen.findByText('1–1 of 1')).toBeInTheDocument();
      expect(names()[0]).toContain('lost');
      await choose(user, 'Operations Snowflake');
      expect(await screen.findByText('No dataset is on this connection.')).toBeInTheDocument();
    } finally {
      datasets = DATASETS;
    }
  });

  it('has no filter with one connection', async () => {
    mockViewportWidth(1440);
    serve();
    renderTab({ sources: [sales] });
    await screen.findByRole('list', { name: 'Datasets of the model' });
    expect(screen.queryByRole('combobox', { name: 'Connection' })).not.toBeInTheDocument();
  });
});

/** #673: a dataset whose source is a query, on the screens that read one. */
describe('DatasetsReviewTab, a dataset from a query', () => {
  const QUERY = 'SELECT o.order_id, c.name FROM public.orders o JOIN public.customers c ON c.customer_id = o.customer_id';
  const withQuery = () => {
    const document = makeDocument();
    document.semantic_model[0].datasets.push({
      name: 'order_names',
      source: QUERY,
      primary_key: ['order_id'],
      custom_extensions: knecta({ source_kind: 'query' }),
      fields: [{ name: 'order_id', expression: expr('order_id') }],
    } as never);
    return document;
  };
  const FAILED = [{ table: '(query).order_names', sourceKind: 'query' as const, dataset: 'order_names', reasonCode: 'query_table_missing', message: 'gone', runId: 'run-0' }];

  beforeEach(() => {
    datasets = [...DATASETS, element({ id: 'd-3', key: 'order_names', name: 'order_names', dataset: 'order_names' })];
    fields = FIELDS;
    serve();
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it('keeps a failed query dataset as the dataset it is, and regenerates it by its name', async () => {
    viewport(1400);
    const user = userEvent.setup();
    const onRegenerate = vi.fn();
    renderTab({ document: withQuery(), canGenerate: true, onRegenerate, failedTables: FAILED, lastRun: null });

    const list = await screen.findByRole('list', { name: 'Datasets of the model' });
    // One row, marked failed: never a second row for a table that does not exist
    await waitFor(() => expect(within(list).getAllByRole('button')).toHaveLength(3));
    expect(list).not.toHaveTextContent('(query)');
    await user.click(within(list).getByText('order_names'));

    const detail = await screen.findByRole('region', { name: 'order_names' });
    expect(detail).toHaveTextContent('The last generation run could not describe this dataset again from its query. The query reads a table that no longer exists.');
    expect(detail).not.toHaveTextContent('(query)');
    await user.click(within(detail).getByRole('button', { name: 'Regenerate this dataset' }));
    expect(onRegenerate).toHaveBeenLastCalledWith({ scope: 'datasets', datasets: ['order_names'] });
  });

  it('opens the editor of the dataset a link with ?edit=1 names', async () => {
    viewport(1400);
    renderTab({ document: withQuery() }, `/semantic-models/${MODEL}/datasets?dataset=orders&edit=1`);
    expect(await screen.findByRole('dialog', { name: 'Edit orders' })).toBeInTheDocument();
  });

  it('opens the editor on the query step for a link with ?edit=query ("Edit query" of Schema changes), once', async () => {
    viewport(1400);
    const user = userEvent.setup();
    renderTab({ document: withQuery(), source: { connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'retail' } as never }, `/semantic-models/${MODEL}/datasets?dataset=order_names&edit=query`);
    expect(await screen.findByRole('heading', { name: 'Edit the query of order_names' })).toBeInTheDocument();
    // Under the query step is the editor of the dataset; closing the step leaves it, and the link does not open it again
    await user.click(within(screen.getAllByRole('dialog').slice(-1)[0]).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Edit the query of order_names' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Edit order_names' })).toBeInTheDocument();
  });

  it('opens the editor alone for a table dataset, whatever the link says', async () => {
    viewport(1400);
    renderTab({ document: withQuery() }, `/semantic-models/${MODEL}/datasets?dataset=orders&edit=query`);
    expect(await screen.findByRole('dialog', { name: 'Edit orders' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Edit the query of/ })).not.toBeInTheDocument();
  });

  it('names what a retry of every failure is about: the dataset, or tables and queries', async () => {
    viewport(1400);
    const onRegenerate = vi.fn();
    const { unmount } = render(
      <DatasetsReviewTab modelId={MODEL} document={withQuery()} modelVersion={VERSION} lastRun={null} canWrite canGenerate onRegenerate={onRegenerate} failedTables={FAILED} onChanged={vi.fn()} onReload={vi.fn()} />,
      { wrapperOptions: { route: `/semantic-models/${MODEL}/datasets` } },
    );
    expect(await screen.findByRole('button', { name: 'Retry order_names' })).toBeInTheDocument();
    unmount();
    renderTab({ document: withQuery(), canGenerate: true, onRegenerate, lastRun: null, failedTables: [...FAILED, { table: 'public.inventory_snapshots', reasonCode: 'timeout', message: 'timed out', runId: 'run-0' }] });
    expect(await screen.findByRole('button', { name: 'Retry 2 failed tables and queries' })).toBeInTheDocument();
  });

  it('opens no editor from the link without the write permission', async () => {
    viewport(1400);
    renderTab({ document: withQuery(), canWrite: false }, `/semantic-models/${MODEL}/datasets?dataset=orders&edit=1`);
    await screen.findByRole('region', { name: 'orders' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('DatasetsReviewTab: order and source (#1350)', () => {
  beforeEach(() => {
    datasets = DATASETS;
    fields = FIELDS;
    serve();
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it('stays on page 2 when no search was typed (#1350)', async () => {
    viewport(1400);
    datasets = Array.from({ length: 60 }, (_, i) => element({ id: `d-${i}`, key: `t${i}`, name: `t${i}` }));
    renderTab({ lastRun: null });
    const page = () => calls.filter((c) => c.get('kind') === 'dataset').at(-1)!.get('page');
    fireEvent.click(within(await screen.findByRole('navigation', { name: 'Pages of datasets' })).getByRole('button', { name: 'Go to page 2' }));
    await waitFor(() => expect(page()).toBe('2'));

    // A letter typed and deleted at once is no search either.
    const box = screen.getByRole('searchbox', { name: 'Search datasets and fields' });
    fireEvent.change(box, { target: { value: 'x' } });
    fireEvent.change(box, { target: { value: '' } });
    await new Promise((done) => setTimeout(done, 450)); // past the search delay
    expect(page()).toBe('2');
  });

  it('asks for review order by default, offers Name, and filters each list on its own (#1350)', async () => {
    viewport(1400);
    const user = userEvent.setup();
    datasets = Array.from({ length: 60 }, (_, i) => element({ id: `d-${i}`, key: i === 0 ? 'orders' : `t${i}`, name: i === 0 ? 'orders' : `t${i}` }));
    renderTab({ lastRun: null });
    await screen.findByRole('table', { name: 'Fields of orders' });
    const last = (kind: string) => Object.fromEntries(calls.filter((c) => c.get('kind') === kind).at(-1)!);
    expect(last('dataset')).toMatchObject({ sort: 'review' });
    expect(last('field')).toMatchObject({ sort: 'review' });
    expect(last('dataset').source).toBeUndefined();
    expect(last('field').source).toBeUndefined();

    await user.click(within(screen.getByRole('navigation', { name: 'Pages of datasets' })).getByRole('button', { name: 'Go to page 2' }));
    await waitFor(() => expect(last('dataset').page).toBe('2'));
    await user.click(screen.getByRole('combobox', { name: 'Order' }));
    await user.click(await screen.findByRole('option', { name: 'Name' }));
    await waitFor(() => expect(last('dataset')).toMatchObject({ sort: 'name', page: '1' }));
    await waitFor(() => expect(last('field')).toMatchObject({ sort: 'name' }));

    await user.click(screen.getByRole('checkbox', { name: 'No source beyond names, datasets' }));
    await waitFor(() => expect(last('dataset')).toMatchObject({ source: 'names_only', page: '1' }));
    expect(last('field').source).toBeUndefined();

    await user.click(screen.getByRole('checkbox', { name: 'No source beyond names, fields' }));
    await waitFor(() => expect(last('field')).toMatchObject({ source: 'names_only', sort: 'name' }));
  });

  it('reads the order and both filters from the address, and says when a filter leaves nothing (#1350)', async () => {
    viewport(1400);
    fields = [];
    renderTab({}, `/semantic-models/${MODEL}/datasets?sort=name&fieldSource=names_only`);
    expect(await screen.findByText('Every field of this dataset has a source beyond its name.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'No source beyond names, fields' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'No source beyond names, datasets' })).not.toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Order' })).toHaveTextContent('Name');
    expect(calls.find((c) => c.get('kind') === 'dataset')!.get('source')).toBeNull();
    expect(calls.find((c) => c.get('kind') === 'field')!.get('source')).toBe('names_only');
  });

  it('says when every dataset has a source, and hides the failed tables then (#1350)', async () => {
    viewport(1400);
    datasets = [];
    renderTab({}, `/semantic-models/${MODEL}/datasets?source=names_only`);
    expect(await screen.findByText('Every dataset here has a source beyond its names.')).toBeInTheDocument();
    expect(screen.queryByText('inventory_snapshots')).not.toBeInTheDocument();
  });

  it('says where each dataset and field comes from, and nothing for a row that does not say (#1350)', async () => {
    viewport(1400);
    datasets = [{ ...DATASETS[0], provenance: [{ kind: 'query_history', statements: 14 }] }, DATASETS[1]];
    fields = [{ ...FIELDS[0], provenance: null }, FIELDS[1]];
    renderTab();
    const table = await screen.findByRole('table', { name: 'Fields of orders' });
    expect(within(datasetList()).getAllByRole('button')[0]).toHaveTextContent('Seen in 14 queries');
    expect(within(datasetList()).getAllByRole('button')[1]).toHaveTextContent(/^customersReviewed$/);
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('From names only');
    expect(rows[2]).not.toHaveTextContent('From names only');
  });
});
