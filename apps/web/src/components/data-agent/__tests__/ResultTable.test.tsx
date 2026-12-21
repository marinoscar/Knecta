import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, within, waitFor } from '@testing-library/react';
import { render } from '../../../__tests__/utils/test-utils';
import { ResultTable } from '../ResultTable';
import type { ResultColumn } from '../../../types';

const columns: ResultColumn[] = [
  { name: 'region', label: 'Region', type: 'string' },
  { name: 'overdue_orders', label: 'Overdue orders', type: 'number' },
  { name: 'avg_days_overdue', label: 'avg_days_overdue', type: 'number' },
  { name: 'first_due', label: 'first_due', type: 'date' },
];
const rows = [
  ['Permian', 128, 9.4, '2026-12-03'],
  ['Bakken', 64, 12.8, '2026-12-01'],
  ['Eagle Ford', 97, 7.1, '2026-12-02'],
];

function bodyColumn(index: number): string[] {
  const table = screen.getByRole('table');
  const bodyRows = within(table).getAllByRole('row').slice(1);
  return bodyRows.map((r) => within(r).getAllByRole('cell')[index].textContent ?? '');
}

describe('ResultTable', () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows business labels with the column name in a tooltip, numbers right-aligned', async () => {
    render(<ResultTable columns={columns} rows={rows} rowCount={3} title="Overdue" />);
    expect(screen.getByRole('button', { name: 'Region' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Avg days overdue' })).toBeInTheDocument();
    fireEvent.mouseOver(screen.getByRole('button', { name: 'Overdue orders' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('overdue_orders');
    const cell = screen.getByText('128').closest('td')!;
    expect(cell).toHaveClass('MuiTableCell-alignRight');
    expect(screen.getByTestId('result-table-note')).toHaveTextContent('3 rows');
  });

  it('sorts by number, text and date columns', () => {
    render(<ResultTable columns={columns} rows={rows} rowCount={3} />);
    fireEvent.click(screen.getByRole('button', { name: 'Overdue orders' }));
    expect(bodyColumn(0)).toEqual(['Permian', 'Eagle Ford', 'Bakken']); // numbers start descending
    fireEvent.click(screen.getByRole('button', { name: 'Overdue orders' }));
    expect(bodyColumn(0)).toEqual(['Bakken', 'Eagle Ford', 'Permian']);
    fireEvent.click(screen.getByRole('button', { name: 'Region' }));
    expect(bodyColumn(0)).toEqual(['Bakken', 'Eagle Ford', 'Permian']); // text starts ascending
    fireEvent.click(screen.getByRole('button', { name: 'First due' }));
    expect(bodyColumn(0)).toEqual(['Permian', 'Eagle Ford', 'Bakken']);
    expect(screen.getByRole('columnheader', { name: /First due/ })).toHaveAttribute('aria-sort', 'descending');
  });

  it('copies the rows as tab-separated text in the shown order', async () => {
    render(<ResultTable columns={columns} rows={rows} rowCount={3} />);
    fireEvent.click(screen.getByRole('button', { name: 'Region' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    const text = writeText.mock.calls[0][0] as string;
    expect(text.split('\n')[0]).toBe('Region\tOverdue orders\tAvg days overdue\tFirst due');
    expect(text.split('\n')[1]).toBe('Bakken\t64\t12.8\t2026-12-01');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
  });

  it('downloads the rows on the message as CSV', async () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:x');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<ResultTable columns={columns} rows={rows} rowCount={3} title="Overdue work orders" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(click).toHaveBeenCalled();
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toContain('text/csv');
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    expect(text.replace(/^\uFEFF/, '').split('\r\n')).toEqual([
      'region,overdue_orders,avg_days_overdue,first_due',
      'Permian,128,9.4,2026-12-03',
      'Bakken,64,12.8,2026-12-01',
      'Eagle Ford,97,7.1,2026-12-02',
    ]);
  });

  it('labels a result cut to the stored rows and one cut at the row limit', () => {
    const { rerender } = render(<ResultTable columns={columns} rows={rows} rowCount={1240} />);
    expect(screen.getByTestId('result-table-note')).toHaveTextContent('1,240 rows · showing the first 3; Copy and Download CSV give these 3');
    rerender(<ResultTable columns={columns} rows={rows} rowCount={3} truncated />);
    expect(screen.getByTestId('result-table-note')).toHaveTextContent('the query stopped at its row limit');
  });
});
