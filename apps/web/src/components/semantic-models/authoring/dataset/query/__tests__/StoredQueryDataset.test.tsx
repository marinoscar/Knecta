/** A dataset of the model whose source is a query (#672): its card on the Datasets tab, and its editor. */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { render } from '../../../../../../__tests__/utils/test-utils';
import { DatasetDetail } from '../../../../review/DatasetDetail';
import { DatasetEditor } from '../../DatasetEditor';
import { MODEL, SOURCE, VERSION, button, detail, fail, field, ok, row, serve, top } from '../../__tests__/datasetKit';
import { SQL, passed } from './queryKit';

const stored = { name: 'customers_360', source: SQL, primary_key: ['id'], fields: ['id', 'email', 'segment'].map((f) => field(f)) };
const document = { semantic_model: [{ name: 'retail', datasets: [stored, { name: 'orders', source: 'retail.public.orders', fields: [field('id')] }], relationships: [] }] };
const element = row('dataset', 'customers_360', { reviewStatus: 'accepted' });

describe('the card of a query dataset', () => {
  it('says "Query" and names the tables read in place of the query text', async () => {
    const onRegenerate = vi.fn();
    render(<DatasetDetail datasetKey="customers_360" document={document} element={element} canWrite onEdit={vi.fn()} canGenerate onRegenerate={onRegenerate} />);
    expect(screen.getByText('Query')).toBeInTheDocument();
    const tables = within(screen.getByRole('list', { name: 'Tables the query reads' }));
    expect(tables.getByText('public.customers')).toBeInTheDocument();
    expect(tables.getByText('public.customer_details')).toBeInTheDocument();
    expect(screen.queryByText(SQL)).not.toBeInTheDocument();
    // #673: a regeneration run describes a query dataset again from the result of its query
    await userEvent.click(screen.getByRole('button', { name: 'Regenerate this dataset' }));
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });

  it('leaves a table dataset as it was', () => {
    render(<DatasetDetail datasetKey="orders" document={document} element={row('dataset', 'orders')} canWrite onEdit={vi.fn()} />);
    expect(screen.queryByText('Query')).not.toBeInTheDocument();
    expect(screen.getByText('retail.public.orders')).toBeInTheDocument();
  });
});

