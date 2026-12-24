/**
 * The search of the Physical view on a large ontology (#698): datasets,
 * fields and metrics by name or label, answered by the API because only a
 * part of the graph is on the page. Asked after a pause in typing.
 */
import { useEffect, useState } from 'react';
import { Autocomplete, Box, ListSubheader, TextField, Typography } from '@mui/material';
import { searchOntologyGraph } from '../../services/api';
import type { OntologyGraphSearchItem } from '../../types';

export const GRAPH_SEARCH_DEBOUNCE_MS = 300;
export const GRAPH_SEARCH_MIN_QUERY = 2;
export const GRAPH_SEARCH_LIMIT = 30;

const GROUPS: Record<OntologyGraphSearchItem['type'], string> = { dataset: 'Datasets', field: 'Fields', metric: 'Metrics' };
const TYPES = Object.keys(GROUPS) as Array<OntologyGraphSearchItem['type']>;
const LABEL = 'Find a dataset, field or metric';

const titleOf = (item: OntologyGraphSearchItem) => item.label || item.name;
/** Under the label: the technical name, with the dataset of a field. */
const nameOf = (item: OntologyGraphSearchItem) => (item.type === 'field' && item.dataset ? `${item.dataset}.${item.name}` : item.name);
const keyOf = (item: OntologyGraphSearchItem) => `${item.type}:${nameOf(item)}`;

export interface GraphSearchFieldProps {
  ontologyId: string;
  onPick: (item: OntologyGraphSearchItem) => void;
}

interface Answer {
  q: string;
  items: OntologyGraphSearchItem[];
  truncated: boolean;
  failed: boolean;
}

export function GraphSearchField({ ontologyId, onPick }: GraphSearchFieldProps) {
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const q = text.trim();
  const asks = q.length >= GRAPH_SEARCH_MIN_QUERY;

  useEffect(() => {
    if (!asks) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      searchOntologyGraph(ontologyId, q, GRAPH_SEARCH_LIMIT)
        .then((res) => {
          if (!live) return;
          // The list is grouped by kind: keep the order of the answer within a kind.
          const items = TYPES.flatMap((type) => res.items.filter((item) => item.type === type));
          setAnswer({ q, items, truncated: res.truncated, failed: false });
        })
        .catch(() => live && setAnswer({ q, items: [], truncated: false, failed: true }));
    }, GRAPH_SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ontologyId, q, asks]);

  const current = asks && answer?.q === q ? answer : null;
  // Said at the end of the list: under the field it would push the toolbar and the canvas down.
  const lastGroup = current?.truncated && current.items.length > 0 ? GROUPS[current.items[current.items.length - 1].type] : null;

  return (
    <Autocomplete<OntologyGraphSearchItem, false, false, false>
      size="small"
      // A result is an action, not a value: the field is ready for the next search.
      value={null}
      blurOnSelect
      inputValue={text}
      onInputChange={(_e, value, reason) => {
        if (reason !== 'reset') setText(value.slice(0, 200));
      }}
      options={current?.items ?? []}
      filterOptions={(options) => options}
      getOptionLabel={titleOf}
      getOptionKey={keyOf}
      isOptionEqualToValue={(a, b) => keyOf(a) === keyOf(b)}
      groupBy={(item) => GROUPS[item.type]}
      loading={asks && !current}
      loadingText="Searching"
      noOptionsText={!asks ? `Type at least ${GRAPH_SEARCH_MIN_QUERY} characters` : current?.failed ? 'The search failed. Try again.' : 'Nothing found'}
      onChange={(_e, item) => {
        if (!item) return;
        setText('');
        onPick(item);
      }}
      renderGroup={({ key, group, children }) => (
        <li key={key}>
          <ListSubheader component="div" sx={{ top: -8 }}>
            {group}
          </ListSubheader>
          <Box component="ul" sx={{ p: 0, '& .MuiAutocomplete-option': { pl: 3 } }}>
            {children}
          </Box>
          {group === lastGroup && (
            <Typography variant="caption" component="p" color="text.secondary" sx={{ px: 2, py: 1 }}>
              Only the first matches are listed. Type more to narrow them.
            </Typography>
          )}
        </li>
      )}
      renderOption={(props, item) => (
        <li {...props} key={keyOf(item)}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {titleOf(item)}
            </Typography>
            {nameOf(item) !== titleOf(item) && (
              <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {nameOf(item)}
              </Typography>
            )}
          </Box>
        </li>
      )}
      renderInput={(params) => (
        <TextField
          {...params}
          placeholder={LABEL}
          inputProps={{ ...params.inputProps, 'aria-label': LABEL }}
        />
      )}
      sx={{ minWidth: { xs: 0, sm: 220 }, flex: { xs: '1 1 auto', md: '0 1 280px' }, '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 'auto' } } }}
    />
  );
}
