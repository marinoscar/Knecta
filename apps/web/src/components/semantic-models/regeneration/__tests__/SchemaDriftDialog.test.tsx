import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { SchemaDriftDialog, driftHeadline } from '../SchemaDriftDialog';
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

  it('says a partial check covers only what was read', () => {
    const partial = { ...EMPTY, status: 'partial' as const, inconclusiveTables: [{ dataset: 'orders', table: 'public.orders', reasonCode: 'discovery_failed' }] };
    const head = driftHeadline(partial);
    expect(head.title).toBe('Part of the database was not checked');
    expect(head.body).toContain('the rest is unknown');
  });

  it('hides the add and regenerate buttons without semantic_models:generate', async () => {
    serve(CHANGED);
    open(vi.fn(), false);
    await screen.findByText('6 changes found');
    expect(screen.queryByRole('button', { name: /Add / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Regenerate/ })).not.toBeInTheDocument();
  });
});
