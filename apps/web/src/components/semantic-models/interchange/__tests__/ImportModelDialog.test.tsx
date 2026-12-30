import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { ImportModelDialog } from '../ImportModelDialog';
import type { ImportResult } from '../../../../services/semanticModelInterchange';

const DOC = `semantic_model:
  - name: retail_sales
    datasets:
      - name: orders
        source: public.orders
      - name: products
        source: public.products
`;

const none = { added: [], changed: [], removed: [] };
const zero = { added: 0, changed: 0, removed: 0 };

const DRY: ImportResult = {
  dryRun: true,
  mode: 'replace',
  valid: true,
  problems: [],
  warnings: [
    {
      source: 'knecta',
      severity: 'warning',
      code: 'SOURCE_NOT_FOUND',
      pointer: '/semantic_model/0/datasets/1/source',
      message: 'Source public.products was not found on the connection',
      element: { kind: 'dataset', key: 'products' },
    },
  ],
  fixedIssues: [],
  diff: {
    dataset: { added: ['products'], changed: ['orders'], removed: ['notes'] },
    field: { added: [], changed: ['orders.amount'], removed: [] },
    relationship: none,
    metric: none,
  },
  counts: {
    dataset: { added: 1, changed: 1, removed: 1 },
    field: { added: 0, changed: 1, removed: 0 },
    relationship: zero,
    metric: zero,
    total: { added: 1, changed: 2, removed: 1 },
  },
  modelChanged: false,
  documentChanged: true,
  sources: { status: 'checked', checked: 2, missing: [{ dataset: 'products', source: 'public.products', pointer: '/semantic_model/0/datasets/1/source' }], unchecked: [] },
  specVersion: '0.1.1',
  impact: { concepts: [], verifiedQueries: 0, ontologiesToRebuild: [], hidden: { concepts: 0, verifiedQueries: 0, ontologies: 0 } },
  modelVersion: 4,
};

function setup(over: Partial<Parameters<typeof ImportModelDialog>[0]> = {}) {
  const props = { open: true, modelId: 'model-1', modelVersion: 4, onClose: vi.fn(), onImported: vi.fn(), onReload: vi.fn(), ...over };
  render(<ImportModelDialog {...props} />);
  return props;
}

