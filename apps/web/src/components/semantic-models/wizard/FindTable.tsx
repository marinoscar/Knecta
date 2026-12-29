/**
 * Under the cards of the Sources screen (#895): finds a table by its name in
 * every source, for a person who does not know where it is. It asks for names
 * only: in every database where one search reaches them, else in the saved one.
 */
import { useEffect, useState } from 'react';
import { Alert, Box, Button, Checkbox, LinearProgress, Paper, TextField, Typography } from '@mui/material';
import { CATALOG_PAGE_SIZE, MAX_SEARCH_CONNECTIONS, catalogReasonText, schemaLabel, type CatalogConnection, type CatalogFilter } from '../../../services/catalog';
import { ErrorBanner, ListSkeleton } from '../../../ui';
import { TablePager, useDebounced } from '../tables';
import { CATALOG_SEARCH_DELAY_MS, referenceOf, type TablePicker } from './useTablePicker';
import { useTableSearch } from './useTableSearch';
import { tableKey } from './useTableSelection';

const MIN_CHARACTERS = 2;
const LABEL_ID = 'wizard-find-table';

const counted = (v: number, one: string) => `${v.toLocaleString('en-US')} ${one}${v === 1 ? '' : 's'}`;

export function FindTable({ picker }: { picker: TablePicker }) {
  const { tree, selection } = picker;
  const listable = tree.connections.filter((c) => c.capabilities.discovery);
  const searched = listable.slice(0, MAX_SEARCH_CONNECTIONS);
  const leftOut = listable.length - searched.length;
  const [typed, setTyped] = useState('');
  const word = typed.trim();
  const settled = useDebounced(word, CATALOG_SEARCH_DELAY_MS);
  // An emptied box counts at once
  const q = word.length >= MIN_CHARACTERS && settled.length >= MIN_CHARACTERS ? settled : '';
  const filter: CatalogFilter | null = q ? { connectionIds: searched.map((c) => c.id), q } : null;

  // A page belongs to one search: any other starts at its first page
  const key = JSON.stringify(filter);
  const [paged, setPaged] = useState({ key: '', page: 1 });
  const page = paged.key === key ? paged.page : 1;
  const search = useTableSearch(filter, 'name', page);
  const data = q ? search.data : null;
  const busy = search.loading || (word.length >= MIN_CHARACTERS && word !== q);

  /** A saved database is the only one read, and nothing says that it is the only one there is. */
  const mayHaveMore = (c: CatalogConnection) => {
    // A search reaches the whole Snowflake account, unless the answer says that this one did not
    if (c.dbType === 'snowflake' && data?.scope?.find((s) => s.connectionId === c.id)?.searched !== 'saved_database') return false;
    const level = tree.databases[c.id];
    return c.databaseName !== null && !(level?.status === 'ready' && level.listing.status === 'complete' && level.items.length === 1);
  };

  const { learn } = selection;
  useEffect(() => {
    if (data) learn(data.items.map((t) => ({ ...referenceOf(t), columnCount: t.columnCount })));
  }, [data, learn]);

  if (searched.length === 0) return null;
  const partial = data?.partial ?? [];

  return (
    <Box component="section" aria-labelledby={LABEL_ID} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0, borderTop: 1, borderColor: 'divider', pt: 2 }}>
      <Box>
        <Typography id={LABEL_ID} component="label" htmlFor={`${LABEL_ID}-box`} variant="body2" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
          Or find a table by name in every source
        </Typography>
        <TextField
          fullWidth
          id={`${LABEL_ID}-box`}
          type="search"
          placeholder="Table name, for example orders"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          inputProps={{ maxLength: 200, autoComplete: 'off', spellCheck: false }}
          helperText={
            [
              searched.some(mayHaveMore) && "Searches each source's default database.",
              leftOut > 0 && `Searches the first ${MAX_SEARCH_CONNECTIONS} sources; ${counted(leftOut, 'source')} ${leftOut === 1 ? 'is' : 'are'} left out.`,
            ]
              .filter(Boolean)
              .join(' ') || undefined
          }
          FormHelperTextProps={{ sx: { mx: 0 } }}
        />
      </Box>

      {partial.length > 0 && (
        <Alert
          severity="warning"
          role="status"
          action={
            <Button color="inherit" size="small" disabled={busy} onClick={search.refresh} sx={{ minHeight: 44, whiteSpace: 'nowrap' }}>
              Try again
            </Button>
          }
        >
          {partial.map((p) => (
            <div key={p.connectionId}>
              {picker.nameOf(p.connectionId)}: {catalogReasonText(p.reason)}.
            </div>
          ))}
        </Alert>
      )}
      {q && search.error && <ErrorBanner error={search.error} onRetry={search.refresh} retryLabel="Try again" />}
      {q && !data && !search.error && <ListSkeleton rows={3} />}

      {data && (
        <Box aria-busy={busy} sx={{ minWidth: 0 }}>
          <Typography variant="body2" color="text.secondary" role="status">
            {busy
              ? 'Searching...'
              : data.items.length > 0
                ? data.total === null
                  ? `More than ${counted((data.page - 1) * CATALOG_PAGE_SIZE + data.items.length, 'table')} found`
                  : `${counted(data.total, 'table')} found`
                : partial.length > 0
                  ? 'No table matches in the sources that could be read.'
                  : 'No table matches in any source.'}
          </Typography>
          <Box sx={{ height: 4, my: 0.5 }}>{search.loading && <LinearProgress aria-label="Searching" />}</Box>
          {data.items.length > 0 && (
            <Paper variant="outlined" component="ul" role="list" aria-label="Tables found" sx={{ m: 0, p: 0, listStyle: 'none', overflow: 'hidden', opacity: busy ? 0.6 : 1 }}>
              {data.items.map((t) => {
                const path = `${t.database} / ${schemaLabel(t.schema)}`;
                return (
                  <Box component="li" key={tableKey(referenceOf(t))} sx={{ '& + &': { borderTop: 1, borderColor: 'divider' } }}>
                    <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, py: 0.75, minHeight: 56, cursor: 'pointer', '&:hover': { bgcolor: 'action.hover' } }}>
                      <Checkbox
                        checked={selection.tables.has(tableKey(referenceOf(t)))}
                        onChange={() => picker.toggle(t)}
                        inputProps={{ 'aria-label': `Select ${t.name}, ${t.connectionName}, ${path}` }}
                        sx={{ width: 44, height: 44, flexShrink: 0 }}
                      />
                      <Box component="span" sx={{ minWidth: 0 }}>
                        <Typography component="span" variant="body2" sx={{ display: 'block', fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                          {t.name}
                        </Typography>
                        <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                          {t.connectionName} · {path}
                        </Typography>
                      </Box>
                    </Box>
                  </Box>
                );
              })}
            </Paper>
          )}
          {(data.total === null || data.total > CATALOG_PAGE_SIZE) && (
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 1 }}>
              <TablePager page={page} pageSize={CATALOG_PAGE_SIZE} total={data.total} hasMore={data.hasMore} shown={data.items.length} onPage={(p) => setPaged({ key, page: p })} />
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
