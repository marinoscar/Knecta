/** "In your documents" of the step "Tables" (#1343): the tables the draft's notes and files name. */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  SEARCH, WAREHOUSE, LAKE, click, fail, last, many, renderWizard, searchFor, selectedCount, serveCatalog, tableBox, type FakeOptions,
} from './fixtures';

const soon = { timeout: 3000 };
const chip = () => screen.getByRole('button', { name: 'In your documents' });
const title = (text: string) => screen.findByRole('heading', { level: 2, name: text }, soon);

async function start(documents: FakeOptions['documents'], connections = [WAREHOUSE]) {
  const log = serveCatalog({ connections, documents });
  renderWizard();
  await screen.findByRole('searchbox', { name: SEARCH });
  return log;
}
const two = { items: [{ table: 'orders', sections: 3 }, { table: 'customers' }] };

describe('in your documents', () => {
  it('lists the named tables of the draft, and only when asked', async () => {
    const log = await start(two, [WAREHOUSE, LAKE]);
    expect(chip()).toHaveAttribute('aria-pressed', 'false');
    expect(log.documents).toEqual([]);
    fireEvent.click(chip());
    expect(chip()).toHaveAttribute('aria-pressed', 'true');
    await title('2 tables are named in your documents');
    expect(within(screen.getByRole('list', { name: 'Tables' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'ordersWarehouse · sales › public · Table',
      'customersWarehouse · sales › public · Table',
    ]);
    expect(screen.getByText(/From all chosen connections; the search and its filters do not count here\./)).toBeInTheDocument();
    expect(Object.fromEntries(log.documents[0])).toEqual({ page: '1', pageSize: '25' });

    fireEvent.click(chip());
    expect(screen.queryByRole('list', { name: 'Tables' })).not.toBeInTheDocument();
  });

  it('gives way to the search when the person types', async () => {
    await start(two);
    fireEvent.click(chip());
    await title('2 tables are named in your documents');
    searchFor('ord');
    expect(chip()).toHaveAttribute('aria-pressed', 'false');
    await title('2 tables match');
  });

  it('counts a table ticked there as picked one by one', async () => {
    const log = await start(two);
    fireEvent.click(chip());
    fireEvent.click(await screen.findByLabelText('Select orders, Warehouse, sales / public', {}, soon));
    expect(screen.getByRole('button', { name: 'Remove: 1 picked one by one' })).toBeInTheDocument();
    await waitFor(() => expect(last(log.saved.filter((b) => 'selection' in b))?.selection).toEqual([{ connectionId: 'wh', database: 'sales', schema: 'public', table: 'orders' }]), { timeout: 4000 });
  });

  it('takes all of them', async () => {
    const log = await start(two);
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 2' }, soon));
    await waitFor(() => expect(selectedCount()).toBe('2 tables'));
    expect(screen.getByRole('button', { name: 'Remove: In your documents · 2' })).toBeInTheDocument();
    await waitFor(
      () => expect((last(log.saved.filter((b) => 'selection' in b))?.selection as { via?: string }[] | undefined)?.map((t) => t.via)).toEqual(['documents', 'documents']),
      { timeout: 4000 },
    );
    expect(tableBox('customers')).toBeChecked();
    // All of them were on the page: nothing more is read
    expect(log.documents).toHaveLength(1);
  });

  it('reads every page to take all of them', async () => {
    const log = await start({ items: many(120).map((table) => ({ table })) });
    fireEvent.click(chip());
    await title('120 tables are named in your documents');
    click('Next');
    await screen.findByText('26 to 50 of 120');
    expect(last(log.documents)!.get('page')).toBe('2');
    click('Select all 120');
    await waitFor(() => expect(selectedCount()).toBe('120 tables'));
    expect(log.documents.slice(2).map((p) => [p.get('page'), p.get('pageSize')])).toEqual([['1', '100'], ['2', '100']]);
  });

  it('offers no "Select all" above 2,000', async () => {
    await start({ items: many(2001).map((table) => ({ table })) });
    fireEvent.click(chip());
    expect(await screen.findByText('Too many to select at once', {}, soon)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Select all/ })).not.toBeInTheDocument();
  });

  it('says when no table is named', async () => {
    await start({});
    fireEvent.click(chip());
    await title('No table is named in your documents');
    expect(screen.getByText(/Knecta looks for table names in your notes and files, once a file is read\./)).toBeInTheDocument();
  });

  it('says when the documents name more than were looked up', async () => {
    await start({ ...two, namesCut: true });
    fireEvent.click(chip());
    expect(await screen.findByText(/Your documents name more tables than Knecta looked up\./, {}, soon)).toBeInTheDocument();
  });

  it('never reads as complete when a connection could not be read', async () => {
    const log = await start({ ...two, partial: [{ connectionId: 'wh', reason: 'timeout' }] });
    fireEvent.click(chip());
    await title('2 tables found in your documents so far');
    expect(screen.getByRole('alert')).toHaveTextContent('Warehouse: it could not be read in time or at all.');
    expect(screen.getByRole('button', { name: 'Select all' })).toBeInTheDocument();
    click('Try again');
    await waitFor(() => expect(log.documents.length).toBeGreaterThan(1));
  });

  it.each([
    ['a draft that is gone', 404, 'DRAFT_NOT_FOUND', 'This draft no longer exists. It started a run, was deleted, or was not changed for 7 days.'],
    ['a connection that is gone', 404, undefined, 'One of the chosen connections was deleted, or you have no access to it any more. Go back to Connections and take it out.'],
    ['a type that cannot be listed', 422, 'SOURCE_NOT_DISCOVERABLE', 'Knecta cannot list the tables of one of the chosen connections. Go back to Connections and take it out.'],
    ['too many requests', 429, undefined, 'Too many requests. Try again in a minute.'],
  ])('says why they could not be read: %s, and tries again', async (_label, status, code, words) => {
    await start(two);
    server.use(http.get('*/api/semantic-models/drafts/:id/tables-in-documents', () => fail(status, code), { once: true }));
    fireEvent.click(chip());
    const alert = await screen.findByRole('alert', {}, soon);
    expect(alert).toHaveTextContent(words);
    expect(screen.getByRole('heading', { level: 2, name: 'Your documents could not be read' })).toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await title('2 tables are named in your documents');
  });
});
