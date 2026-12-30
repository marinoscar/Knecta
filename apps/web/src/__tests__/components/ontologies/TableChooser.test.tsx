/** "Which table holds <concept>?" (OSL.2). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';

import { TableChooser, type TableChooserProps } from '../../../components/ontologies/connect/TableChooser';
import type { OntologyDataLink } from '../../../types';
import { supplier, vendorTable } from '../../helpers/connectData';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';

const table = (name: string, sourceKey: string | null = 'buy', over: Partial<OntologyDataLink['tables'][number]> = {}) => ({ name, kind: 'table' as const, sourceKey, fieldCount: 12, inGraph: true, ...over });
const link = (over: Partial<OntologyDataLink> = {}): OntologyDataLink => ({
  semanticModel: { id: 'm-1', name: 'Procurement', version: 1, canEdit: true },
  graph: 'current',
  sources: [
    { key: 'buy', connectionName: 'Purchasing warehouse', dbType: 'postgresql', databaseName: 'erp' },
    { key: 'fin', connectionName: 'Finance database', dbType: 'sqlserver', databaseName: 'gl' },
  ],
  tables: [table('vendor_master'), table('contracts'), table('active_suppliers', 'buy', { kind: 'query' }), table('vendors', 'fin'), table('contracts_old', 'fin'), table('not_built', 'fin', { inGraph: false })],
  notInGraph: 1,
  truncated: false,
  ...over,
});
const item = {
  ...supplier,
  suggestion: vendorTable,
  alternatives: [
    { dataset: 'active_suppliers', strength: 'check' as const, reasons: ['similar_name'] },
    { dataset: 'not_built', strength: 'check' as const, reasons: [] },
    { dataset: 'contracts', strength: 'none' as const, reasons: [] },
  ],
};

let read: string[];
beforeEach(() => {
  read = [];
  mockViewportWidth(1440);
  server.use(
    http.get('*/api/ontologies/o-1/graph/datasets/:name', ({ params }) => {
      read.push(String(params.name));
      const names = ['vendor_name', 'vendor_no', 'cntry_cd', 'tax_id', 'a', 'b', 'c', 'd', 'e', 'f'];
      return HttpResponse.json({
        data: {
          dataset: { id: 'd', label: 'Dataset', name: params.name, properties: { name: params.name, primaryKey: ['vendor_no'] } },
          fields: names.map((name) => ({ id: name, label: 'Field', name, properties: { name, yaml: `name: ${name}\nai_context:\n  data_type: text\n` } })),
          related: [{ id: 'c', label: 'Dataset', name: 'contracts', properties: { name: 'contracts' } }],
          relationships: [], metrics: [], metricEdges: [], truncated: false,
        },
      });
    }),
  );
});
afterEach(() => vi.restoreAllMocks());

function Host(props: Partial<TableChooserProps>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Choose a table
      </button>
      {open && <TableChooser ontologyId="o-1" label="Supplier" item={item} link={link()} current={null} fieldNames={{}} onChoose={() => setOpen(false)} onClose={() => setOpen(false)} {...props} />}
    </>
  );
}
const start = async (props: Partial<TableChooserProps> = {}) => {
  const user = userEvent.setup();
  render(<Host {...props} />);
  await user.click(screen.getByRole('button', { name: 'Choose a table' }));
  return { user, dialog: within(await screen.findByRole('dialog', { name: 'Which table holds Supplier?' })) };
};
const namesIn = (dialog: ReturnType<typeof within>, list: string) =>
  within(dialog.getByRole('listbox', { name: list })).getAllByRole('option').map((o) => o.getAttribute('data-table'));

