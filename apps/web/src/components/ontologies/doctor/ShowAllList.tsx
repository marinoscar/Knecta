import { useState, type ReactNode } from 'react';
import { Box, Button } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import { num } from './findingText';

/** Entries shown before "Show all". */
export const SHOWN_AT_FIRST = 20;

export interface ShowAllListProps<T> {
  items: T[];
  /** What the entries are, for the button: "214 fields". */
  what: string;
  /** Names the list, and the button: two lists of a page can have the same `what`. */
  label: string;
  render: (item: T, index: number) => ReactNode;
  sx?: SxProps<Theme>;
}

/** A list that starts with its first 20 entries; `render` returns each `li`. */
export function ShowAllList<T>({ items, what, label, render, sx }: ShowAllListProps<T>) {
  const [all, setAll] = useState(false);
  const long = items.length > SHOWN_AT_FIRST;
  const action = all ? `Show the first ${num(SHOWN_AT_FIRST)}` : `Show all ${what}`;
  return (
    <>
      <Box component="ul" aria-label={label} sx={[{ listStyle: 'none', m: 0, p: 0 }, ...(Array.isArray(sx) ? sx : [sx])]}>
        {(all ? items : items.slice(0, SHOWN_AT_FIRST)).map(render)}
      </Box>
      {long && (
        <Button onClick={() => setAll((v) => !v)} aria-expanded={all} aria-label={`${action} (${label})`} sx={{ mt: 0.5, ml: -1, minHeight: 44 }}>
          {action}
        </Button>
      )}
    </>
  );
}
