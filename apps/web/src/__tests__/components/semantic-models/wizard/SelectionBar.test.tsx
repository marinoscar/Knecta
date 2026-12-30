/** "Choose tables" on every size (#893): the page scrolls, not a box in it, and the bar with the count and Next is always there. */
import { describe, it, expect, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { mockViewportWidth } from '../../../utils/viewport';
import { LAKE, WAREHOUSE, bar, card, click, closeReview, findCard, many, openWarehouse, ref, renderWizard, draftOf, review, serveCatalog, tableBox } from './fixtures';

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

  it('shows the bar with Next off until a table is ticked, and Back, on every screen', async () => {
    at(width);
    serveCatalog();
    renderWizard();
    const next = () => within(bar()).getByRole('button', { name: /^Next/ });
    await findCard('Warehouse');
    expect(getComputedStyle(bar()).position).toBe('sticky');
    expect(bar()).toHaveTextContent('No tables yet');
    expect(next()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();

    await openWarehouse();
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    fireEvent.click(tableBox('orders'));
    expect(within(bar()).getByRole('status')).toHaveTextContent('1 table from 1 source');
    fireEvent.click(next());
    expect(screen.getByRole('region', { name: 'Summary' })).toBeInTheDocument();
  });
});

describe('the bar', () => {
  it('is short on a phone', async () => {
    at(390);
    serveCatalog();
    renderWizard();
    await openWarehouse();
    expect(screen.getByRole('list', { name: 'Tables of public' })).toBeInTheDocument();
    fireEvent.click(tableBox('orders'));
    expect(within(bar()).getByRole('button', { name: '1 table from 1 source. Review the selection' })).toHaveTextContent(/^11 table$/);
    expect(within(bar()).getByRole('button', { name: 'Next' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Add from another source' })).not.toBeInTheDocument();
  });

  it('offers no other source when one connection is chosen', async () => {
    at(900);
    serveCatalog();
    renderWizard();
    await openWarehouse();
    expect(screen.queryByRole('button', { name: 'Add from another source' })).not.toBeInTheDocument();
  });

  it('leads to another source from a wider screen, but not on the sources', async () => {
    at(900);
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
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
    renderWizard({ draft: draftOf([ref('orders'), ref('customers')]) });
    await waitFor(() => expect(card('Warehouse')).toHaveAccessibleName(/2 selected/));
    await review();
    click('Remove customers');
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

describe('the panel beside the screens, from 1200 px', () => {
  const panel = () => screen.getByRole('region', { name: 'Selected tables' });

  it('is there on every screen, and the count in the bar is plain text', async () => {
    at(1440);
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard({ draft: draftOf([ref('orders'), ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })]) });
    await findCard('Warehouse');
    expect(within(bar()).queryByRole('button', { name: /Review/ })).not.toBeInTheDocument();
    expect(bar()).toHaveTextContent('2 tables from 2 sources');
    expect(within(panel()).queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(within(panel()).getByText('Lake · raw / Top folder')).toBeInTheDocument();
    expect(within(panel()).getByText('Tables from two connections.')).toBeInTheDocument();
    expect(within(panel()).getByText('Estimated time')).toBeInTheDocument();

    await openWarehouse();
    fireEvent.click(tableBox('customers'));
    fireEvent.click(within(panel()).getByRole('button', { name: 'Remove customers' }));
    expect(tableBox('customers')).not.toBeChecked();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Clear all' }));
    expect(bar()).toHaveTextContent('No tables yet');
    fireEvent.click(within(bar()).getByRole('button', { name: 'Undo' }));
    expect(bar()).toHaveTextContent('2 tables from 2 sources');
  });

  it('starts with five tables of a source, and never scrolls inside the page', async () => {
    at(1440);
    serveCatalog();
    renderWizard({ draft: draftOf(many(60).map((t) => ref(t))) });
    await findCard('Warehouse');
    const rows = () => within(panel()).getAllByRole('listitem');
    expect(rows()).toHaveLength(5);
    click('Show 50 more of 55 tables of Warehouse');
    expect(rows()).toHaveLength(55);
    for (let el: HTMLElement | null = rows()[0]; el && el !== document.body; el = el.parentElement) {
      expect(['auto', 'scroll']).not.toContain(getComputedStyle(el).overflowY);
    }
  });

  it('is not there below that: a sheet is', async () => {
    at(1199);
    serveCatalog();
    renderWizard();
    await findCard('Warehouse');
    expect(screen.queryByRole('region', { name: 'Selected tables' })).not.toBeInTheDocument();
    expect(within(bar()).getByRole('button', { name: /Review the selection$/ })).toBeInTheDocument();
  });
});
