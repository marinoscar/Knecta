/** "Choose tables" on every size (#893): the page scrolls, not a box in it, and the bar with the count and Next is always there. */
import { describe, it, expect, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { mockViewportWidth } from '../../../utils/viewport';
import { LAKE, WAREHOUSE, bar, card, click, closeReview, findCard, openWarehouse, ref, renderWizard, retryOf, review, serveCatalog, tableBox } from './fixtures';

let restore = () => {};
afterEach(() => restore());
const at = (width: number) => {
  restore = mockViewportWidth(width);
};

describe.each([390, 900, 1440])('at %i px', (width) => {
  it('starts with cards that nothing scrolls inside the page', async () => {
    at(width);
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard();
    await findCard('Warehouse');
    for (const name of ['Warehouse', 'Lake']) {
      for (let el = card(name).parentElement; el && el !== document.body; el = el.parentElement) {
        const { overflowY, maxHeight } = getComputedStyle(el);
        expect(['auto', 'scroll'].includes(overflowY) && maxHeight !== '' && maxHeight !== 'none').toBe(false);
      }
    }
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('shows the bar with Next off until a table is ticked, and Cancel, on every screen', async () => {
    at(width);
    serveCatalog();
    renderWizard();
    const next = () => within(bar()).getByRole('button', { name: /^Next/ });
    await findCard('Warehouse');
    expect(getComputedStyle(bar()).position).toBe('sticky');
    expect(bar()).toHaveTextContent('No tables yet');
    expect(next()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    await openWarehouse();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    fireEvent.click(tableBox('orders'));
    expect(within(bar()).getByRole('status')).toHaveTextContent('1 table from 1 source');
    fireEvent.click(next());
    expect(screen.getByLabelText('Model name *')).toBeInTheDocument();
  });
});

describe('the bar', () => {
  it('is short on a phone', async () => {
    at(390);
    serveCatalog();
    renderWizard();
    await openWarehouse();
    // Cards, not a table, below a desktop
    expect(screen.getByRole('list', { name: 'Tables' })).toBeInTheDocument();
    fireEvent.click(tableBox('orders'));
    expect(within(bar()).getByRole('button', { name: '1 table from 1 source. Review the selection' })).toHaveTextContent(/^11 table$/);
    expect(within(bar()).getByRole('button', { name: 'Next' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Add from another source' })).not.toBeInTheDocument();
  });

  it('leads to another source from a wider screen, but not on the sources', async () => {
    at(900);
    serveCatalog();
    renderWizard();
    await findCard('Warehouse');
    expect(screen.queryByRole('button', { name: 'Add from another source' })).not.toBeInTheDocument();
    await openWarehouse();
    click('Add from another source');
    expect(card('Warehouse')).toBeInTheDocument();
  });

  it('opens the selection, where tables can be removed', async () => {
    at(390);
    serveCatalog();
    renderWizard({ state: retryOf([ref('orders'), ref('customers')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await waitFor(() => expect(card('Warehouse')).toHaveAccessibleName(/2 selected/));
    await review();
    click('Remove customers, sales / public');
    await closeReview();
    expect(within(bar()).getByRole('status')).toHaveTextContent('1 table from 1 source');
    expect(card('Warehouse')).toHaveAccessibleName(/1 selected/);
  });

  it('keeps a press on a table for its columns', async () => {
    at(390);
    serveCatalog();
    renderWizard();
    await openWarehouse();
    fireEvent.click(screen.getByText('customers'));
    expect(await screen.findByRole('dialog', { name: 'customers' })).toBeInTheDocument();
    expect(bar()).toHaveTextContent('No tables yet');
  });
});
