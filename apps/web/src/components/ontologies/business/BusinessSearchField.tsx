/**
 * The search field of the graph toolbar (BO.12): search by meaning. It keeps
 * what the user types and reports it after a pause (debounced), once it has
 * at least two characters, or empty when cleared. The caller puts the query in
 * the URL and opens Explore with the results.
 */
import { useEffect, useRef, useState } from 'react';
import { IconButton, InputAdornment, TextField } from '@mui/material';
import { Close as ClearIcon, Search as SearchIcon } from '@mui/icons-material';
import { BUSINESS_SEARCH_MAX_QUERY, BUSINESS_SEARCH_MIN_QUERY } from '../../../services/businessOntology';

/** Pause after the last key before searching. */
export const SEARCH_DEBOUNCE_MS = 300;

export interface BusinessSearchFieldProps {
  /** The query in the URL. */
  value: string;
  /** A query of at least two characters, or '' when cleared. */
  onSearch: (q: string) => void;
  placeholder?: string;
}

export function BusinessSearchField({
  value,
  onSearch,
  placeholder = 'Search by meaning, for example: who buys our products',
}: BusinessSearchFieldProps) {
  const [text, setText] = useState(value);
  const reported = useRef(value);
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;

  // The URL changed from outside (back button, a shared link): show it.
  useEffect(() => {
    if (value !== reported.current) {
      reported.current = value;
      setText(value);
    }
  }, [value]);

  useEffect(() => {
    const q = text.trim();
    const next = q.length >= BUSINESS_SEARCH_MIN_QUERY ? q : '';
    if (next === reported.current || (q.length > 0 && q.length < BUSINESS_SEARCH_MIN_QUERY)) return undefined;
    const timer = setTimeout(() => {
      reported.current = next;
      onSearchRef.current(next);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const clear = () => {
    setText('');
    reported.current = '';
    onSearchRef.current('');
  };

  return (
    <TextField
      size="small"
      type="search"
      value={text}
      onChange={(e) => setText(e.target.value.slice(0, BUSINESS_SEARCH_MAX_QUERY))}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && text) {
          e.preventDefault();
          clear();
        }
      }}
      placeholder={placeholder}
      inputProps={{ 'aria-label': 'Search the ontology by meaning', maxLength: BUSINESS_SEARCH_MAX_QUERY }}
      InputProps={{
        startAdornment: (
          <InputAdornment position="start">
            <SearchIcon fontSize="small" />
          </InputAdornment>
        ),
        endAdornment: text ? (
          <InputAdornment position="end">
            <IconButton size="small" aria-label="Clear the search" onClick={clear} edge="end">
              <ClearIcon fontSize="small" />
            </IconButton>
          </InputAdornment>
        ) : undefined,
      }}
      sx={{
        minWidth: { xs: 0, sm: 200 },
        flex: { xs: '1 1 auto', md: '1 1 280px' },
        maxWidth: { md: 440 },
        // The browser's own clear button would duplicate ours.
        '& input[type=search]::-webkit-search-cancel-button': { display: 'none' },
      }}
    />
  );
}
