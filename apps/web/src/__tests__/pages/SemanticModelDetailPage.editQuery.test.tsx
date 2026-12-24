/**
 * #673: "Edit query" of Schema changes, through the page. The dialog names a
 * dataset from a query that could not be checked; the button goes to the
 * Datasets tab, which opens the editor of that dataset on its query.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import SemanticModelDetailPage from '../../pages/SemanticModelDetailPage';
import { ConfirmProvider } from '../../ui';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

const mockNavigate = vi.fn();
let mockCanWrite = true;
let mockParams: { id: string; tab?: string } = { id: 'model-1' };

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate, useParams: () => mockParams };
});
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (perm: string) => (perm === 'semantic_models:write' ? mockCanWrite : true) }),
}));

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const QUERY = 'SELECT s.store_id, s.name FROM public.stores s';
const STORE_SALES = {
  name: 'store_sales',
  source: QUERY,
  primary_key: ['store_id'],
  custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_kind: 'query' } }) }],
  fields: [{ name: 'store_id', expression: expr('store_id') }, { name: 'name', expression: expr('name') }],
};
const ORDERS = { name: 'orders', source: 'retail.public.orders', primary_key: ['order_id'], fields: [{ name: 'order_id', expression: expr('order_id') }] };
const row = (key: string) => ({
  id: `d-${key}`, kind: 'dataset', key, name: key, dataset: key, origin: 'ai', reviewStatus: 'accepted', checkStatus: 'passed', reasonCode: null, evidence: {},
  inModel: true, edited: false, summary: { source: key === 'orders' ? ORDERS.source : QUERY, fieldCount: 1 }, updatedAt: '2026-12-20T10:00:00Z',
});

const COUNTS = { total: 2, accepted: 2, needs_review: 0, rejected: 0, checks: { passed: 2, failed: 0, inconclusive: 0, not_checked: 0 } };

function serve() {
  server.use(
    http.get('*/api/semantic-models/model-1', () =>
      HttpResponse.json({
        data: {
          id: 'model-1', name: 'retail_sales', description: null, connectionId: 'conn-1', databaseName: 'retail', status: 'ready',
          connection: { name: 'Ventas', dbType: 'postgresql' },
          model: { version: '0.1.1', semantic_model: [{ name: 'retail_sales', datasets: [ORDERS, STORE_SALES], relationships: [], metrics: [] }] },
          modelVersion: 7, tableCount: 2, fieldCount: 3, relationshipCount: 0, metricCount: 0, createdByUserId: 'u1',
          createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z', specVersion: '0.1.1', specValid: true, specProblems: [], lastRun: null,
        },
      }),
    ),
    http.get('*/api/semantic-models/model-1/elements', ({ request }) => {
      const p = new URL(request.url).searchParams;
      const ds = p.get('dataset');
      const items = p.get('kind') === 'field' ? [] : ['orders', 'store_sales'].filter((k) => !ds || k === ds).map(row);
      return HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: 7 } });
    }),
    http.get('*/api/semantic-models/model-1/elements/summary', () =>
      HttpResponse.json({ data: { modelVersion: 7, ...COUNTS, byKind: { dataset: COUNTS, field: COUNTS, relationship: COUNTS, metric: COUNTS } } }),
    ),
    http.get('*/api/semantic-models/model-1/elements/:elementId', ({ params }) =>
      HttpResponse.json({ data: { modelVersion: 7, element: row('store_sales'), fragment: STORE_SALES, id: params.elementId } }),
    ),
    http.get('*/api/semantic-models/model-1/drift', () =>
      HttpResponse.json({
        data: {
          semanticModelId: 'model-1', modelVersion: 7, checkedAt: '2026-12-21T10:00:00Z', status: 'partial', schemas: [{ schema: 'public', status: 'checked' }],
          newTables: [], removedTables: [], newColumns: [], removedColumns: [], changedTypes: [],
          inconclusiveTables: [{ sourceKind: 'query', table: '', dataset: 'store_sales', reasonCode: 'query_table_missing' }],
          uncheckedFields: 0, counts: { newTables: 0, removedTables: 0, newColumns: 0, removedColumns: 0, changedTypes: 0 },
        },
      }),
    ),
  );
}

const renderPage = (route = '/semantic-models/model-1') =>
  render(
    <ConfirmProvider>
      <SemanticModelDetailPage />
    </ConfirmProvider>,
    { wrapperOptions: { route } },
  );

describe('SemanticModelDetailPage, "Edit query" of Schema changes (#673)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanWrite = true;
    mockParams = { id: 'model-1' };
    serve();
  });

  it('goes from the dataset that was not checked to the Datasets tab, which opens its editor on the query', async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Schema changes' }));
    const drift = await screen.findByRole('dialog', { name: 'Schema changes' });
    await user.click(await within(drift).findByRole('button', { name: 'Edit query of store_sales' }));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    const link = mockNavigate.mock.calls[0][0] as string;
    expect(link).toBe('/semantic-models/model-1/datasets?dataset=store_sales&edit=query');
    first.unmount();

    // Where the link leads
    mockParams = { id: 'model-1', tab: 'datasets' };
    renderPage(link);
    expect(await screen.findByRole('tab', { name: /datasets/i })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('heading', { name: 'Edit the query of store_sales' })).toBeInTheDocument();
    // The editor of the dataset is under the query step, hidden from roles while the step is open
    expect(screen.getByRole('dialog', { name: 'Edit store_sales', hidden: true })).toBeInTheDocument();
    const step = within(screen.getAllByRole('dialog').slice(-1)[0]);
    expect((step.getAllByTestId('code')[0] as HTMLTextAreaElement).value).toBe(QUERY);
  });

  it('offers no "Edit query" to a reader', async () => {
    mockCanWrite = false;
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Schema changes' }));
    const drift = await screen.findByRole('dialog', { name: 'Schema changes' });
    expect(await within(drift).findByText('store_sales')).toBeInTheDocument();
    expect(within(drift).queryByRole('button', { name: /Edit query/ })).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
