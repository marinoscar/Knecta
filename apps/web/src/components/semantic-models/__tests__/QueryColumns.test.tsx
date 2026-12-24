/**
 * #673: "Add from columns" and the remap of a field on a dataset whose source
 * is a query read the columns of its result from
 * `GET /semantic-models/:id/elements/:elementId/columns`, never the catalog.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render } from '../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../__tests__/utils/viewport';
import { ApiError } from '../../../services/api';
import { AddColumnsDialog } from '../authoring/dataset/AddColumnsDialog';
import { isQueryDataset } from '../authoring/dataset/query/queryDataset';
import { queryColumnsErrorMessage } from '../queryColumns';
import { RemapFieldDialog } from '../RemapFieldDialog';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const QUERY = 'SELECT o.order_id, c.name AS customer_name, o.total FROM public.orders o JOIN public.customers c USING (customer_id)';
const DATASET = {
  name: 'order_names',
  source: QUERY,
  primary_key: ['order_id'],
  custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_kind: 'query' } }) }],
  fields: [
    { name: 'order_id', expression: expr('order_id') },
    { name: 'customer', expression: expr('customer') },
  ],
};
const SOURCE = { connectionId: 'c-1', connectionName: 'Sales Postgres', databaseName: 'retail' };
const ANSWER = {
  modelVersion: 7,
  dataset: 'order_names',
  sourceKind: 'query',
  columns: [
    { name: 'order_id', dataType: 'integer' },
    { name: 'customer_name', dataType: 'text' },
    { name: 'total', dataType: 'numeric' },
  ],
  cached: false,
};

let catalogReads: number;
let columnReads: string[];
let answer: () => Response;

beforeEach(() => {
  mockViewportWidth(1440);
  catalogReads = 0;
  columnReads = [];
  answer = () => HttpResponse.json({ data: ANSWER });
  server.use(
    http.get('*/api/connections/:id/databases/:db/schemas/:schema/tables/:table/columns', () => {
      catalogReads += 1;
      return HttpResponse.json({ data: [] });
    }),
    http.get('*/api/semantic-models/m-1/elements/:elementId/columns', ({ params }) => {
      columnReads.push(String(params.elementId));
      return answer();
    }),
  );
});
afterEach(() => server.resetHandlers());

const refuse = (status: number, code: string, details?: unknown) => () => HttpResponse.json({ code, message: 'raw', details }, { status });

describe('telling a dataset from a query', () => {
  it('goes by the extension, else by a source that starts as a query does', () => {
    expect(isQueryDataset(DATASET)).toBe(true);
    expect(isQueryDataset({ source: '  -- the names\n  (SELECT 1 AS n)' })).toBe(true);
    expect(isQueryDataset({ source: '/* x */ with a as (select 1) select * from a' })).toBe(true);
    expect(isQueryDataset({ source: 'retail.public.orders' })).toBe(false);
    expect(isQueryDataset({ source: 'retail.public.selected' })).toBe(false);
    expect(isQueryDataset({ source: 'with_tax.public.orders' })).toBe(false);
    expect(isQueryDataset(null)).toBe(false);
  });
});