async function paste(user: ReturnType<typeof userEvent.setup>, text = DOC) {
  await user.click(screen.getByRole('button', { name: 'Paste text' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Ossie document text' }), { target: { value: text } });
}

describe('ImportModelDialog (SMQ.15)', () => {
  let requests: { body: any; ifMatch: string | null }[];

  beforeEach(() => {
    requests = [];
  });

  function serve(dry: ImportResult = DRY, applied?: () => Response) {
    server.use(
      http.post('*/api/semantic-models/model-1/import', async ({ request }) => {
        const body = (await request.json()) as any;
        requests.push({ body, ifMatch: request.headers.get('if-match') });
        if (!body.dryRun && applied) return applied();
        return HttpResponse.json({ data: { ...dry, dryRun: body.dryRun, mode: body.mode } });
      }),
    );
  }

  it('says which concepts lose their data before the import, and on the button (#1512)', async () => {
    serve({
      ...DRY,
      impact: {
        ...DRY.impact,
        concepts: [{ ontologyId: 'o-1', ontologyName: 'Retail', name: 'note', displayName: 'Note', reason: 'table_removed', table: 'notes' }],
      },
    });
    setup();
    const user = userEvent.setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    expect(await screen.findByRole('region', { name: 'Concepts that lose their data' })).toHaveTextContent('1 concept loses its data in the ontology Retail.');
    expect(screen.queryByRole('button', { name: 'Apply import' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import and affect 1 concept' }));
    await waitFor(() => expect(requests.map((r) => r.body.dryRun)).toEqual([true, false]));
  });

  it('explains that merge never removes, and applies only after a dry run', async () => {
    setup();
    expect(screen.getByRole('radio', { name: /Merge never removes an element/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Replace: the document becomes the model/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Dry run' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Apply import' })).toBeDisabled();
  });

  it('runs a dry run without If-Match and shows the counts and keys per kind, and the source warning', async () => {
    const user = userEvent.setup();
    serve();
    setup();
    await paste(user);
    await user.click(screen.getByRole('radio', { name: /Replace/ }));
    await user.click(screen.getByRole('button', { name: 'Dry run' }));

    const preview = await screen.findByTestId('import-preview');
    expect(requests[0].body).toEqual({ document: DOC, format: 'yaml', mode: 'replace', dryRun: true });
    expect(requests[0].ifMatch).toBeNull();
    expect(preview).toHaveTextContent('Dry run · nothing is saved yet');
    expect(preview).toHaveTextContent('1 element added, 2 changed, 1 removed');

    const table = within(preview).getByRole('table', { name: 'Changes per kind' });
    const datasets = within(table).getByRole('row', { name: /Datasets/ });
    expect(within(datasets).getAllByRole('cell').map((c) => c.textContent)).toEqual(['1', '1', '1']);
    expect(within(preview).getByText('notes')).toBeInTheDocument();
    expect(within(preview).getByText('orders.amount')).toBeInTheDocument();

    // A missing source is a warning, located in the pasted text
    expect(within(preview).getByTestId('import-source-check')).toHaveTextContent('1 dataset source not found on the connection.');
    const warnings = within(preview).getByRole('list', { name: 'Import warnings' });
    expect(within(warnings).getByText('line 7')).toBeInTheDocument();
    // products would be added by the import: no jump to it
    expect(within(warnings).queryByRole('link')).not.toBeInTheDocument();
    expect(within(warnings).getByText('(dataset products)')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Apply import' })).toBeEnabled();
  });

  it('shows an inconclusive source check as inconclusive, never as found', async () => {
    const user = userEvent.setup();
    serve({
      ...DRY,
      warnings: [],
      sources: { status: 'inconclusive', checked: 0, missing: [], unchecked: [{ dataset: 'orders', source: 'public.orders', pointer: '/x', reason: 'listing_failed' }] },
    });
    setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    const check = await screen.findByTestId('import-source-check');
    expect(check).toHaveTextContent('Source check inconclusive: 1 source could not be looked up.');
    expect(check).not.toHaveTextContent(/All .* found/);
  });

  it('applies with If-Match after the dry run and reports the result', async () => {
    const user = userEvent.setup();
    serve(DRY, () => HttpResponse.json({ data: { ...DRY, dryRun: false, modelVersion: 5 } }));
    const props = setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await screen.findByTestId('import-preview');
    await user.click(screen.getByRole('button', { name: 'Apply import' }));

    await waitFor(() => expect(props.onImported).toHaveBeenCalledWith(expect.objectContaining({ dryRun: false, modelVersion: 5 })));
    expect(requests[1].body).toEqual({ document: DOC, format: 'yaml', mode: 'merge', dryRun: false });
    expect(requests[1].ifMatch).toBe('"4"');
    expect(props.onClose).toHaveBeenCalled();
  });

  it('needs a new dry run when the input changes', async () => {
    const user = userEvent.setup();
    serve();
    setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await screen.findByTestId('import-preview');
    await user.click(screen.getByRole('radio', { name: /JSON/ }));
    expect(screen.queryByTestId('import-preview')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply import' })).toBeDisabled();
  });

  it('lists the problems of an invalid document with pointers and keeps Apply disabled', async () => {
    const user = userEvent.setup();
    serve({
      ...DRY,
      valid: false,
      diff: null,
      counts: null,
      warnings: [],
      problems: [{ source: 'ossie', severity: 'error', pointer: '/semantic_model/0/datasets/0/source', message: 'must be string', element: { kind: 'dataset', key: 'orders' } }],
    });
    setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    const list = await screen.findByRole('list', { name: 'Import problems' });
    expect(within(list).getByText('/semantic_model/0/datasets/0/source')).toBeInTheDocument();
    expect(within(list).getByText('Ossie schema')).toBeInTheDocument();
    expect(within(list).getByText('line 5')).toBeInTheDocument();
    expect(screen.getByText(/The document has errors/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply import' })).toBeDisabled();
  });

  it('shows a refused document (422) with its problems', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/semantic-models/model-1/import', () =>
        HttpResponse.json(
          {
            code: 'IMPORT_UNREADABLE',
            message: 'The document is not valid YAML',
            details: { problems: [{ source: 'parse', severity: 'error', pointer: '', message: 'bad indentation of a mapping entry', line: 3, column: 5 }] },
          },
          { status: 422 },
        ),
      ),
    );
    setup();
    await paste(user, 'a: [\n');
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    expect(await screen.findByText('The document is not valid YAML')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Import problems' });
    expect(within(list).getByText('line 3, column 5')).toBeInTheDocument();
  });

  it('offers a reload when the model changed since the page loaded (409)', async () => {
    const user = userEvent.setup();
    serve(DRY, () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 }));
    const props = setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await screen.findByTestId('import-preview');
    await user.click(screen.getByRole('button', { name: 'Apply import' }));
    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(props.onReload).toHaveBeenCalled();
    expect(props.onImported).not.toHaveBeenCalled();
  });

  it('says when the document would change nothing', async () => {
    const user = userEvent.setup();
    serve({ ...DRY, warnings: [], documentChanged: false, counts: { dataset: zero, field: zero, relationship: zero, metric: zero, total: zero }, diff: { dataset: none, field: none, relationship: none, metric: none } });
    setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    expect(await screen.findByText(/importing it would change nothing/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply import' })).toBeDisabled();
  });

  it('reads a chosen file and takes its format from the extension', async () => {
    const user = userEvent.setup();
    serve();
    setup();
    const file = new File(['{"semantic_model": []}'], 'model.json', { type: 'application/json' });
    await user.upload(screen.getByLabelText('Ossie document file'), file);
    expect(await screen.findByText('model.json')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'JSON' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await screen.findByTestId('import-preview');
    expect(requests[0].body).toMatchObject({ document: '{"semantic_model": []}', format: 'json', fileName: 'model.json' });
  });

  it('sends a long file name cut to 200 characters, and none once the text is pasted', async () => {
    const user = userEvent.setup();
    serve();
    setup();
    await user.upload(screen.getByLabelText('Ossie document file'), new File(['{"semantic_model": []}'], `${'v'.repeat(240)}.json`, { type: 'application/json' }));
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.fileName).toBe('v'.repeat(200));
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].body).not.toHaveProperty('fileName');
  });

  it('is full screen on a phone', () => {
    const restore = mockViewportWidth(390);
    try {
      setup();
      expect(screen.getByRole('dialog').className).toMatch(/FullScreen/);
    } finally {
      restore();
    }
  });
  it('says a 0.3 document was read and what is left out, by reason, and still applies', async () => {
    const user = userEvent.setup();
    serve({
      ...DRY,
      specVersion: '0.3.0.dev0',
      lossy: [
        { pointer: '/a', code: 'label_dropped', element: { kind: 'field', key: 'orders.amount_label' } },
        { pointer: '/b', code: 'label_dropped', element: { kind: 'field', key: 'orders.status_label' } },
        { pointer: '/c', code: 'group_labels_dropped', element: null },
      ],
    });
    setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).getByTestId('ossie-03-version')).toHaveTextContent('Ossie 0.3.0.dev0 document');
    expect(within(preview).getByTestId('ossie-03-version')).toHaveTextContent('The model is stored as Ossie 0.1.1.');
    const leftOut = within(preview).getByTestId('ossie-03-left-out');
    expect(leftOut).toHaveTextContent('3 items will be left out');
    const [labels, groups] = within(within(leftOut).getByRole('list', { name: 'Left out of the import' })).getAllByRole('listitem');
    expect(labels).toHaveTextContent('A second label.');
    expect(labels).toHaveTextContent('orders.amount_label');
    expect(labels).toHaveTextContent('orders.status_label');
    expect(groups).toHaveTextContent('Group labels.');
    expect(groups).toHaveTextContent('The model itself');
    expect(screen.getByRole('button', { name: 'Apply import' })).toBeEnabled();
  });

  it.each([['an empty lossy list', { lossy: [] }], ['no lossy field', {}]])('shows no 0.3 notice for a 0.1.1 document with %s', async (_, over) => {
    const user = userEvent.setup();
    serve({ ...DRY, ...over });
    setup();
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await screen.findByTestId('import-preview');
    expect(screen.queryByTestId('ossie-03-version')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ossie-03-left-out')).not.toBeInTheDocument();
  });
});

/** #647: a document that names sources the model does not have. */
describe('ImportModelDialog, several connections', () => {
  const SOURCES = [
    { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'retail' },
    { key: 'ops', connectionId: 'c-2', connectionName: 'Operations Snowflake', dbType: 'snowflake', databaseName: 'OPS' },
  ];
  const extension = JSON.stringify({ knecta: { source_key: 'finance' } });
  const OTHER_DOC = `semantic_model:
  - name: retail_sales
    datasets:
      - name: orders
        source: old_retail.public.orders
      - name: products
        source: OLD_RETAIL.public.products
      - name: ledger
        source: books.public.ledger
        custom_extensions:
          - vendor_name: COMMON
            data: '${extension}'
      - name: loose
        source: public.loose
`;
  const unmapped = [
    { dataset: 'orders', source: 'old_retail.public.orders' },
    { dataset: 'products', source: 'OLD_RETAIL.public.products' },
    { dataset: 'ledger', source: 'books.public.ledger' },
  ];
  const MAPPED: ImportResult = {
    ...DRY,
    sourceMapping: [
      { dataset: 'orders', sourceKey: 'sales' },
      { dataset: 'products', sourceKey: 'sales' },
      { dataset: 'ledger', sourceKey: 'ops' },
    ],
    sources: {
      status: 'partial',
      checked: 1,
      missing: [{ dataset: 'products', source: 'OLD_RETAIL.public.products', pointer: '/x' }],
      unchecked: [
        { dataset: 'ledger', source: 'books.public.ledger', reason: 'listing_failed' },
        { dataset: 'loose', source: 'public.loose', reason: 'source_unknown' },
      ],
    } as ImportResult['sources'],
  };
  let bodies: any[];
  function serveMapping(refused = unmapped) {
    bodies = [];
    server.use(
      http.post('*/api/semantic-models/model-1/import', async ({ request }) => {
        const body = (await request.json()) as any;
        bodies.push(body);
        return body.sourceMap
          ? HttpResponse.json({ data: { ...MAPPED, dryRun: body.dryRun, mode: body.mode } })
          : HttpResponse.json({ code: 'IMPORT_SOURCE_UNMAPPED', message: 'unmapped', details: { unmapped: refused } }, { status: 422 });
      }),
    );
  }

  it('asks once per source of the document, and keeps the answers for the apply', async () => {
    const user = userEvent.setup();
    serveMapping();
    const { onImported } = setup({ sources: SOURCES });
    await paste(user, OTHER_DOC);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    const step = await screen.findByRole('region', { name: 'Which connection is each source?' });
    expect(step).toHaveTextContent('2 datasets: orders, products');
    expect(within(step).getAllByRole('combobox')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Dry run' })).toBeDisabled();

    await user.click(within(step).getByRole('combobox', { name: /Connection for old_retail/ }));
    await user.click(await screen.findByRole('option', { name: /Sales Postgres/ }));
    // The key a dataset states goes before the database it names
    await user.click(within(step).getByRole('combobox', { name: /Connection for finance/ }));
    await user.click(await screen.findByRole('option', { name: /Operations Snowflake/ }));
    await user.click(screen.getByRole('button', { name: 'Dry run' }));

    const preview = await screen.findByTestId('import-preview');
    const sourceMap = { old_retail: 'sales', finance: 'ops' };
    expect(bodies[1]).toMatchObject({ dryRun: true, sourceMap });
    const counts = within(preview).getByRole('region', { name: 'Datasets per connection' });
    expect(counts).toHaveTextContent('Sales Postgres: 2 datasets');
    expect(counts).toHaveTextContent('Operations Snowflake: 1 dataset');
    const check = within(preview).getByTestId('import-source-check');
    expect(check).toHaveTextContent('Sales PostgresNot found: products');
    expect(check).toHaveTextContent('Operations SnowflakeNot looked up, the tables of the schema could not be listed: ledger');
    expect(check).toHaveTextContent('Connection not knownNot looked up, the document does not say which connection it is on: loose');

    await user.click(screen.getByRole('button', { name: 'Apply import' }));
    await waitFor(() => expect(onImported).toHaveBeenCalled());
    expect(bodies[2]).toMatchObject({ dryRun: false, sourceMap });
  }, 20000);

  it('forgets the answers when the document changes', async () => {
    const user = userEvent.setup();
    serveMapping();
    setup({ sources: SOURCES });
    await paste(user, OTHER_DOC);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await screen.findByRole('region', { name: 'Which connection is each source?' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Ossie document text' }), { target: { value: DOC } });
    expect(screen.queryByRole('region', { name: 'Which connection is each source?' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).not.toHaveProperty('sourceMap');
  });

  it('says what to do about a dataset that names no database', async () => {
    const user = userEvent.setup();
    serveMapping([{ dataset: 'loose', source: 'public.loose' }]);
    setup({ sources: SOURCES });
    await paste(user, OTHER_DOC);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    const step = await screen.findByRole('region', { name: 'Which connection is each source?' });
    expect(step).toHaveTextContent('Dataset loose. Its source names no database');
    expect(within(step).queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('shows no connections for a model with one source', async () => {
    const user = userEvent.setup();
    server.use(http.post('*/api/semantic-models/model-1/import', () => HttpResponse.json({ data: { ...DRY, sourceMapping: [{ dataset: 'orders', sourceKey: 'sales' }] } })));
    setup({ sources: [SOURCES[0]] });
    await paste(user);
    await user.click(screen.getByRole('button', { name: 'Dry run' }));
    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).queryByRole('region', { name: 'Datasets per connection' })).not.toBeInTheDocument();
    expect(within(preview).getByTestId('import-source-check')).toHaveTextContent(/^1 dataset source not found on the connection\.$/);
  });
});