describe('TableChooser', () => {
  it('suggests first, then groups by connection, leaving out what the graph does not have', async () => {
    const { dialog } = await start();
    expect(namesIn(dialog, 'Suggested for Supplier')).toEqual(['vendor_master', 'active_suppliers']);
    expect(namesIn(dialog, 'Purchasing warehouse')).toEqual(['contracts']);
    expect(namesIn(dialog, 'Finance database')).toEqual(['vendors', 'contracts_old']);
    expect(dialog.getByText('2 tables')).toBeInTheDocument();
    expect(dialog.getByRole('option', { name: /^active_suppliers/ })).toHaveTextContent(/Purchasing warehouse · 12 fields.*From a query.*Check this one/);
    expect(dialog.queryByText('not_built')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Use this table' })).toBeDisabled();
    expect(read).toEqual([]);
  });

  it('previews the highlighted table and hands it over', async () => {
    const onChoose = vi.fn();
    const { user, dialog } = await start({ onChoose });
    await user.click(dialog.getByRole('option', { name: /^vendor_master/ }));
    const fields = within(await dialog.findByRole('list', { name: 'Fields of vendor_master' })).getAllByRole('listitem');
    expect(fields).toHaveLength(8);
    expect(fields[0]).toHaveTextContent('vendor_nokeytext');
    expect(dialog.getByText('and 2 more fields')).toBeInTheDocument();
    expect(within(dialog.getByRole('list', { name: 'Tables joined to vendor_master' })).getByText('contracts')).toBeInTheDocument();
    expect(dialog.getByText(/^Suggested because the table has one of its other names/)).toBeInTheDocument();
    expect(read).toEqual(['vendor_master']);
    await user.click(dialog.getByRole('button', { name: 'Use this table' }));
    expect(onChoose).toHaveBeenCalledWith('vendor_master');
  });

  it('labels a table from a query in the suggestions, the list and the preview, and no other', async () => {
    const onChoose = vi.fn();
    const one = link();
    const { user, dialog } = await start({ onChoose, link: { ...one, tables: [...one.tables, table('open_orders', 'buy', { kind: 'query' })] } });
    expect(dialog.getByRole('option', { name: /^active_suppliers.*From a query/ })).toBeInTheDocument();
    expect(dialog.getByRole('option', { name: /^open_orders.*From a query/ })).toBeInTheDocument();
    expect(dialog.getAllByText('From a query')).toHaveLength(2);

    await user.click(dialog.getByRole('option', { name: /^vendor_master/ }));
    await dialog.findByRole('list', { name: 'Fields of vendor_master' });
    expect(dialog.getAllByText('From a query')).toHaveLength(2);

    await user.click(dialog.getByRole('option', { name: /^active_suppliers/ }));
    await dialog.findByRole('list', { name: 'Fields of active_suppliers' });
    expect(dialog.getAllByText('From a query')).toHaveLength(3);
    await user.click(dialog.getByRole('button', { name: 'Use this table' }));
    expect(onChoose).toHaveBeenCalledWith('active_suppliers');
  });

  it('leaves the concept without data', async () => {
    const onChoose = vi.fn();
    const { user, dialog } = await start({ onChoose });
    await user.click(dialog.getByRole('button', { name: 'Leave without data' }));
    expect(onChoose).toHaveBeenCalledWith(null);
  });

  it('works with the keyboard and gives the focus back', async () => {
    const { user, dialog } = await start();
    const search = dialog.getByRole('textbox', { name: 'Find a table or a field' });
    await waitFor(() => expect(search).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    expect(dialog.getByRole('option', { name: /^vendor_master/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(dialog.getByRole('option', { name: /^contracts\s*12/ })).toHaveFocus();
    expect(dialog.getByRole('option', { name: /^contracts\s*12/ })).toHaveAttribute('aria-selected', 'true');
    expect(dialog.getAllByRole('option').filter((o) => o.tabIndex === 0)).toHaveLength(1);
    await user.keyboard('{End}');
    expect(dialog.getByRole('option', { name: /^contracts_old/ })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Choose a table' })).toHaveFocus();
  });

  it('searches names and loaded fields, and filters by connection', async () => {
    const { user, dialog } = await start({ fieldNames: { vendors: ['iban'] } });
    const search = dialog.getByRole('textbox', { name: 'Find a table or a field' });
    await user.type(search, 'iban');
    await waitFor(() => expect(dialog.getAllByRole('option')).toHaveLength(1));
    expect(dialog.getByRole('option')).toHaveTextContent('Has the field iban');
    await user.clear(search);
    await user.type(search, 'zzz');
    expect(await dialog.findByText('No table here has this name')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Clear the search' }));
    await user.click(dialog.getByRole('button', { name: 'Finance database' }));
    await waitFor(() => expect(dialog.getAllByRole('option')).toHaveLength(2));
    expect(read).toEqual([]);
  });

  it('has no filter and no group titles for one connection', async () => {
    const one = link();
    const { dialog } = await start({ link: { ...one, sources: one.sources.slice(0, 1), tables: [table('vendor_master'), table('contracts')] } });
    expect(dialog.queryByRole('group', { name: 'Connection' })).not.toBeInTheDocument();
    expect(namesIn(dialog, 'Tables')).toEqual(['contracts']);
    expect(dialog.queryByRole('heading', { name: 'Purchasing warehouse' })).not.toBeInTheDocument();
  });

  it('names no connection when the model is hidden', async () => {
    const { dialog } = await start({ link: link({ semanticModel: { hidden: true }, sources: [], tables: [table('vendor_master', null), table('contracts', null)] }) });
    expect(dialog.getByRole('heading', { name: 'Tables' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/warehouse|database/);
  });

  it('draws a long list in steps of 50', async () => {
    const many = Array.from({ length: 120 }, (_, i) => table(`t_${i}`));
    const { user, dialog } = await start({ item: undefined, link: link({ sources: [], tables: many }) });
    expect(dialog.getAllByRole('option')).toHaveLength(50);
    await user.click(dialog.getByRole('button', { name: 'Show more' }));
    expect(dialog.getAllByRole('option')).toHaveLength(100);
  });

  it('on a phone shows the list, then the preview', async () => {
    mockViewportWidth(390);
    const { user, dialog } = await start();
    expect(dialog.queryByRole('button', { name: 'Use this table' })).not.toBeInTheDocument();
    await user.click(dialog.getByRole('option', { name: /^vendors/ }));
    expect(await dialog.findByRole('list', { name: 'Fields of vendors' })).toBeInTheDocument();
    expect(dialog.queryByRole('option')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Use this table' })).toBeEnabled();
    await user.click(dialog.getByRole('button', { name: 'All tables' }));
    expect(dialog.getByRole('option', { name: /^vendors/ })).toHaveFocus();
  });
});
