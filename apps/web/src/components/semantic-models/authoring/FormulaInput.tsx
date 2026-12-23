/**
 * The formula of a metric (#625): a plain monospace text field, so it works
 * with a phone's keyboard and a screen reader, and "Insert a field", which
 * writes `dataset.field` at the caret from a searchable list of the model.
 */
import { useRef, useState, type ReactNode } from 'react';
import { Autocomplete, Box, Button, Popover, TextField, Typography, createFilterOptions } from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import type { FormulaField } from '../review/metricDocument';

/** A model can hold thousands of fields: the list draws the best matches only. */
const filterFields = createFilterOptions<FormulaField>({ limit: 100, stringify: (f) => `${f.dataset}.${f.field} ${f.label}` });

export interface FormulaInputProps {
  value: string;
  onChange: (value: string) => void;
  readOnly: boolean;
  fields: FormulaField[];
  error: boolean;
  helperText: ReactNode;
}

export function FormulaInput({ value, onChange, readOnly, fields, error, helperText }: FormulaInputProps) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  const search = useRef<HTMLInputElement | null>(null);
  /** The caret means something only once a person has been in the field. */
  const visited = useRef(false);
  const caret = useRef<number | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const insert = (f: FormulaField) => {
    const el = input.current;
    const start = visited.current && el ? el.selectionStart : value.length;
    const end = visited.current && el ? el.selectionEnd : value.length;
    onChange(value.slice(0, start) + f.reference + value.slice(end));
    caret.current = start + f.reference.length;
    setAnchor(null);
  };
  /** Back to the formula, after what was inserted: the popover keeps the focus until it is gone. */
  const refocus = () => {
    if (caret.current === null) return;
    input.current?.focus();
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  };

  return (
    <Box>
      <TextField
        label="Formula"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => {
          visited.current = true;
        }}
        inputRef={input}
        required={!readOnly}
        fullWidth
        multiline
        minRows={2}
        maxRows={14}
        error={error}
        inputProps={{ readOnly, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off' }}
        InputProps={{ sx: { '& textarea': { fontFamily: 'monospace' }, bgcolor: 'background.default' } }}
      />
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mt: 0.5 }}>
        <Typography variant="caption" color={error ? 'error' : 'text.secondary'} sx={{ flexGrow: 1, px: 1.75, py: 0.75, minWidth: 0, overflowWrap: 'anywhere' }}>
          {helperText}
        </Typography>
        {!readOnly && fields.length > 0 && (
          <Button size="small" startIcon={<AddIcon aria-hidden />} onClick={(e) => setAnchor(e.currentTarget)} sx={{ minHeight: { xs: 44, sm: 32 }, textTransform: 'none', flexShrink: 0 }}>
            Insert a field
          </Button>
        )}
      </Box>
      <Popover
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        // No animation: the list opens on focus and would be placed against a popover that still grows
        transitionDuration={0}
        TransitionProps={{ onEntered: () => search.current?.focus(), onExited: refocus }}
        slotProps={{ paper: { 'aria-label': 'Insert a field', role: 'dialog', sx: { p: 2, width: { xs: 'calc(100vw - 32px)', sm: 420 } } } as object }}
      >
        <Autocomplete
          options={fields}
          groupBy={(f) => f.dataset}
          getOptionLabel={(f) => f.reference}
          getOptionKey={(f) => f.reference}
          filterOptions={filterFields}
          openOnFocus
          // Room for the field's label when the list opens above it (a phone)
          slotProps={{ popper: { modifiers: [{ name: 'offset', options: { offset: [0, 10] } }] } }}
          onChange={(_e, f) => {
            if (f) insert(f);
          }}
          renderOption={(props, f) => (
            <Box component="li" {...props} key={f.reference} sx={{ minHeight: 44, display: 'flex', gap: 1, justifyContent: 'space-between !important' }}>
              <Typography component="span" variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                {f.field}
              </Typography>
              {f.label && (
                <Typography component="span" variant="caption" color="text.secondary">
                  {f.label}
                </Typography>
              )}
            </Box>
          )}
          renderInput={(params) => <TextField {...params} label="Search fields" inputRef={search} />}
        />
      </Popover>
    </Box>
  );
}
