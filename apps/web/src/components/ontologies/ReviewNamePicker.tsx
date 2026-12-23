/**
 * A searchable multi-select of names (datasets or concepts) for an answer
 * review (DIAG2.3). A chosen name that no longer exists keeps its chip, marked
 * and removable, so an old review stays readable after a rename.
 */
import { useRef } from 'react';
import { Autocomplete, Box, Chip, CircularProgress, TextField, Typography } from '@mui/material';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { REVIEW_MAX_NAMES } from './answerReviewModel';

export interface NameOption {
  name: string;
  /** The words people know it by, when they differ from the name. */
  label?: string | null;
}

export interface ReviewNamePickerProps {
  id: string;
  label: string;
  /** "dataset" or "concept". */
  noun: string;
  value: string[];
  onChange: (names: string[]) => void;
  options: NameOption[];
  /** The caller searches (the options already match what was typed). */
  onSearch?: (text: string) => void;
  onOpen?: () => void;
  loading?: boolean;
  loadError?: string | null;
  /** Chosen names known to be gone from the ontology. */
  staleNames: ReadonlySet<string>;
  /** A refused save: its text, and the names it is about. */
  error?: { text: string; names?: string[] };
  helperText: string;
  disabled?: boolean;
}

/** 44 px targets on a phone: the chips, their delete buttons and the arrow. */
const TOUCH_SX = {
  '& .MuiInputBase-root.MuiOutlinedInput-root': { minHeight: 44, pr: { xs: 6, sm: 5 } },
  '& .MuiChip-root': { height: { xs: 44, sm: 28 }, borderRadius: { xs: 22, sm: 14 }, maxWidth: '100%' },
  '& .MuiChip-deleteIcon': { boxSizing: 'border-box', width: { xs: 44, sm: 28 }, height: { xs: 44, sm: 28 }, p: { xs: 1.375, sm: 0.625 }, m: 0 },
  '& .MuiAutocomplete-popupIndicator': { width: { xs: 44, sm: 28 }, height: { xs: 44, sm: 28 } },
  '& .MuiAutocomplete-endAdornment': { top: { xs: 'calc(50% - 22px)', sm: 'calc(50% - 14px)' }, transform: 'none' },
} as const;

export function ReviewNamePicker({ id, label, noun, value, onChange, options, onSearch, onOpen, loading = false, loadError, staleNames, error, helperText, disabled }: ReviewNamePickerProps) {
  // The words of every option seen, so a chosen name keeps its label when a search moves on.
  const labels = useRef(new Map<string, string>());
  for (const o of options) labels.current.set(o.name, o.label || o.name);
  // The chosen names are always options, whatever the last search returned.
  const known = new Set(options.map((o) => o.name));
  const all = [...value.filter((v) => !known.has(v)), ...options.map((o) => o.name)];
  const text = (name: string) => labels.current.get(name) ?? name;
  const full = value.length >= REVIEW_MAX_NAMES;
  const refused = new Set(error?.names ?? []);
  const gone = value.filter((v) => staleNames.has(v));

  const helper = [
    error?.text,
    gone.length > 0 && !error ? `No longer in this ontology: ${gone.join(', ')}. You can keep or remove ${gone.length === 1 ? 'it' : 'them'}.` : null,
    loadError,
    full ? `${REVIEW_MAX_NAMES} is the most you can choose.` : helperText,
  ].filter(Boolean);

  return (
    <Autocomplete<string, true, true, false>
      id={id}
      multiple
      disableClearable
      filterSelectedOptions
      autoHighlight
      size="small"
      disabled={disabled}
      options={all}
      value={value}
      onChange={(_e, next) => onChange(next.slice(0, REVIEW_MAX_NAMES))}
      onOpen={onOpen}
      onInputChange={(_e, typed) => onSearch?.(typed)}
      filterOptions={(names, state) => {
        if (onSearch) return names;
        const q = state.inputValue.trim().toLowerCase();
        return q ? names.filter((n) => n.toLowerCase().includes(q) || text(n).toLowerCase().includes(q)) : names;
      }}
      getOptionLabel={text}
      isOptionEqualToValue={(a, b) => a === b}
      getOptionDisabled={() => full}
      loading={loading}
      loadingText={`Loading ${noun}s…`}
      noOptionsText={loadError ?? `No other ${noun} matches`}
      openText={`Show ${noun}s`}
      closeText={`Hide ${noun}s`}
      renderOption={(props, name) => (
        <Box component="li" {...props} key={name} sx={{ minHeight: 44, overflowWrap: 'anywhere' }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2">{text(name)}</Typography>
            {text(name) !== name && (
              <Typography variant="caption" color="text.secondary">
                {name}
              </Typography>
            )}
          </Box>
        </Box>
      )}
      renderTags={(names, getTagProps) =>
        names.map((name, index) => {
          const { key, ...tag } = getTagProps({ index });
          const stale = staleNames.has(name) || refused.has(name);
          return (
            <Chip
              key={key}
              {...tag}
              size="small"
              variant="outlined"
              color={refused.has(name) ? 'error' : stale ? 'warning' : 'default'}
              icon={stale ? <WarningAmberIcon aria-hidden /> : undefined}
              label={text(name)}
              aria-label={`${text(name)}${stale ? `, not a ${noun} of this ontology any more` : ''}. Press Delete to remove.`}
            />
          );
        })
      }
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          error={Boolean(error)}
          helperText={helper.join(' ')}
          FormHelperTextProps={{ sx: { overflowWrap: 'anywhere' } }}
          InputProps={{
            ...params.InputProps,
            endAdornment: (
              <>
                {loading && <CircularProgress size={16} aria-hidden />}
                {params.InputProps.endAdornment}
              </>
            ),
          }}
        />
      )}
      sx={TOUCH_SX}
    />
  );
}
