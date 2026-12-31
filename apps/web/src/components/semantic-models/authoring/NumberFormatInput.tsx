/**
 * The number format of a field or a metric (NF.5, #1489): the one section every
 * editor uses. It says how a value is shown, never anything about the data.
 * "Automatic" is `null`: nothing is stored.
 */
import { useId, useMemo } from 'react';
import { Autocomplete, Box, FormControl, FormControlLabel, FormHelperText, FormLabel, MenuItem, Radio, RadioGroup, TextField, Typography } from '@mui/material';
import type { NumberFormatKind } from '../../../types';
import {
  CHOOSE_SCALE,
  KIND_LABELS,
  MAX_DECIMALS,
  MAX_UNIT_LENGTH,
  formatExample,
  numberFormatMissing,
  withKind,
  withPart,
  type StoredNumberFormat,
} from './numberFormatValue';

export interface NumberFormatInputProps {
  value: StoredNumberFormat | null;
  onChange: (next: StoredNumberFormat | null) => void;
  readOnly?: boolean;
  /** A problem the API found in the stored format. */
  error?: string;
  /** A value to write the example with; a made-up one without it. */
  sample?: number;
}

const AUTOMATIC = 'automatic';
const AUTOMATIC_TEXT = 'Knecta chooses from the query and the values.';
const DECIMAL_DEFAULTS: Partial<Record<NumberFormatKind, string>> = { number: 'Automatic', unit: 'Automatic' };

/** The ISO 4217 codes the browser knows. */
function currencyCodes(): string[] {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  return supported ? supported('currency') : [];
}

export function NumberFormatInput({ value, onChange, readOnly = false, error, sample }: NumberFormatInputProps) {
  const titleId = useId();
  const scaleId = useId();
  const currencies = useMemo(currencyCodes, []);
  const kind = value?.kind ?? null;
  const takesDecimals = kind === 'amount' || kind === 'percent' || kind === 'unit' || kind === 'number';
  const scaleMissing = kind === 'percent' && value?.percent_scale === undefined;
  const unitMissing = kind === 'unit' && numberFormatMissing(value) !== null;
  const example = formatExample(value, sample);

  const decimals = (
    <TextField
      label="Decimals"
      value={value?.decimals ?? ''}
      placeholder={kind ? DECIMAL_DEFAULTS[kind] : undefined}
      InputLabelProps={kind && DECIMAL_DEFAULTS[kind] ? { shrink: true } : undefined}
      inputProps={{ inputMode: 'numeric' }}
      InputProps={{ readOnly }}
      onChange={(e) => {
        if (!value) return;
        const typed = e.target.value.trim();
        if (typed === '') onChange(withPart(value, 'decimals', undefined));
        else if (/^\d+$/.test(typed)) onChange(withPart(value, 'decimals', Math.min(MAX_DECIMALS, Number(typed))));
      }}
      fullWidth
    />
  );

  return (
    <Box
      component="section"
      aria-labelledby={titleId}
      sx={{ border: 1, borderColor: error ? 'error.main' : 'divider', borderRadius: 1, px: 2, py: 1.75, display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}
    >
      <Typography id={titleId} component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
        Number format
      </Typography>
      <TextField
        select
        label="Kind"
        value={kind ?? AUTOMATIC}
        onChange={(e) => onChange(withKind(value, e.target.value === AUTOMATIC ? null : (e.target.value as NumberFormatKind)))}
        InputProps={{ readOnly }}
        SelectProps={{ readOnly, MenuProps: { MenuListProps: { 'aria-label': 'Kind' } } }}
        error={!!error}
        helperText={error ?? (kind === null ? AUTOMATIC_TEXT : undefined)}
        fullWidth
      >
        <MenuItem value={AUTOMATIC} sx={{ minHeight: 44 }}>
          Automatic
        </MenuItem>
        {(Object.keys(KIND_LABELS) as NumberFormatKind[]).map((k) => (
          <MenuItem key={k} value={k} sx={{ minHeight: 44 }}>
            {KIND_LABELS[k]}
          </MenuItem>
        ))}
      </TextField>

      {/* Two columns only where the section has the room: a narrow panel as well as a wide dialog */}
      {value && takesDecimals && (
        <Box sx={{ display: 'grid', gridTemplateColumns: kind === 'percent' || kind === 'number' ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: 2, alignItems: 'start' }}>
          {kind === 'unit' && (
            <TextField
              label="Unit"
              required
              value={value.unit ?? ''}
              onChange={(e) => onChange(withPart(value, 'unit', e.target.value))}
              InputProps={{ readOnly }}
              inputProps={{ maxLength: MAX_UNIT_LENGTH }}
              error={unitMissing && !readOnly}
              helperText={unitMissing && !readOnly ? 'For example: kg, days, km' : undefined}
              fullWidth
            />
          )}
          {decimals}
          {kind === 'amount' && (
            <Autocomplete
              options={currencies}
              value={value.currency ?? null}
              onChange={(_e, code) => onChange(withPart(value, 'currency', code ?? undefined))}
              readOnly={readOnly}
              autoHighlight
              sx={{ '& .MuiAutocomplete-clearIndicator, & .MuiAutocomplete-popupIndicator': { width: { xs: 44, sm: 30 }, height: { xs: 44, sm: 30 } } }}
              renderInput={(params) => <TextField {...params} label="Currency (optional)" placeholder="No currency" InputLabelProps={{ ...params.InputLabelProps, shrink: true }} />}
            />
          )}
        </Box>
      )}

      {value && kind === 'percent' && (
        <FormControl required error={scaleMissing && !readOnly}>
          <FormLabel id={scaleId} sx={{ typography: 'body2' }}>
            How the value is stored
          </FormLabel>
          <RadioGroup
            aria-labelledby={scaleId}
            aria-required
            value={value.percent_scale ?? ''}
            onChange={(_e, v) => !readOnly && onChange(withPart(value, 'percent_scale', v as 'fraction' | 'percent'))}
          >
            {(
              [
                ['fraction', '0.125 means 12.5%'],
                ['percent', '12.5 means 12.5%'],
              ] as const
            ).map(([scale, label]) => (
              <FormControlLabel key={scale} value={scale} label={label} disabled={readOnly && value.percent_scale !== scale} control={<Radio sx={scaleMissing && !readOnly ? { color: 'error.main' } : undefined} />} sx={{ minHeight: 44 }} />
            ))}
          </RadioGroup>
          {scaleMissing && !readOnly && <FormHelperText sx={{ ml: 0 }}>{CHOOSE_SCALE.replace(' to save', '')}</FormHelperText>}
        </FormControl>
      )}

      {value && (
        <Box role="status" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5, rowGap: 0.5, bgcolor: 'action.hover', borderRadius: 1, px: 1.75, py: 1.25, minWidth: 0 }}>
          <Typography variant="body2" color="text.secondary">
            Example
          </Typography>
          {example ? (
            <>
              <Typography component="span" sx={{ fontSize: 18, fontWeight: 600, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
                {example.text}
              </Typography>
              {example.note && (
                <Typography variant="body2" color="text.secondary">
                  {example.note}
                </Typography>
              )}
            </>
          ) : (
            <Typography variant="body2" color="text.secondary">
              {scaleMissing ? 'Shown once you choose how the value is stored.' : 'Shown once you give the unit.'}
            </Typography>
          )}
        </Box>
      )}
    </Box>
  );
}
