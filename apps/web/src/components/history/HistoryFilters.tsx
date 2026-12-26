// The filters of a history list (#1173): person, kind of change, period and the
// name of an element. Below `sm` the first three open in a sheet.
import CloseIcon from '@mui/icons-material/Close';
import SearchIcon from '@mui/icons-material/Search';
import TuneIcon from '@mui/icons-material/Tune';
import { Box, Button, Drawer, IconButton, InputAdornment, MenuItem, TextField, Typography } from '@mui/material';
import { useEffect, useId, useRef, useState } from 'react';

import { HISTORY_MAX_QUERY, HISTORY_TYPES, type HistoryLayer, type HistoryPerson, type HistoryType } from '../../services/changeHistory';
import { useBreakpoint } from '../../ui';
import { SEARCH_DELAY_MS } from '../semantic-models/tables/TableSearchField';
import { DEFAULT_PERIOD, PERIOD_LABELS, type HistoryFilterValues } from './useHistoryAddress';

export const TYPE_LABELS: Record<HistoryType, string> = {
  edit: 'Edits',
  review: 'Reviews',
  import: 'Imports',
  generation: 'Generation',
  check: 'Checks',
  restore: 'Restores',
  pinned: 'Pinned versions',
};

/** A business layer has no reviews and no checks. */
const BUSINESS_TYPES: readonly HistoryType[] = ['edit', 'import', 'generation', 'restore', 'pinned'];

const SEARCH_PLACEHOLDER: Record<HistoryLayer, string> = {
  model: 'Search an element: dataset, field, metric...',
  business: 'Search a concept or relationship...',
};

/** Below `md` a field is a touch target: at least 44 px tall. */
const TOUCH_FIELD = { '& .MuiInputBase-root': { minHeight: { xs: 44, md: 40 } } } as const;

/** Reports the text after a pause; shows the one in the address when that changes from outside. */
function ElementSearch({ value, placeholder, onSearch }: { value: string; placeholder: string; onSearch: (q: string) => void }) {
  const [text, setText] = useState(value);
  const reported = useRef(value);
  const search = useRef(onSearch);
  search.current = onSearch;

  useEffect(() => {
    if (value === reported.current) return;
    reported.current = value;
    setText(value);
  }, [value]);

  const report = (next: string) => {
    reported.current = next;
    search.current(next);
  };
  useEffect(() => {
    const next = text.trim();
    if (next === reported.current) return undefined;
    const timer = setTimeout(() => report(next), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <TextField
      size="small"
      type="search"
      fullWidth
      value={text}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      inputProps={{ 'aria-label': 'Search an element', maxLength: HISTORY_MAX_QUERY }}
      InputProps={{
        startAdornment: (
          <InputAdornment position="start">
            <SearchIcon fontSize="small" aria-hidden />
          </InputAdornment>
        ),
        endAdornment: text ? (
          <InputAdornment position="end">
            <IconButton
              edge="end"
              aria-label="Clear the search"
              onClick={() => {
                setText('');
                report('');
              }}
              sx={{ width: { xs: 44, md: 32 }, height: { xs: 44, md: 32 } }}
            >
              <CloseIcon fontSize="small" />
            </IconButton>
          </InputAdornment>
        ) : undefined,
      }}
      // The browser's own clear button would duplicate ours.
      sx={{ ...TOUCH_FIELD, '& input[type=search]::-webkit-search-cancel-button': { display: 'none' } }}
    />
  );
}

export interface HistoryFiltersProps {
  layer: HistoryLayer;
  filters: HistoryFilterValues;
  authors: readonly HistoryPerson[];
  onChange: (values: Partial<HistoryFilterValues>) => void;
  onClear: () => void;
}

export function HistoryFilters({ layer, filters, authors, onChange, onClear }: HistoryFiltersProps) {
  const { isPhone } = useBreakpoint();
  const [open, setOpen] = useState(false);
  const titleId = useId();

  const people = authors.map((a) => [a.id, a.displayName || 'Unnamed person'] as const);
  // A link can name a person who is no longer in the list.
  if (filters.person && !authors.some((a) => a.id === filters.person)) people.push([filters.person, 'Another person']);
  const types = (layer === 'model' ? HISTORY_TYPES : BUSINESS_TYPES).map((type) => [type, TYPE_LABELS[type]] as const);
  if (filters.type && !types.some(([type]) => type === filters.type)) types.push([filters.type, TYPE_LABELS[filters.type]]);

  const select = (key: 'person' | 'type' | 'period', label: string, any: string | null, options: ReadonlyArray<readonly [string, string]>) => (
    <TextField
      select
      fullWidth
      size="small"
      label={label}
      value={filters[key]}
      onChange={(e) => onChange({ [key]: e.target.value })}
      SelectProps={{ displayEmpty: true }}
      InputLabelProps={{ shrink: true }}
      sx={TOUCH_FIELD}
    >
      {any && (
        <MenuItem value="" sx={{ minHeight: 44 }}>
          {any}
        </MenuItem>
      )}
      {options.map(([value, text]) => (
        <MenuItem key={value} value={value} sx={{ minHeight: 44 }}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );
  const selects = (
    <>
      {select('person', 'Person', 'Anyone', people)}
      {select('type', 'Kind of change', 'Any kind of change', types)}
      {select(
        'period',
        'Period',
        null,
        // Digit-like keys come first and in order, "all" last.
        Object.entries(PERIOD_LABELS),
      )}
    </>
  );
  const search = <ElementSearch value={filters.element} placeholder={SEARCH_PLACEHOLDER[layer]} onSearch={(element) => onChange({ element })} />;

  if (!isPhone) {
    return (
      <Box
        component="section"
        aria-label="Filters"
        sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(3, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr)) minmax(0, 1.6fr)' }, gap: 2, alignItems: 'start' }}
      >
        {selects}
        <Box sx={{ gridColumn: { xs: '1 / -1', lg: 'auto' } }}>{search}</Box>
      </Box>
    );
  }

  const active = [filters.person, filters.type, filters.period !== DEFAULT_PERIOD].filter(Boolean).length;
  return (
    <Box component="section" aria-label="Filters" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {search}
      <Button variant="outlined" startIcon={<TuneIcon />} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} sx={{ minHeight: 44 }}>
        {active > 0 ? `Filters (${active})` : 'Filters'}
      </Button>
      <Drawer
        anchor="bottom"
        open={open}
        onClose={() => setOpen(false)}
        PaperProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, sx: { maxHeight: '80%', borderTopLeftRadius: 16, borderTopRightRadius: 16 } }}
      >
        <Box sx={{ px: 2, pt: 1, pb: 'calc(16px + env(safe-area-inset-bottom, 0px))', display: 'flex', flexDirection: 'column', gap: 2.5 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography id={titleId} variant="h6" component="h2">
              Filters
            </Typography>
            <IconButton edge="end" aria-label="Close the filters" onClick={() => setOpen(false)} sx={{ width: 44, height: 44 }}>
              <CloseIcon />
            </IconButton>
          </Box>
          {selects}
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button fullWidth variant="outlined" disabled={active === 0 && !filters.element} onClick={onClear} sx={{ minHeight: 44 }}>
              Clear filters
            </Button>
            <Button fullWidth variant="contained" onClick={() => setOpen(false)} sx={{ minHeight: 44 }}>
              Show versions
            </Button>
          </Box>
        </Box>
      </Drawer>
    </Box>
  );
}
