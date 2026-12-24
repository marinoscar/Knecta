/** "Choose tables" on a phone (#641): three tabs, and a footer with the count and Next. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { mockViewportWidth } from '../../../utils/viewport';
import { findTreeRow, ref, renderWizard, retryOf, serveCatalog } from './fixtures';

let restore: () => void;
beforeEach(() => {
  restore = mockViewportWidth(390);
});
afterEach(() => restore());

const tab = (name: RegExp) => screen.getByRole('tab', { name });
const footer = () => screen.getByRole('region', { name: 'Selection' });

describe('phone layout', () => {
  it('shows one panel at a time and keeps the selection across the tabs', async () => {
    serveCatalog();
    renderWizard();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Browse', 'Tables', 'Selected']);
    expect(screen.queryByRole('heading', { name: 'Selected' })).not.toBeInTheDocument();
    expect(within(footer()).getByRole('status')).toHaveTextContent('0 tables');
    expect(within(footer()).getByRole('button', { name: 'Next' })).toBeDisabled();

    fireEvent.click(await findTreeRow('Warehouse'));
    fireEvent.click(tab(/^Tables$/));
    // Cards, not a table, below a desktop
    const list = await screen.findByRole('list', { name: 'Tables' });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    fireEvent.click(within(list).getByLabelText('Select orders, Warehouse, sales / public'));

    expect(within(footer()).getByRole('status')).toHaveTextContent('1 table');
    expect(tab(/^Selected \(1\)$/)).toBeInTheDocument();
    fireEvent.click(tab(/^Selected/));
    expect(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).toHaveTextContent('orders');
    fireEvent.click(tab(/^Browse$/));
    fireEvent.click(tab(/^Tables$/));
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeChecked();

    fireEvent.click(within(footer()).getByRole('button', { name: 'Next' }));
    expect(screen.getByLabelText('Model name *')).toBeInTheDocument();
  });

  it('opens a card on a press and ticks only with its box', async () => {
    serveCatalog();
    renderWizard();
    fireEvent.click(await findTreeRow('Warehouse'));
    fireEvent.click(tab(/^Tables$/));
    fireEvent.click(await screen.findByText('customers'));
    expect(await screen.findByRole('dialog', { name: 'customers' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Selection', hidden: true })).toHaveTextContent('0 tables');
  });

  it('starts a retried run on its name and goes back to the tabs', async () => {
    serveCatalog();
    renderWizard({ state: retryOf([ref('orders'), ref('customers')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    expect(tab(/^Selected \(2\)$/)).toBeInTheDocument();
    expect(within(footer()).getByRole('status')).toHaveTextContent('2 tables');
  });
});