describe('the editor of a query dataset', () => {
  const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
  function open(routes = {}) {
    const api = serve({
      'GET elements/id-customers_360': detail(element, stored, VERSION),
      'POST dataset-queries/test': () => ok(passed({ columns: [...passed().columns.slice(0, 2), { name: 'score', dataType: 'integer' }] })),
      ...routes,
    });
    const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
    render(<DatasetEditor modelId={MODEL} modelVersion={VERSION} document={document} source={{ ...SOURCE, dbType: 'postgresql' }} opened={{ element, fragment: stored }} canWrite {...spies} />);
    return { api, ...spies };
  }
  const source = () => within(screen.getByRole('region', { name: 'Source' }));

  it('shows the query read-only, with no Source input to type a table in', async () => {
    open();
    expect(await source().findByText('Query')).toBeInTheDocument();
    expect((source().getByTestId('code') as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.queryByRole('textbox', { name: /^Source/ })).not.toBeInTheDocument();
  });

  it('adds fields from the columns of the stored query (#673)', async () => {
    const user = setup();
    const { api } = open({
      'GET elements/id-customers_360/columns': () =>
        ok({ modelVersion: VERSION, dataset: 'customers_360', sourceKind: 'query', cached: false, columns: [{ name: 'id', dataType: 'integer' }, { name: 'email', dataType: 'text' }, { name: 'segment', dataType: 'text' }, { name: 'lifetime_value', dataType: 'numeric' }] }),
    });
    await source().findByText('Query');
    await user.click(button('Add from columns'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add fields from columns' }));
    expect(dialog.getByText(/Columns the stored query returns that no field reads yet/)).toBeInTheDocument();
    await user.click(await dialog.findByRole('checkbox', { name: /lifetime_value/ }));
    expect(dialog.queryByRole('checkbox', { name: /email/ })).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Add 1 field' }));
    expect(await screen.findByRole('button', { name: 'Edit lifetime_value' })).toBeInTheDocument();
    expect(api.to('GET elements/id-customers_360/columns')).toHaveLength(1);
    expect(api.writes()).toEqual([]);
  });

  it('opens on the query step when asked to ("Edit query" of Schema changes, #673)', async () => {
    serve({ 'GET elements/id-customers_360': detail(element, stored, VERSION) });
    render(<DatasetEditor modelId={MODEL} modelVersion={VERSION} document={document} source={{ ...SOURCE, dbType: 'postgresql' }} opened={{ element, fragment: stored }} startWithQuery canWrite onSaved={vi.fn()} onClose={vi.fn()} onReload={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Edit the query of customers_360' })).toBeInTheDocument();
  });

  it('does not open the query step for a table dataset, or for a reader', async () => {
    const orders = { name: 'orders', source: 'retail.public.orders', fields: [field('id')] };
    const el = row('dataset', 'orders');
    serve({ 'GET elements/id-orders': detail(el, orders, VERSION), 'GET elements/id-customers_360': detail(element, stored, VERSION) });
    const { unmount } = render(<DatasetEditor modelId={MODEL} modelVersion={VERSION} document={document} source={{ ...SOURCE, dbType: 'postgresql' }} opened={{ element: el, fragment: orders }} startWithQuery canWrite onSaved={vi.fn()} onClose={vi.fn()} onReload={vi.fn()} />);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('heading', { name: /Edit the query of/ })).not.toBeInTheDocument();
    unmount();
    render(<DatasetEditor modelId={MODEL} modelVersion={VERSION} document={document} source={{ ...SOURCE, dbType: 'postgresql' }} opened={{ element, fragment: stored }} startWithQuery canWrite={false} onSaved={vi.fn()} onClose={vi.fn()} onReload={vi.fn()} />);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('heading', { name: /Edit the query of/ })).not.toBeInTheDocument();
  });

  it('changes the query through the query step: a field per new column, a warning for a lost one, and one replace on Save', async () => {
    const user = setup();
    const { api, onSaved } = open({ 'PUT elements/id-customers_360': () => ok({ modelVersion: VERSION + 1, element, dependents: [] }) });
    await user.click(await source().findByRole('button', { name: 'Edit query' }));
    await screen.findByRole('heading', { name: 'Edit the query of customers_360' });
    const next = 'SELECT c.id, c.email, 1 AS score FROM public.customers c';
    fireEvent.change(top().getAllByTestId('code')[0], { target: { value: next } });
    expect(button('Use this query')).toBeDisabled();
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Use this query')).toBeEnabled());
    await user.click(button('Use this query'));

    expect(await screen.findByText(/Added 1 field for the new column: score/)).toBeInTheDocument();
    expect(screen.getByText(/no longer has the column of segment/)).toBeInTheDocument();
    expect((source().getByTestId('code') as HTMLTextAreaElement).value).toBe(next);
    expect(api.writes()).toEqual([]);

    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [put] = api.to('PUT elements/id-customers_360').filter((c) => !c.body.dryRun);
    expect(put.body.fragment.source).toBe(next);
    expect(put.body.fragment.fields.map((f: { name: string }) => f.name)).toContain('score');
  });

  it('says which fields a changed query drops when the API refuses the save', async () => {
    const user = setup();
    const { onSaved } = open({ 'PUT elements/id-customers_360': () => fail(409, 'QUERY_DROPS_FIELDS', { fields: ['segment'], dependents: [] }) });
    await user.click(await source().findByRole('button', { name: 'Edit query' }));
    fireEvent.change(top().getAllByTestId('code')[0], { target: { value: 'SELECT c.id, c.email, 1 AS score FROM public.customers c' } });
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Use this query')).toBeEnabled());
    await user.click(button('Use this query'));
    await user.click(button('Save'));
    expect(await screen.findByText(/no longer returns the column of segment/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