describe('AddColumnsDialog on a dataset from a query', () => {
  it('lists the result columns no field reads yet and adds the ticked ones', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    render(<AddColumnsDialog source={SOURCE} dataset={DATASET} stored={{ modelId: 'm-1', elementId: 'd-1' }} onAdd={onAdd} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Add fields from columns' });
    expect(dialog).toHaveTextContent('Columns the stored query returns that no field reads yet.');
    expect(await within(dialog).findByRole('checkbox', { name: /customer_name/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: /total/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox', { name: /order_id/ })).not.toBeInTheDocument();
    expect(columnReads).toEqual(['d-1']);
    expect(catalogReads).toBe(0);

    await user.click(within(dialog).getByRole('checkbox', { name: /total/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 field' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][0]).toEqual([expect.objectContaining({ name: 'total' })]);
  });

  it('asks to save a new query dataset first, and reads nothing', () => {
    render(<AddColumnsDialog source={SOURCE} dataset={DATASET} onAdd={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('Save the dataset first. Its columns are those its stored query returns.')).toBeInTheDocument();
    expect(columnReads).toEqual([]);
    expect(catalogReads).toBe(0);
  });

  it.each([
    [403, 'QUERY_DATASETS_DISABLED', undefined, /Datasets from a query are switched off/],
    [429, 'RATE_LIMITED', { retryAfterSeconds: 12 }, /Too many query runs\. Try again in 12 seconds\./],
    [503, 'CATALOG_UNAVAILABLE', { reason: 'query_column_missing' }, /could not be read\. The query names a column that no longer exists\./],
  ])('says a refusal in words: %i %s', async (status, code, details, words) => {
    answer = refuse(status, code, details);
    render(<AddColumnsDialog source={SOURCE} dataset={DATASET} stored={{ modelId: 'm-1', elementId: 'd-1' }} onAdd={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText('raw')).not.toBeInTheDocument();
  });

  it('still reads the catalog for a table', async () => {
    render(<AddColumnsDialog source={SOURCE} dataset={{ name: 'orders', source: 'retail.public.orders', fields: [] }} stored={{ modelId: 'm-1', elementId: 'd-9' }} onAdd={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('The table was not found, or the connection may not read its columns.')).toBeInTheDocument();
    expect(catalogReads).toBe(1);
    expect(columnReads).toEqual([]);
  });
});

describe('the words of a refused read', () => {
  it.each([
    [403, 'FORBIDDEN', undefined, /do not have permission/],
    [429, 'RATE_LIMITED', undefined, /Try again in a minute\./],
    [503, 'CATALOG_UNAVAILABLE', { reason: 'timeout' }, /The database did not answer the query in time\./],
    [503, 'CATALOG_UNAVAILABLE', { reason: 'QUERY_NOT_READ_ONLY' }, /the stored query is not read-only/],
    [503, 'CATALOG_UNAVAILABLE', undefined, /Check the connection, then try again\./],
    [409, 'ELEMENT_NOT_IN_MODEL', undefined, /rejected or no longer in the model/],
  ])('%i %s', (status, code, details, words) => {
    expect(queryColumnsErrorMessage(new ApiError('raw', status, code, details))).toMatch(words);
  });
});

describe('RemapFieldDialog on a dataset from a query', () => {
  const DOCUMENT = { semantic_model: [{ name: 'sales', datasets: [DATASET] }] };
  const row = (id: string, kind: string, key: string) => ({
    id, kind, key, name: key.split('.').pop(), dataset: 'order_names', summary: {}, origin: 'user', reviewStatus: 'accepted', checkStatus: 'not_checked',
    reasonCode: null, evidence: {}, inModel: true, editedByUser: false, decidedByUserId: null, decidedAt: null, runId: null, updatedAt: '2026-12-20T10:00:00Z',
  });
  beforeEach(() => {
    server.use(
      http.get('*/api/semantic-models/m-1', () => HttpResponse.json({ data: { id: 'm-1', connectionId: 'c-1', databaseName: 'retail', model: DOCUMENT, modelVersion: 7 } })),
      http.get('*/api/semantic-models/m-1/elements/f-2', () =>
        HttpResponse.json({ data: { ...row('f-2', 'field', 'order_names.customer'), fragment: null, regeneratedProposal: null, modelVersion: 7 } }),
      ),
      http.get('*/api/semantic-models/m-1/elements', () =>
        HttpResponse.json({ data: { items: [row('d-1', 'dataset', 'order_names')], total: 1, page: 1, pageSize: 1, totalPages: 1, modelVersion: 7 } }),
      ),
    );
  });
  const open = () => render(<RemapFieldDialog open modelId="m-1" elementId="f-2" fieldLabel="order_names.customer" currentColumn="customer" onClose={vi.fn()} onApplied={vi.fn()} />);

  it('offers the columns the query returns', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('combobox', { name: 'New column' }));
    expect(screen.getByRole('option', { name: /customer_name/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /order_id/ })).toHaveTextContent('used by order_id');
    expect(columnReads).toEqual(['d-1']);
    expect(catalogReads).toBe(0);
    expect(screen.getByText('The query no longer returns this column.')).toBeInTheDocument();
    expect(screen.getByText('This dataset reads a query: the columns to choose from are those the query returns.')).toBeInTheDocument();
  });

  it('says why the columns could not be read, with a way to try again', async () => {
    answer = refuse(503, 'CATALOG_UNAVAILABLE', { reason: 'query_table_missing' });
    open();
    expect(await screen.findByText('The columns of the query could not be read. The query reads a table that no longer exists.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(catalogReads).toBe(0);
  });
});
