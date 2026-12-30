import { Autocomplete, Box, TextField } from '@mui/material';
import { useEffect, useState, type Ref } from 'react';

import { SUBJECT_MIN_CHARS, searchSubjects, type AccessSubject } from '../../services/access';
import { PrincipalOption } from './PrincipalParts';

/** Typing pauses this long before a search. */
const WAIT_MS = 250;

interface SubjectSearchProps {
  value: AccessSubject | null;
  onChange: (subject: AccessSubject | null) => void;
  /** Who has access already: not offered again. */
  isTaken: (subject: AccessSubject) => boolean;
  inputRef?: Ref<HTMLInputElement>;
}

type Search = { state: 'idle' | 'searching' } | { state: 'done'; found: AccessSubject[] } | { state: 'failed'; message: string };

/** Finds one person or group to share with, by name or email. */
export function SubjectSearch({ value, onChange, isTaken, inputRef }: SubjectSearchProps) {
  const [text, setText] = useState('');
  const [search, setSearch] = useState<Search>({ state: 'idle' });
  const q = text.trim();
  // The text of a chosen one is its name: nothing to search
  const wanted = value === null && q.length >= SUBJECT_MIN_CHARS;

  useEffect(() => {
    if (!wanted) {
      setSearch({ state: 'idle' });
      return undefined;
    }
    setSearch({ state: 'searching' });
    const stop = new AbortController();
    const timer = setTimeout(() => {
      searchSubjects(q, stop.signal).then(
        (found) => !stop.signal.aborted && setSearch({ state: 'done', found }),
        (err: unknown) => !stop.signal.aborted && setSearch({ state: 'failed', message: err instanceof Error ? err.message : 'The search failed. Try again.' }),
      );
    }, WAIT_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [q, wanted]);

  const found = search.state === 'done' ? search.found : [];
  const offered = found.filter((s) => !isTaken(s));
  const noOptions =
    search.state === 'failed'
      ? search.message
      : search.state === 'done'
        ? found.length > 0
          ? 'Already has access.'
          : 'No person or group found.'
        : 'Type at least 2 characters of a name or email.';

  return (
    <Autocomplete
      options={offered}
      value={value}
      onChange={(_, subject) => onChange(subject)}
      inputValue={text}
      onInputChange={(_, next) => setText(next)}
      // The server searched: also emails, which are not in the label
      filterOptions={(options) => options}
      autoHighlight
      loading={search.state === 'searching'}
      loadingText="Searching…"
      noOptionsText={noOptions}
      getOptionLabel={(s) => s.name}
      isOptionEqualToValue={(a, b) => a.kind === b.kind && a.id === b.id}
      renderOption={({ key: _key, ...props }, s) => (
        <Box component="li" {...props} key={`${s.kind}:${s.id}`}>
          <PrincipalOption subject={s} />
        </Box>
      )}
      renderInput={(params) => <TextField {...params} inputRef={inputRef} label="Person or group" size="small" placeholder="Name or email" />}
      sx={{ flexGrow: 1, minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } }}
    />
  );
}
