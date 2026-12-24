/**
 * #673: the schema changes of a dataset whose source is a query. Its entries
 * have no table: they show the dataset with the "Query" chip. One that was
 * not compared says why, offers "Edit query" where that settles it, and never
 * reads as "no changes".
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import type { SchemaDrift } from '../../../../services/semanticModelRegeneration';
import type { SemanticModelSource } from '../../../../types';
import { SchemaDriftDialog, driftHeadline, sourceDriftSentence } from '../SchemaDriftDialog';
import { editDatasetLink } from '../regenerationLinks';

const EMPTY: SchemaDrift = {
  semanticModelId: 'model-1',
  modelVersion: 7,
  checkedAt: '2026-12-21T10:00:00Z',
  status: 'checked',
  schemas: [{ schema: 'public', status: 'checked' }],
  newTables: [],
  removedTables: [],
  newColumns: [],
  removedColumns: [],
  changedTypes: [],
  inconclusiveTables: [],
  uncheckedFields: 0,
  counts: { newTables: 0, removedTables: 0, newColumns: 0, removedColumns: 0, changedTypes: 0 },
};
const Q = { sourceKind: 'query' as const, table: '' };

const QUERIES: SchemaDrift = {
  ...EMPTY,
  status: 'partial',
  removedTables: [{ dataset: 'store_sales', table: 'public.stores', sourceKind: 'query' }],
  newColumns: [{ ...Q, dataset: 'order_names', column: 'channel', dataType: 'text' }],
  removedColumns: [{ ...Q, dataset: 'order_names', field: 'order_names.legacy', column: 'legacy' }],
  changedTypes: [{ ...Q, dataset: 'order_names', field: 'order_names.total', column: 'total', modelType: 'integer', liveType: 'numeric' }],
  inconclusiveTables: [
    { ...Q, dataset: 'store_sales', reasonCode: 'query_table_missing' },
    { ...Q, dataset: 'slow_report', reasonCode: 'timeout' },
    { dataset: 'stores', table: 'public.stores', reasonCode: 'permission_denied' },
  ],
  counts: { newTables: 0, removedTables: 1, newColumns: 1, removedColumns: 1, changedTypes: 1 },
};

const serve = (drift: SchemaDrift) => server.use(http.get('*/api/semantic-models/:id/drift', () => HttpResponse.json({ data: drift })));

function open(props: Partial<React.ComponentProps<typeof SchemaDriftDialog>> = {}) {
  const handlers = { onClose: vi.fn(), onRegenerate: vi.fn(), onEditDataset: vi.fn() };
  render(<SchemaDriftDialog open modelId="model-1" canGenerate {...handlers} {...props} />);
  return handlers;
}

