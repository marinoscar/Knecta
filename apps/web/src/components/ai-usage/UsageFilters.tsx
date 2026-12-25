// The filters of the AI usage page. The page keeps them in the address.
import { Box, MenuItem, TextField } from '@mui/material';
import type { UsageFilters as Filters } from '../../types/aiUsage';
import { periodError, type UsagePeriod } from './period';
import { FEATURE_LABELS } from './usageLabels';

/** Below `md` a field is a touch target: at least 44 px tall. */
const TOUCH_FIELD = { '& .MuiInputBase-root': { minHeight: { xs: 44, md: 0 } } } as const;

export interface UsageFiltersProps {
  filters: Filters & UsagePeriod;
  /** Id and name of the people offered; null when the viewer may not read users. */
  people: ReadonlyArray<[string, string]> | null;
  models: readonly string[];
  onChange: (values: Partial<Record<keyof Filters, string | null>>) => void;
}

export function UsageFilters({ filters, people, models, onChange }: UsageFiltersProps) {
  const error = periodError(filters);

  const dayField = (key: 'from' | 'to', label: string, helperText?: string, invalid = false) => (
    <TextField
      size="small"
      type="date"
      label={label}
      value={filters[key]}
      onChange={(e) => onChange({ [key]: e.target.value || null })}
      InputLabelProps={{ shrink: true }}
      error={invalid}
      helperText={helperText}
      sx={TOUCH_FIELD}
      fullWidth
    />
  );

  const select = (key: 'userId' | 'feature' | 'model', label: string, any: string, options: ReadonlyArray<[string, string]>) => (
    <TextField
      select
      size="small"
      label={label}
      value={filters[key] ?? ''}
      onChange={(e) => onChange({ [key]: e.target.value || null })}
      SelectProps={{ displayEmpty: true }}
      InputLabelProps={{ shrink: true }}
      sx={TOUCH_FIELD}
      fullWidth
    >
      <MenuItem value="" sx={{ minHeight: 44 }}>
        {any}
      </MenuItem>
      {options.map(([value, text]) => (
        <MenuItem key={value} value={value} sx={{ minHeight: 44 }}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );

  return (
    <Box
      component="section"
      aria-label="Filters"
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: `repeat(${people ? 5 : 4}, minmax(0, 1fr))` },
        gap: 2,
        alignItems: 'start',
      }}
    >
      {dayField('from', 'From', 'Days are in UTC')}
      {dayField('to', 'To', error ?? undefined, error !== null)}
      {people && select('userId', 'Person', 'Everyone', people)}
      {select('feature', 'Feature', 'Any', Object.entries(FEATURE_LABELS))}
      {select('model', 'Model', 'Any', models.map((model) => [model, model]))}
    </Box>
  );
}
