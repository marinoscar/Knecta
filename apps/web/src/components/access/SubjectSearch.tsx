import { Autocomplete, Box, TextField } from '@mui/material';
import { useEffect, useState, type HTMLAttributes, type ReactNode, type Ref } from 'react';

import { SUBJECT_MIN_CHARS, searchSubjects, type AccessSubject } from '../../services/access';
import { PrincipalOption } from './PrincipalParts';

/** Typing pauses this long before a search. */
const WAIT_MS = 250;

interface SubjectSearchProps {
  value: AccessSubject | null;
  onChange: (subject: AccessSubject | null) => void;
  /** Who is not offered (again): has access already, or is the owner. */
  isTaken?: (subject: AccessSubject) => boolean;
  /** What is said when the search found only such ones. */
  takenText?: string;
  noneText?: string;
  inputRef?: Ref<HTMLInputElement>;
  label?: string;
  placeholder?: string;
  helperText?: ReactNode;
  /** Where to search; people and groups to share with by default. */
  search?: SubjectSource;
  /** Choices offered before anything is typed. */
  first?: AccessSubject[];
}

export type SubjectSource = (q: string, signal?: AbortSignal) => Promise<AccessSubject[]>;

type Search = { state: 'idle' | 'searching' } | { state: 'done'; found: AccessSubject[] } | { state: 'failed'; message: string };

/** What the server finds for a text that is typed, and what the list says while it has no choices. */
export function useSubjectSearch(text: string, source: SubjectSource, on = true) {
  const [search, setSearch] = useState<Search>({ state: 'idle' });
  const q = text.trim();
  const wanted = on && q.length >= SUBJECT_MIN_CHARS;

  useEffect(() => {
    if (!wanted) {
      setSearch({ state: 'idle' });
      return undefined;
    }
    setSearch({ state: 'searching' });
    const stop = new AbortController();
    const timer = setTimeout(() => {
      source(q, stop.signal).then(
        (found) => !stop.signal.aborted && setSearch({ state: 'done', found }),
        (err: unknown) => !stop.signal.aborted && setSearch({ state: 'failed', message: err instanceof Error ? err.message : 'The search failed. Try again.' }),
      );
    }, WAIT_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [q, wanted, source]);

  return { search, found: search.state === 'done' ? search.found : [] };
}

const same = (a: AccessSubject, b: AccessSubject) => a.kind === b.kind && a.id === b.id;

/** What two searches have in common: the server searched, also in emails, which are not in the label. */
export const SEARCH_PROPS = {
  filterOptions: (options: AccessSubject[]) => options,
  autoHighlight: true,
  loadingText: 'Searching…',
  getOptionLabel: (s: AccessSubject) => s.name,
  isOptionEqualToValue: same,
  renderOption: ({ key: _key, ...props }: HTMLAttributes<HTMLLIElement> & { key?: unknown }, s: AccessSubject) => (
    <Box component="li" {...props} key={`${s.kind}:${s.id}`}>
      <PrincipalOption subject={s} />
    </Box>
  ),
};

const TYPE_MORE = `Type at least ${SUBJECT_MIN_CHARS} characters of a name or email.`;
export const noOptionsText = (search: Search, taken: boolean, takenText: string, none: string): string =>
  search.state === 'failed' ? search.message : search.state !== 'done' ? TYPE_MORE : taken ? takenText : none;

const NOBODY: AccessSubject[] = [];
const nobodyTaken = () => false;

/** Finds one person or group by name or email. */
export function SubjectSearch({
  value,
  onChange,
  isTaken = nobodyTaken,
  takenText = 'Already has access.',
  noneText = 'No person or group found.',
  inputRef,
  label = 'Person or group',
  placeholder = 'Name or email',
  helperText,
  search: source = searchSubjects,
  first = NOBODY,
}: SubjectSearchProps) {
  const [text, setText] = useState('');
  // The text of a chosen one is its name: nothing to search until another text is typed over it
  const untouched = value !== null && text.trim() === value.name.trim();
  const { search, found } = useSubjectSearch(text, source, !untouched);
  const offered = text.trim() === '' || untouched ? first : found.filter((s) => !isTaken(s));

  return (
    <Autocomplete
      options={offered}
      value={value}
      onChange={(_, subject) => onChange(subject)}
      inputValue={text}
      onInputChange={(_, next) => setText(next)}
      // Leaving the field brings the name of the chosen one back; Escape does so too
      onClose={(_, reason) => reason === 'escape' && value && setText(value.name)}
      {...SEARCH_PROPS}
      loading={search.state === 'searching'}
      noOptionsText={noOptionsText(search, found.length > 0, takenText, noneText)}
      renderInput={(params) => (
        <TextField
          {...params}
          inputRef={inputRef}
          label={label}
          size="small"
          placeholder={placeholder}
          helperText={helperText}
          // A field with choices of its own says what an empty one means: always in sight
          InputLabelProps={{ ...params.InputLabelProps, ...(first.length > 0 && { shrink: true }) }}
        />
      )}
      sx={{ flexGrow: 1, minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } }}
    />
  );
}