describe('SchemaDriftDialog, datasets from a query', () => {
  it('names a query dataset with the Query chip and says why it was not checked', async () => {
    serve(QUERIES);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Schema changes' });
    const unread = await within(dialog).findByRole('region', { name: 'Not checked' });
    const items = within(unread).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('store_salesQuery Not checked: the query reads a table that no longer exists.');
    expect(items[1]).toHaveTextContent('slow_reportQuery Not checked: the database did not answer the query in time.');
    // A table keeps its own words
    expect(items[2]).toHaveTextContent('public.stores (stores): Knecta may not read this table.');
    expect(within(dialog).getByRole('heading', { name: 'Not checked (3)' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('2 of them datasets from a query');
    expect(dialog).toHaveTextContent('A dataset from a query is compared with the columns its query returns');
    expect(dialog).not.toHaveTextContent('(query)');

    expect(within(dialog).getByRole('region', { name: 'Tables no longer in the database' })).toHaveTextContent('store_salesQuery reads public.stores, which is gone.');
    const cols = within(dialog).getByRole('region', { name: 'Column changes' });
    expect(cols).toHaveTextContent('New column of the query result order_names.channelQuery (text)');
    expect(cols).toHaveTextContent('Column no longer in the query result: order_names.legacyQuery.');
    expect(cols).toHaveTextContent('Type changed: order_names.totalQuery from integer to numeric');
  });

  it('offers "Edit query" where changing the query settles it, and opens that dataset', async () => {
    serve(QUERIES);
    const user = userEvent.setup();
    const { onEditDataset, onClose } = open();
    const unread = await screen.findByRole('region', { name: 'Not checked' });
    expect(within(unread).getAllByRole('button')).toHaveLength(1);
    expect(within(unread).queryByRole('button', { name: 'Edit query of slow_report' })).not.toBeInTheDocument();
    await user.click(within(unread).getByRole('button', { name: 'Edit query of store_sales' }));
    expect(onClose).toHaveBeenCalled();
    expect(onEditDataset).toHaveBeenCalledWith('store_sales');
    expect(editDatasetLink('m-1', 'store sales')).toBe('/semantic-models/m-1/datasets?dataset=store+sales&edit=query');
  });

  it('offers no edit without the write permission', async () => {
    serve(QUERIES);
    open({ onEditDataset: undefined });
    const unread = await screen.findByRole('region', { name: 'Not checked' });
    expect(within(unread).queryByRole('button')).not.toBeInTheDocument();
  });

  it('regenerates a query dataset whose result changed, by its name', async () => {
    serve(QUERIES);
    const user = userEvent.setup();
    const { onRegenerate } = open();
    await user.click(await screen.findByRole('button', { name: 'Regenerate order_names' }));
    expect(onRegenerate).toHaveBeenCalledWith({ scope: 'datasets', datasets: ['order_names'] });
  });

  it('never says "no changes" while a query dataset was not checked, whatever the status says', async () => {
    const drift: SchemaDrift = { ...EMPTY, status: 'checked', inconclusiveTables: [{ ...Q, dataset: 'order_names', reasonCode: 'query_not_read_only' }] };
    const head = driftHeadline(drift);
    expect(head.severity).toBe('warning');
    expect(head.title).toBe('Part of the database was not checked');
    expect(head.body).toBe('1 dataset from a query was not checked. No change was found in what was read, but the rest is unknown.');
    expect(driftHeadline(EMPTY).title).toBe('No changes found');

    serve(drift);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Schema changes' });
    expect(await within(dialog).findByText('Part of the database was not checked')).toBeInTheDocument();
    expect(within(dialog).queryByText('No changes found')).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent('order_namesQuery Not checked: the stored query is not read-only, so nothing was sent to the database. Edit the query.');
  });

  it('says so per connection too', async () => {
    expect(sourceDriftSentence({ key: 'sales', status: 'checked' }, 0, 1)).toEqual({
      severity: 'warning',
      text: 'Only part of this connection was checked. No change was found in what was read, but the rest is not known.',
    });
    expect(sourceDriftSentence({ key: 'sales', status: 'checked' }, 0).text).toBe('No changes found.');

    const sources = [
      { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'shop' },
      { key: 'finance', connectionId: 'c-2', connectionName: 'Finance', dbType: 'postgresql', databaseName: 'ledger' },
    ] as SemanticModelSource[];
    serve({
      ...EMPTY,
      status: 'checked',
      schemas: [],
      inconclusiveTables: [{ ...Q, sourceKey: 'finance', dataset: 'ledger_view', reasonCode: 'query_fails' }],
      sources: [{ key: 'sales', status: 'checked' }, { key: 'finance', status: 'checked' }],
    });
    open({ sources });
    const finance = await screen.findByRole('region', { name: 'Finance' });
    expect(finance).toHaveTextContent('Only part of this connection was checked.');
    expect(finance).toHaveTextContent('ledger_viewQuery Not checked: the database refused the query.');
    expect(screen.getByRole('region', { name: 'Sales Postgres' })).toHaveTextContent('No changes found.');
  });
});
