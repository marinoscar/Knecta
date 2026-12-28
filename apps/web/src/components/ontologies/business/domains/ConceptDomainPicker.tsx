/**
 * The domain of a concept (SMQ.21): the domains of the ontology,
 * "Unassigned", or a new name typed in. The list ends with "New domain…", which
 * empties the field for the name; a name that no domain has offers
 * `Add “<name>” as a new domain` in its place, and Enter takes it.
 */
import { useMemo, useRef, useState } from 'react';
import { Autocomplete, Box, TextField, Typography, createFilterOptions } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { UNASSIGNED_DOMAIN, domainNameProblem } from '../../../../services/businessOntology';

interface Option {
  value: string | null;
  label: string;
  description?: string | null;
  /** Entity concepts in a domain of the ontology. */
  concepts?: number;
  /** A name no domain has yet. */
  create?: boolean;
  /** "New domain…": asks for a name, and is never a value. */
  ask?: boolean;
}

export interface ConceptDomainPickerProps {
  /** The domains to offer; "Unassigned" is always offered first. A search matches the name only. */
  domains: ReadonlyArray<{ name: string; description: string | null; concepts: number }>;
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
const NEW_DOMAIN: Option = { value: '', label: 'New domain…', ask: true };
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
  const names = domains.map((d) => d.name);
  const options: Option[] = [
    { value: null, label: UNASSIGNED_DOMAIN },
    ...domains.map((d) => ({ value: d.name, label: d.name, description: d.description, concepts: d.concepts })),
  ];
  // The same object until the value changes: MUI rewrites the input text when it gets a new one.
  const current = useMemo<Option | null>(() => (value === undefined ? null : { value, label: value ?? UNASSIGNED_DOMAIN }), [value]);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  /** "New domain…" was chosen and the name is being typed. */
  const [naming, setNaming] = useState(false);
  const keepOpen = useRef(false);
  /** An option was moved to with the keyboard since "New domain…" was chosen. */
  const moved = useRef(false);

  return (
    <Autocomplete<Option, false, boolean, true>
      size="small"
      freeSolo
      // freeSolo hides the arrow; the field reads as a list to choose from (#1296, mocks 09 and 14).
      forcePopupIcon
      selectOnFocus
      clearOnBlur
      handleHomeEndKeys
      // While the name is awaited, Enter must not take an option nobody moved to.
      autoHighlight={!(naming && text === '')}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={(_e, reason) => {
        if (keepOpen.current) {
          keepOpen.current = false;
          return;
        }
        setOpen(false);
        if (reason === 'escape' && naming) {
          setNaming(false);
          setText(current?.label ?? '');
        }
      }}
      onHighlightChange={(_e, _o, reason) => {
        if (reason === 'keyboard') moved.current = true;
      }}
      onKeyDown={(e) => {
        // Nothing typed and nothing moved to: Enter must not take the current value and end the naming.
        if (e.key !== 'Enter' || !naming || text.trim() !== '' || moved.current) return;
        e.preventDefault();
        (e as typeof e & { defaultMuiPrevented?: boolean }).defaultMuiPrevented = true;
      }}
      inputValue={text}
      onInputChange={(_e, next) => setText(next)}
      disableClearable={value !== undefined}
      fullWidth={fullWidth}
      disabled={disabled}
      options={options}
      value={current as Option}
      getOptionLabel={(o) => (typeof o === 'string' ? o : o.create ? (o.value ?? '') : o.label)}
      isOptionEqualToValue={(a, b) => !a.ask && a.value === b.value}
      filterOptions={(all, state) => {
        // The text of the current value, selected on focus, is not a search.
        const search = current && same(state.inputValue, current.label) ? '' : state.inputValue;
        const shown = filter(all, { ...state, inputValue: search });
        const typed = fromText(search, names);
        if (search.trim() === '') shown.push(NEW_DOMAIN);
        else if (typed?.create) shown.push({ value: typed.value, label: `Add “${typed.value}” as a new domain`, create: true });
        return shown;
      }}
      onChange={(_e, next) => {
        if (next !== null && typeof next !== 'string' && next.ask) {
          keepOpen.current = true;
          moved.current = false;
          setNaming(true);
          setText('');
          return;
        }
        setNaming(false);
        const picked = typeof next === 'string' ? fromText(next, names) : next;
        if (!picked) return;
        if (value !== undefined && picked.value === value) return;
        onChange(picked.value);
      }}
      onBlur={(e) => {
        setNaming(false);
        if (!keepTyped || !(e.target instanceof HTMLInputElement)) return;
        const typed = fromText(e.target.value, names);
        if (typed && typed.value !== value) onChange(typed.value);
      }}
      renderOption={(props, o, { index }) => {
        const adds = o.ask || o.create;
        return (
          <Box
            component="li"
            {...props}
            key={o.ask ? '\u0000ask' : o.create ? '\u0000new' : (o.value ?? '\u0000unassigned')}
            style={{ minHeight: 44, overflowWrap: 'anywhere' }}
            sx={adds ? { gap: 1.5, color: 'primary.main', borderTop: index > 0 ? 1 : 0, borderColor: 'divider' } : undefined}
          >
            {adds && <AddIcon fontSize="small" />}
            {adds ? (
              o.label
            ) : (
              <>
                <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
                  <Box sx={{ overflowWrap: 'anywhere' }}>{o.label}</Box>
                  {o.description && (
                    <Typography variant="body2" color="text.secondary" noWrap>
                      {o.description}
                    </Typography>
                  )}
                </Box>
                {o.concepts !== undefined && (
                  <Typography variant="body2" color="text.secondary" aria-label={`${o.concepts} ${o.concepts === 1 ? 'concept' : 'concepts'}`} sx={{ pl: 2, flex: 'none' }}>
                    {o.concepts.toLocaleString('en-US')}
                  </Typography>
                )}
              </>
            )}
          </Box>
        );
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          label={fieldLabel}
          helperText={helperText}
          error={error}
          autoFocus={autoFocus}
          placeholder={naming ? 'Type the new name' : value === undefined ? 'Choose a domain or type a new name' : undefined}
          inputProps={{ ...params.inputProps, 'aria-label': fieldLabel ? undefined : label, maxLength: 80 }}
        />
      )}
      sx={{ minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 }, '& .MuiInputBase-input': { color: value === null ? 'text.secondary' : undefined } }}
    />
  );
}
