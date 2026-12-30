/** The selection of the step "Tables" (#1343): the tray and the ways it was made, the bar and sheet of a phone, and 2,000 tables. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { mockViewportWidth } from '../../../utils/viewport';
import {
  SEARCH, WAREHOUSE, bar, click, closeReview, findSchemaCard, many, openWarehouse, ref, renderWizard, draftOf, review, searchFor, selectedCount,
  serveCatalog, tableBox, type FakeConnection,
} from './fixtures';

// The 500 ms pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

let restore = () => {};
afterEach(() => restore());
const at = (width: number) => {
  restore = mockViewportWidth(width);
};

const ready = () => screen.findByRole('searchbox', { name: SEARCH });
const chips = () => within(screen.getByRole('list', { name: 'How the tables were selected' })).getAllByRole('button').map((b) => b.textContent);
const next = () => screen.getByRole('button', { name: 'Next: generate' });
const savedSelection = (log: ReturnType<typeof serveCatalog>) => log.saved.filter((body) => 'selection' in body).pop()?.selection;

const scrollsInside = (from: Element) => {
  for (let el: Element | null = from; el && el !== document.body; el = el.parentElement) {
    const { overflowY, maxHeight } = getComputedStyle(el);
    if (['auto', 'scroll'].includes(overflowY) && maxHeight !== '' && maxHeight !== 'none') return true;
  }
  return false;
};

describe.each([390, 900, 1440])('at %i px', (width) => {
  it('shows the count with Next off until a table is ticked, and Back', async () => {
    at(width);
    serveCatalog();
    renderWizard();
    await ready();
    expect(bar()).toHaveTextContent('No tables selected');
    expect(bar()).toHaveTextContent('up to 2,000 per model');
    expect(next()).toBeDisabled();
    expect(next()).toHaveAccessibleDescription('No tables selected');
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();

    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    expect(selectedCount()).toBe('1 table');
    expect(within(bar()).getByRole('progressbar', { name: '1 of the 2,000 tables a model takes' })).toBeInTheDocument();
    expect(next()).toBeEnabled();
    fireEvent.click(next());
    expect(screen.getByRole('region', { name: 'Summary' })).toBeInTheDocument();
  });
});

describe('on a phone', () => {
  it('keeps a bar in sight that opens the selection as a sheet', async () => {
    at(390);
    serveCatalog();
    renderWizard();
    await ready();
    expect(screen.getByRole('searchbox', { name: SEARCH })).toHaveAttribute('placeholder', 'Table, schema or database');
    expect(getComputedStyle(bar()).position).toBe('sticky');
    const see = within(bar()).getByRole('button', { name: 'See the 0 tables' });
    expect(see).toBeDisabled();
    expect(see).toHaveTextContent('See them');
    expect(screen.queryByRole('list', { name: 'How the tables were selected' })).not.toBeInTheDocument();

    await openWarehouse();
    // The page scrolls, not a box in it
    expect(scrollsInside(screen.getByRole('list', { name: 'Tables' }))).toBe(false);
    fireEvent.click(tableBox('orders'));
    fireEvent.click(tableBox('customers'));
    const sheet = await review();
    expect(within(sheet).getByRole('button', { name: 'Remove: 2 picked one by one' })).toBeInTheDocument();
    click('Remove customers');
    await closeReview();
    expect(selectedCount()).toBe('1 table');
    expect(tableBox('customers')).not.toBeChecked();
  });

  it('removes a way from the sheet, and brings it back', async () => {
    at(390);
    serveCatalog();
    renderWizard({ draft: draftOf([ref('orders', { via: 'schema' }), ref('customers')]) });
    await ready();
    const sheet = await review();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Remove: Whole schema sales.public · 1' }));
    expect(within(sheet).getByText('1 table removed.')).toBeInTheDocument();
    expect(selectedCount()).toBe('1 table');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Undo' }));
    expect(selectedCount()).toBe('2 tables');
  });
});

describe('on a wider screen', () => {
  it('has the tray under the lists and no bar', async () => {
    at(1440);
    serveCatalog();
    renderWizard();
    await ready();
    expect(within(bar()).getByText('Tick tables, select all that a search finds, or add a whole schema.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'See them' })).not.toBeInTheDocument();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    expect(within(bar()).getByRole('button', { name: 'See the table' })).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(tableBox('customers'));
    expect(within(bar()).getByRole('button', { name: 'See the 2 tables' })).toBeInTheDocument();
  });
});

describe('how the selection was made', () => {
  const WAYS = [
    ref('orders', { via: 'schema' }),
    ref('customers', { via: 'schema' }),
    ref('order.items', { via: 'search', q: 'Ord' }),
    ref('order_notes', { via: 'search', q: 'ord' }),
    ref('employees', { schema: 'hr', via: 'documents' }),
    ref('by_hand'),
  ];

  it('shows a resumed draft by its ways, those picked one by one last', async () => {
    serveCatalog();
    renderWizard({ draft: draftOf([ref('by_hand'), ...WAYS.slice(0, -1)]) });
    await ready();
    expect(chips()).toEqual(['Whole schema sales.public · 2', 'Search "Ord" · 2', 'In your documents · 1', '1 picked one by one']);
  });

  it('removes the tables of one way only, says so, and brings them back', async () => {
    const log = serveCatalog();
    renderWizard({ draft: draftOf(WAYS) });
    await ready();
    click('Remove: Search "Ord" · 2');
    expect(screen.getByText('2 tables removed.')).toBeInTheDocument();
    expect(selectedCount()).toBe('4 tables');
    expect(chips()).toEqual(['Whole schema sales.public · 2', 'In your documents · 1', '1 picked one by one']);
    // The rest keep how they came in, on the server too
    await waitFor(() => expect(savedSelection(log)).toEqual([WAYS[0], WAYS[1], WAYS[4], WAYS[5]]), { timeout: 4000 });
    click('Undo');
    expect(selectedCount()).toBe('6 tables');
    expect(chips()).toHaveLength(4);
  });

  it('names the connection when two have a whole schema of the same name', async () => {
    const twin: FakeConnection = { ...WAREHOUSE, id: 'wh2', name: 'Replica' };
    serveCatalog({ connections: [WAREHOUSE, twin] });
    renderWizard({ draft: draftOf([ref('orders', { via: 'schema' }), ref('orders', { connectionId: 'wh2', via: 'schema' })]) });
    await ready();
    expect(chips()).toEqual(['Warehouse: Whole schema sales.public · 1', 'Replica: Whole schema sales.public · 1']);
  });

  it('follows what is done in the step', async () => {
    const log = serveCatalog();
    renderWizard();
    fireEvent.click(within(await findSchemaCard('hr')).getByRole('button', { name: 'Add the whole schema' }));
    await waitFor(() => expect(chips()).toEqual(['Whole schema sales.hr · 1']));
    searchFor('ord');
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 2' }));
    await waitFor(() => expect(chips()).toEqual(['Whole schema sales.hr · 1', 'Search "ord" · 2']));
    searchFor('cust');
    fireEvent.click(await screen.findByLabelText('Select customers, Warehouse, sales / public'));
    expect(chips()).toEqual(['Whole schema sales.hr · 1', 'Search "ord" · 2', '1 picked one by one']);
    await waitFor(
      () =>
        expect(savedSelection(log)).toEqual([
          ref('employees', { schema: 'hr', via: 'schema' }),
          ref('orders', { via: 'search', q: 'ord' }),
          ref('order.items', { via: 'search', q: 'ord' }),
          ref('customers'),
        ]),
      { timeout: 4000 },
    );
  });

  it('shows twelve ways, then the others, and keeps the focus beside the one removed', async () => {
    serveCatalog();
    renderWizard({ draft: draftOf(many(15, 'word_').map((q, i) => ref(`t${i}`, { via: 'search', q }))) });
    await ready();
    expect(chips()).toHaveLength(12);
    click('Show 3 more');
    expect(chips()).toHaveLength(15);
    click('Remove: Search "word_0001" · 1');
    expect(screen.getByRole('button', { name: 'Remove: Search "word_0002" · 1' })).toHaveFocus();
    click('Remove: Search "word_0014" · 1');
    expect(screen.getByRole('button', { name: 'Remove: Search "word_0013" · 1' })).toHaveFocus();
  });
});

describe('2,000 tables', () => {
  it('are drawn a page at a time', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(2000) } } }] });
    renderWizard({ draft: draftOf(many(2000).map((t) => ref(t, { via: 'schema' }))) });
    await ready();
    expect(selectedCount()).toBe('2,000 tables');
    expect(chips()).toEqual(['Whole schema sales.public · 2,000']);
    expect(screen.queryAllByRole('listitem').length).toBeLessThan(20);

    searchFor('table');
    await screen.findByRole('list', { name: 'Tables' });
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: /^Select / })).toHaveLength(25));

    const sheet = await review();
    expect(within(sheet).getByText('This is the most tables a model takes: 2,000.')).toBeInTheDocument();
    expect(within(within(sheet).getByRole('list', { name: 'Selected tables of Warehouse' })).getAllByRole('listitem')).toHaveLength(50);
  }, 20000);

});
