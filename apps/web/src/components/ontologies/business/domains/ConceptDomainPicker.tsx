/**
 * The domain of a concept (SMQ.21): the domains of the ontology,
 * "Unassigned", or a new name typed in. Typing a name that no domain has
 * offers `New domain "<name>"`; Enter takes it.
 */
import { Autocomplete, TextField, createFilterOptions } from '@mui/material';
import { UNASSIGNED_DOMAIN, domainNameProblem } from '../../../../services/businessOntology';

interface Option {
  value: string | null;
  label: string;
  /** A name no domain has yet. */
  create?: boolean;
}

export interface ConceptDomainPickerProps {
  /** The domain names to offer; "Unassigned" is always offered first. */
  domains: readonly string[];
  /** The chosen domain; null for none; undefined while nothing is chosen (a dialog). */
  value: string | null | undefined;
  onChange: (domain: string | null) => void;
  /** The accessible name ("Domain of Customer"). */
  label: string;
  /** A visible field label (dialogs); the drawer's fact already has one. */
  fieldLabel?: string;
  helperText?: string;
  error?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  fullWidth?: boolean;
  /** In a form: a name typed and left without Enter is taken, not thrown away. */
  keepTyped?: boolean;
}

const filter = createFilterOptions<Option>({ stringify: (o) => o.label });
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The option a typed text stands for: an existing domain, "Unassigned", a new name, or null when it is not a usable name. */
function fromText(text: string, domains: readonly string[]): Option | null {
  const name = text.trim();
  if (name === '') return null;
  if (same(name, UNASSIGNED_DOMAIN)) return { value: null, label: UNASSIGNED_DOMAIN };
  const existing = domains.find((d) => same(d, name));
  if (existing) return { value: existing, label: existing };
  return domainNameProblem(name) ? null : { value: name, label: name, create: true };
}

export function ConceptDomainPicker({ domains, value, onChange, label, fieldLabel, helperText, error, disabled, autoFocus, fullWidth, keepTyped }: ConceptDomainPickerProps) {
  const options: Option[] = [{ value: null, label: UNASSIGNED_DOMAIN }, ...domains.map((d) => ({ value: d, label: d }))];
  const current: Option | null = value === undefined ? null : (options.find((o) => o.value === value) ?? { value, label: value ?? UNASSIGNED_DOMAIN });

  return (
    <Autocomplete<Option, false, boolean, true>
      size="small"
      freeSolo
      selectOnFocus
      clearOnBlur
      handleHomeEndKeys
      autoHighlight
      disableClearable={value !== undefined}
      fullWidth={fullWidth}
      disabled={disabled}
      options={options}
      value={current as Option}
      getOptionLabel={(o) => (typeof o === 'string' ? o : o.create ? (o.value ?? '') : o.label)}
      isOptionEqualToValue={(a, b) => a.value === b.value}
      filterOptions={(all, state) => {
        const shown = filter(all, state);
        const typed = fromText(state.inputValue, domains);
        if (typed?.create) shown.push({ value: typed.value, label: `New domain "${typed.value}"`, create: true });
        return shown;
      }}
      onChange={(_e, next) => {
        const picked = typeof next === 'string' ? fromText(next, domains) : next;
        if (!picked) return;
        if (value !== undefined && picked.value === value) return;
        onChange(picked.value);
      }}
      onBlur={(e) => {
        if (!keepTyped || !(e.target instanceof HTMLInputElement)) return;
        const typed = fromText(e.target.value, domains);
        if (typed && typed.value !== value) onChange(typed.value);
      }}
      renderOption={(props, o) => (
        <li {...props} key={o.create ? '\u0000new' : (o.value ?? '\u0000unassigned')} style={{ minHeight: 44, overflowWrap: 'anywhere' }}>
          {o.label}
        </li>
      )}
      renderInput={(params) => (
        <TextField
          {...params}
          label={fieldLabel}
          helperText={helperText}
          error={error}
          autoFocus={autoFocus}
          placeholder={value === undefined ? 'Choose a domain or type a new name' : undefined}
          inputProps={{ ...params.inputProps, 'aria-label': fieldLabel ? undefined : label, maxLength: 80 }}
        />
      )}
      sx={{ minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 }, '& .MuiInputBase-input': { color: value === null ? 'text.secondary' : undefined } }}
    />
  );
}
