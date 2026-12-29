import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { SchemaDriftDialog, driftHeadline, sourceDriftSentence } from '../SchemaDriftDialog';
import type { SchemaDrift } from '../../../../services/semanticModelRegeneration';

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

const CHANGED: SchemaDrift = {
  ...EMPTY,
  newTables: [
    { table: 'public.returns', type: 'TABLE', previouslyFailed: true },
    { table: 'public.refunds', type: 'TABLE', previouslyFailed: false },
  ],
  removedTables: [{ dataset: 'legacy', table: 'public.legacy' }],
  newColumns: [{ dataset: 'orders', table: 'public.orders', column: 'channel', dataType: 'character varying' }],
  removedColumns: [{ dataset: 'orders', table: 'public.orders', field: 'orders.employee_id', column: 'employee_id' }],
  changedTypes: [{ dataset: 'customers', table: 'public.customers', field: 'customers.status', column: 'status', modelType: 'character varying', liveType: 'text' }],
  uncheckedFields: 2,
  counts: { newTables: 2, removedTables: 1, newColumns: 1, removedColumns: 1, changedTypes: 1 },
};

function serve(drift: SchemaDrift) {
  server.use(http.get('*/api/semantic-models/:id/drift', () => HttpResponse.json({ data: drift })));
}

function open(onRegenerate = vi.fn(), canGenerate = true) {
  const onClose = vi.fn();
  render(<SchemaDriftDialog open modelId="model-1" canGenerate={canGenerate} onClose={onClose} onRegenerate={onRegenerate} />);
  return { onRegenerate, onClose };
}

