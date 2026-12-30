import { Button } from '@mui/material';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import type { SemanticModelAccess, SemanticModelSource } from '../../../types';
import { WarehouseAccessProvider, WarehouseAction, WarehouseBanner, blocksDatasets, blocksMetric, warehouseAccessOf } from '../WarehouseAccess';

const access = (missingSources?: SemanticModelAccess['missingSources'], canReadWarehouse = false): SemanticModelAccess => ({ level: 'edit', owner: null, canReadWarehouse, missingSources });
const finance = { sourceKey: 'finance', connectionName: 'Finance warehouse', ownerName: 'Javier Castillo' };
const operations = { sourceKey: 'operations', connectionName: 'Operations warehouse', ownerName: 'Lucía Romero' };

describe('WarehouseBanner', () => {
  it('names the connection and whom to ask', () => {
    render(<WarehouseBanner access={access([finance])} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You can edit names, descriptions and synonyms. Adding tables, testing queries and checks need access to the connection “Finance warehouse”. Ask Javier Castillo to share it with you.',
    );
  });

  it('names several connections, and administrators when nobody owns them', () => {
    const { rerender } = render(<WarehouseBanner access={access([finance, operations])} />);
    expect(screen.getByRole('alert')).toHaveTextContent('the connections “Finance warehouse” and “Operations warehouse”. Ask Javier Castillo and Lucía Romero to share them with you.');
    rerender(<WarehouseBanner access={access([{ ...finance, ownerName: null }])} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Ask an administrator to share it with you.');
  });

  it('is not there with access, for a reader without "edit", or before the model is loaded', () => {
    const { container } = render(
      <>
        <WarehouseBanner access={access(undefined, true)} />
        <WarehouseBanner access={access(undefined)} />
        <WarehouseBanner access={undefined} />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('what is blocked', () => {
  const sources = [
    { key: 'finance', databaseName: 'finance' },
    { key: 'operations', databaseName: 'operations' },
  ] as SemanticModelSource[];
  const dataset = (name: string, database: string) => ({ name, source: `${database}.public.${name}`, fields: [] });
  const document = { semantic_model: [{ name: 'm', datasets: [dataset('invoices', 'finance'), dataset('work_orders', 'operations')] }] };
  const one = warehouseAccessOf(access([finance]), sources);

  it('only what reads the missing connection, when the model has several', () => {
    expect(one.blocks(dataset('invoices', 'finance'))).toBe(true);
    expect(one.blocks(dataset('work_orders', 'operations'))).toBe(false);
    expect(blocksDatasets(one, document, ['work_orders'])).toBe(false);
    expect(blocksDatasets(one, document, ['work_orders', 'invoices'])).toBe(true);
    expect(blocksDatasets(one, document, [])).toBe(true);
  });

  it('a metric by the datasets of its formula', () => {
    const metric = (expression: string) => ({ name: 'x', expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
    expect(blocksMetric(one, document, metric('SUM(work_orders.hours)'))).toBe(false);
    expect(blocksMetric(one, document, metric('SUM(invoices.amount)'))).toBe(true);
  });

  it('nothing with access', () => {
    const open = warehouseAccessOf(access(undefined, true), sources);
    expect(open.blocked).toBe(false);
    expect(blocksDatasets(open, document, [])).toBe(false);
  });
});

describe('WarehouseAction', () => {
  it('stays, disabled, and says why', async () => {
    render(
      <WarehouseAccessProvider value={warehouseAccessOf(access([finance]), [])}>
        <WarehouseAction>
          <Button>Add dataset</Button>
        </WarehouseAction>
        <WarehouseAction blocked={false}>
          <Button>Edit</Button>
        </WarehouseAction>
      </WarehouseAccessProvider>,
    );
    const add = screen.getByRole('button', { name: 'Add dataset' });
    expect(add).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
    await userEvent.hover(add.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Needs access to the connection “Finance warehouse”');
  });
});
