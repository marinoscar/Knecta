/**
 * The concept at the other end of a relationship (BF.4): search over the
 * concepts of the ontology, on the server, and `Create "X"` when none has the
 * name typed. A text that was typed and not chosen stays in the field.
 */
import { Autocomplete, TextField } from '@mui/material';
import { useEffect, useState } from 'react';
import { listConcepts } from '../../../../services/businessOntology';
import type { ConceptTarget } from './conceptFormModel';

const SEARCH_DELAY_MS = 250;
const RESULTS = 20;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export interface ConceptTargetPickerProps {
  ontologyId: string;
  value: ConceptTarget | null;
  typed: string;
  onChange: (target: ConceptTarget | null, typed: string) => void;
  /** The accessible name. */
  label: string;
  /** The name of the concept being created: it cannot be created a second time from here. */
  ownName?: string;
  problem?: string;
}

export function ConceptTargetPicker({ ontologyId, value, typed, onChange, label, ownName, problem }: ConceptTargetPickerProps) {
  const [open, setOpen] = useState(false);
  const query = value ? '' : typed.trim();
  /** The answer and the text it is for; `items` null when the search failed. */
  const [found, setFound] = useState<{ query: string; items: ConceptTarget[] | null } | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const timer = setTimeout(
      () => {
        listConcepts(ontologyId, { type: 'entity', sort: 'name', pageSize: RESULTS, ...(query ? { q: query } : {}) })
          .then((page) => !cancelled && setFound({ query, items: page.items.map((c) => ({ name: c.name, label: c.displayName ?? c.name })) }))
          .catch(() => !cancelled && setFound({ query, items: null }));
      },
      query ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, ontologyId, query]);

  const current = found?.query === query ? found : null;
  const items = current?.items ?? [];
  const own = !!ownName && same(query, ownName);
  const taken = items.some((c) => same(c.label, query) || same(c.name ?? '', query));
  const options: ConceptTarget[] = current?.items && query && !taken && !own ? [...items, { name: null, label: query }] : items;

  return (
    <Autocomplete<ConceptTarget>
      size="small"
      fullWidth
      open={open}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      options={options}
      filterOptions={(all) => all}
      autoHighlight
      handleHomeEndKeys
      loading={!current}
      loadingText="Searching..."
      noOptionsText={
        current?.items === null
          ? 'The concepts could not be loaded. Check your connection, then type again.'
          : own
            ? 'Save this concept first. Then you can connect it to itself.'
            : 'No concepts yet. Type a name to create one.'
      }
      value={value}
      inputValue={typed}
      getOptionLabel={(o) => o.label}
      isOptionEqualToValue={(a, b) => a.name === b.name && a.label === b.label}
      onChange={(_e, next) => onChange(next, next?.label ?? '')}
      onInputChange={(_e, text, reason) => {
        // "reset" is the field putting back the chosen name; what was typed is kept instead.
        if (reason !== 'reset') onChange(value && text === value.label ? value : null, text);
      }}
      renderOption={(props, o) => (
        <li {...props} key={o.name ?? '\u0000new'} style={{ minHeight: 44, overflowWrap: 'anywhere' }}>
          {o.name === null ? `Create "${o.label}"` : o.label}
        </li>
      )}
      renderInput={(params) => (
        <TextField
          {...params}
          placeholder="Search or create a concept"
          error={!!problem}
          helperText={problem ?? (value?.name === null ? 'New concept, created with only its name' : undefined)}
          inputProps={{ ...params.inputProps, 'aria-label': label, maxLength: 200 }}
        />
      )}
      sx={{ minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } }}
    />
  );
}
