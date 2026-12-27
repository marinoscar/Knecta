/**
 * A table, a field or a join to choose, with "Leave as no data yet" first.
 * A model can have thousands: the list is searched by typing and shows the
 * first ones only.
 */
import { useMemo } from 'react';
import { Autocomplete, TextField, Typography, createFilterOptions } from '@mui/material';

import { MONO_FONT } from '../business/businessGraphStyle';
import { NO_DATA_YET } from './connectText';

export interface DataOption {
  /** Null: no data yet. */
  value: string | null;
  /** Beside the name, such as "Strong match". */
  hint?: string;
}

const NONE: DataOption = { value: null };
const SHOWN = 200;
const filter = createFilterOptions<DataOption>({ limit: SHOWN, stringify: (o) => o.value ?? NO_DATA_YET });
const mono = { fontFamily: MONO_FONT };

export interface DataPickerProps {
  /** The accessible name. */
  label: string;
  value: string | null;
  options: DataOption[];
  onChange: (value: string | null) => void;
  /** The list was asked for. */
  onOpen?: () => void;
  loading?: boolean;
  /** Why the list could not be read. */
  error?: string | null;
  disabled?: boolean;
}

export function DataPicker({ label, value, options, onChange, onOpen, loading = false, error, disabled }: DataPickerProps) {
  // The same object between renders: a new one puts the chosen name back over what is being typed.
  const chosen = useMemo((): DataOption => ({ value }), [value]);
  return (
    <Autocomplete<DataOption, false, true>
      size="small"
      fullWidth
      disableClearable
      autoHighlight
      disabled={disabled}
      // The chosen one is always in the list, also before the list is here.
      options={[NONE, ...(value !== null && !options.some((o) => o.value === value) ? [{ value }] : []), ...options]}
      value={chosen}
      isOptionEqualToValue={(a, b) => a.value === b.value}
      getOptionLabel={(o) => o.value ?? NO_DATA_YET}
      filterOptions={filter}
      onOpen={onOpen}
      onChange={(_e, next) => next.value !== value && onChange(next.value)}
      noOptionsText={loading ? 'Reading the list...' : 'Nothing has this name'}
      renderOption={({ key: _key, ...props }, o) => (
        <li {...props} key={o.value ?? '\u0000none'} style={{ minHeight: 44, display: 'flex', flexWrap: 'wrap', columnGap: 12 }}>
          <Typography component="span" variant="body2" sx={{ overflowWrap: 'anywhere', ...(o.value !== null && mono) }}>
            {o.value ?? NO_DATA_YET}
          </Typography>
          {o.hint && (
            <Typography component="span" variant="caption" color="text.secondary">
              {o.hint}
            </Typography>
          )}
        </li>
      )}
      renderInput={(params) => (
        <TextField
          {...params}
          inputProps={{ ...params.inputProps, 'aria-label': label, style: value === null ? undefined : mono }}
          error={!!error}
          helperText={error ?? undefined}
          sx={{ '& .MuiInputBase-root': { minHeight: 44 } }}
        />
      )}
    />
  );
}