describe('SchemaDriftDialog', () => {
  it('lists new tables, removed tables, column changes and adds the ticked new tables', async () => {
    serve(CHANGED);
    const user = userEvent.setup();
    const { onRegenerate, onClose } = open();
    const dialog = await screen.findByRole('dialog', { name: 'Schema changes' });
    expect(await within(dialog).findByText('6 changes found')).toBeInTheDocument();
    const added = within(dialog).getByRole('region', { name: 'New tables' });
    expect(within(added).getByText('Failed in an earlier run')).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Tables no longer in the database' })).toHaveTextContent('legacy');
    const cols = within(dialog).getByRole('region', { name: 'Column changes' });
    expect(cols).toHaveTextContent('New column orders.channel (character varying)');
    expect(cols).toHaveTextContent('Column removed: orders.employee_id');
    expect(cols).toHaveTextContent('Type changed: customers.status from character varying to text');
    expect(within(dialog).getByText(/2 fields have a computed expression/)).toBeInTheDocument();

    await user.click(within(added).getByRole('checkbox', { name: /public\.refunds/ }));
    await user.click(within(added).getByRole('button', { name: 'Add 1 selected' }));
    expect(onClose).toHaveBeenCalled();
    expect(onRegenerate).toHaveBeenCalledWith({ scope: 'new_tables', tables: ['public.returns'] });
  });

  it('regenerates the datasets whose columns changed', async () => {
    serve(CHANGED);
    const user = userEvent.setup();
    const { onRegenerate } = open();
    const cols = await screen.findByRole('region', { name: 'Column changes' });
    await user.click(within(cols).getByRole('button', { name: 'Regenerate 2 datasets' }));
    expect(onRegenerate).toHaveBeenCalledWith({ scope: 'datasets', datasets: ['customers', 'orders'] });
  });

  it('says "No changes found" only when every read answered', async () => {
    serve(EMPTY);
    open();
    expect(await screen.findByText('No changes found')).toBeInTheDocument();
  });

  it('shows an inconclusive check as not checked, never as no changes', async () => {
    serve({ ...EMPTY, status: 'inconclusive', schemas: [{ schema: 'public', status: 'inconclusive', reasonCode: 'permission_denied' }] });
    open();
    expect(await screen.findByText('Could not check the database')).toBeInTheDocument();
    expect(screen.queryByText('No changes found')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Not checked' })).toHaveTextContent('Schema public: Knecta may not read this table.');
  });

  it.each([
    ['no_warehouse', 'Schema public: The SQL warehouse of the connection is not running or did not answer. Start it'],
    ['unity_catalog_required', 'Schema public: Knecta reads Databricks tables only from Unity Catalog'],
  ])('says what to do about a schema that was not read: %s', async (reasonCode, words) => {
    serve({ ...EMPTY, status: 'inconclusive', schemas: [{ schema: 'public', status: 'inconclusive', reasonCode }] });
    open();
    expect(await screen.findByRole('region', { name: 'Not checked' })).toHaveTextContent(words);
  });

  it('says a partial check covers only what was read', () => {
    const partial = { ...EMPTY, status: 'partial' as const, inconclusiveTables: [{ dataset: 'orders', table: 'public.orders', reasonCode: 'discovery_failed' }] };
    const head = driftHeadline(partial);
    expect(head.title).toBe('Part of the database was not checked');
    expect(head.body).toContain('the rest is unknown');
  });

  it('names each column the login may not read, and does not say the table is unreadable (#1135)', async () => {
    const error = vi.spyOn(console, 'error');
    serve({
      ...EMPTY,
      status: 'partial',
      inconclusiveTables: [
        { dataset: 'orders', table: 'public.orders', column: 'salary', reasonCode: 'permission_denied' },
        { dataset: 'orders', table: 'public.orders', column: 'bonus', reasonCode: 'permission_denied' },
      ],
    });
    open();
    const list = await screen.findByRole('region', { name: 'Not checked' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Column salary of public.orders (orders): Knecta may not read this column, so it was not compared.',
      'Column bonus of public.orders (orders): Knecta may not read this column, so it was not compared.',
    ]);
    expect(screen.getByRole('dialog')).not.toHaveTextContent('listings');
    expect(screen.getByRole('dialog')).toHaveTextContent('2 columns could not be checked.');
    expect(error.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([]);
    error.mockRestore();
  });

  it('names a column that a failed read left out, and counts it with tables as parts', async () => {
    serve({
      ...EMPTY,
      status: 'partial',
      inconclusiveTables: [
        { dataset: 'orders', table: 'public.orders', column: 'salary', reasonCode: 'discovery_failed' },
        { dataset: 'payroll', table: 'public.payroll', reasonCode: 'permission_denied' },
      ],
    });
    open();
    const list = await screen.findByRole('region', { name: 'Not checked' });
    expect(list).toHaveTextContent('Column salary of public.orders (orders): Reading from the warehouse failed, so it could not be checked.');
    expect(list).toHaveTextContent('public.payroll (payroll): Knecta may not read this table.');
    expect(screen.getByRole('dialog')).toHaveTextContent('2 parts could not be checked.');
  });

  it('hides the add and regenerate buttons without semantic_models:generate', async () => {
    serve(CHANGED);
    open(vi.fn(), false);
    await screen.findByText('6 changes found');
    expect(screen.queryByRole('button', { name: /Add / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Regenerate/ })).not.toBeInTheDocument();
  });
});

/** #647: a model with several sources. The same table name is on two of them. */
describe('SchemaDriftDialog, several connections', () => {
  const SOURCES = [
    { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'retail' },
    { key: 'ops', connectionId: 'c-2', connectionName: 'Operations Snowflake', dbType: 'snowflake', databaseName: 'OPS' },
    { key: 'lake', connectionId: 'c-3', connectionName: 'Data lake', dbType: 's3', databaseName: null },
  ];
  const SEVERAL: SchemaDrift = {
    ...EMPTY,
    status: 'partial',
    sources: [
      { key: 'sales', status: 'checked' },
      { key: 'ops', status: 'unavailable', reasonCode: 'connection_failed' },
      { key: 'lake', status: 'partial', reasonCode: 'permission_denied' },
    ],
    schemas: [{ sourceKey: 'sales', schema: 'public', status: 'checked' }],
    newTables: [
      { sourceKey: 'sales', table: 'public.returns', type: 'TABLE', previouslyFailed: false },
      { sourceKey: 'lake', database: 'files', table: 'public.returns', type: 'TABLE', previouslyFailed: false },
    ],
    inconclusiveTables: [{ dataset: 'orphan', table: 'public.orphan', reasonCode: 'source_unknown' }],
    counts: { ...EMPTY.counts, newTables: 2 },
  };
  function openSeveral(drift = SEVERAL) {
    serve(drift);
    const spies = { onClose: vi.fn(), onRegenerate: vi.fn(), onAddDataset: vi.fn() };
    render(<SchemaDriftDialog open modelId="model-1" sources={SOURCES} canGenerate {...spies} />);
    return spies;
  }

  it('groups by connection and never reads a connection that was not checked as "no changes"', async () => {
    openSeveral();
    const sales = await screen.findByRole('region', { name: 'Sales Postgres' });
    expect(sales).toHaveTextContent('1 change found.');
    expect(sales).toHaveTextContent('public.returns');
    const ops = screen.getByRole('region', { name: 'Operations Snowflake' });
    expect(ops).toHaveTextContent('This connection could not be checked, so its changes are not known.');
    expect(ops).not.toHaveTextContent(/no changes?/i);
    const lake = screen.getByRole('region', { name: 'Data lake' });
    expect(lake).toHaveTextContent('Only part of this connection was checked. There may be more changes than those below.');
    expect(lake).toHaveTextContent('files.public.returns');
    const unknown = screen.getByRole('region', { name: 'Connection not known' });
    expect(unknown).toHaveTextContent('public.orphan');
    expect(screen.queryByText('No changes found')).not.toBeInTheDocument();
  });

  it('keeps two tables of the same name apart and sends the source of each', async () => {
    const user = userEvent.setup();
    const { onRegenerate } = openSeveral();
    const lake = await screen.findByRole('region', { name: 'Data lake' });
    const sales = screen.getByRole('region', { name: 'Sales Postgres' });
    await user.click(within(lake).getByRole('checkbox', { name: /returns/ }));
    expect(within(sales).getByRole('checkbox', { name: /returns/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Add 1 selected' }));
    expect(onRegenerate).toHaveBeenCalledWith({ scope: 'new_tables', tables: [{ sourceKey: 'sales', schema: 'public', table: 'returns' }] });
  });

  it('names the database of a source that covers all of a connection', async () => {
    const user = userEvent.setup();
    const { onRegenerate } = openSeveral();
    await user.click(await screen.findByRole('button', { name: 'Add the new tables' }));
    expect(onRegenerate.mock.calls[0][0].tables).toEqual([
      { sourceKey: 'sales', schema: 'public', table: 'returns' },
      { connectionId: 'c-3', database: 'files', schema: 'public', table: 'returns' },
    ]);
  });

  it('hands over where the table is with "Add without AI"', async () => {
    const user = userEvent.setup();
    const { onAddDataset } = openSeveral();
    await user.click(await screen.findByRole('button', { name: 'Add public.returns of Data lake without AI' }));
    expect(onAddDataset).toHaveBeenCalledWith('public.returns', { sourceKey: 'lake', database: 'files' });
  });

  it('says that nothing changed only for a connection that was read in full', () => {
    expect(sourceDriftSentence({ key: 'sales', status: 'checked' }, 0).text).toBe('No changes found.');
    expect(sourceDriftSentence({ key: 'sales', status: 'partial' }, 0).text).toContain('the rest is not known');
    expect(sourceDriftSentence({ key: 'sales', status: 'unavailable' }, 0).text).toContain('are not known');
  });
});
