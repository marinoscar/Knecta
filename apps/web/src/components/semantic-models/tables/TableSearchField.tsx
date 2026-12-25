import { useEffect, useState } from 'react';
import { InputAdornment, TextField } from '@mui/material';
import { Search as SearchIcon } from '@mui/icons-material';

/** How long typing rests before the server is asked. */
export const SEARCH_DELAY_MS = 300;

/** `value`, once it has not changed for `ms`. */
export function useDebounced<T>(value: T, ms: number = SEARCH_DELAY_MS): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** The search box of a table picker. The caller debounces what it asks the server (`useDebounced`). */
export function TableSearchField({ value, onChange, label = 'Search tables' }: { value: string; onChange: (value: string) => void; label?: string }) {
  return (
    <TextField
      fullWidth
      label={label}
      placeholder="Table name..."
      value={value}
      onChange={(e) => onChange(e.target.value)}
      InputLabelProps={{ shrink: true }}
      inputProps={{ maxLength: 200 }}
      InputProps={{
        startAdornment: (
          <InputAdornment position="start">
            <SearchIcon fontSize="small" aria-hidden />
          </InputAdornment>
        ),
      }}
    />
  );
}
