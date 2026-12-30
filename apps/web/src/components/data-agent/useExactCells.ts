/**
 * The cells of a table that have an exact value (§8.15): they share one tab
 * stop, and the arrow keys move between them.
 */
import { useState, type KeyboardEvent } from 'react';

export const exactCellSx = {
  '&:focus-visible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 },
} as const;

/** `cells`: the `row:column` of every cell with an exact value, in reading order. */
export function useExactCells(cells: string[]) {
  const [focused, setFocused] = useState<string | null>(null);
  const tabCell = focused && cells.includes(focused) ? focused : cells[0];

  const handleKey = (event: KeyboardEvent<HTMLElement>, key: string) => {
    const [row, column] = key.split(':').map(Number);
    const at = cells.indexOf(key);
    let next: string | undefined;
    if (event.key === 'ArrowRight') next = cells[at + 1];
    else if (event.key === 'ArrowLeft') next = cells[at - 1];
    else if (event.key === 'ArrowDown') next = cells.find((k) => k.endsWith(`:${column}`) && Number(k.split(':')[0]) > row);
    else if (event.key === 'ArrowUp') next = [...cells].reverse().find((k) => k.endsWith(`:${column}`) && Number(k.split(':')[0]) < row);
    else return;
    event.preventDefault();
    if (next) event.currentTarget.closest('table')?.querySelector<HTMLElement>(`[data-exact="${next}"]`)?.focus();
  };

  /** The props of one of those cells: `shown` is its text, `exact` the raw value. */
  return (key: string, shown: string, exact: string) => ({
    'aria-label': `${shown}, exact value ${exact}`,
    'data-exact': key,
    tabIndex: key === tabCell ? 0 : -1,
    onFocus: () => setFocused(key),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => handleKey(event, key),
  });
}
