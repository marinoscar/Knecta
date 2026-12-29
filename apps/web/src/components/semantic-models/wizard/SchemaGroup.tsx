/** One schema of the Tables screen (#894): it opens and closes, and lists one page of its tables, read when it first opens. */
import { useEffect, useId, useRef, useState } from 'react';
import { Box, Button, ButtonBase, Paper, Typography } from '@mui/material';
import { ChevronRight as ClosedIcon, ExpandMore as OpenIcon } from '@mui/icons-material';
import { CATALOG_PAGE_SIZE, catalogReasonText, schemaLabel, type CatalogSchema, type CatalogTable } from '../../../services/catalog';
import { APP_BAR_HEIGHT, ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { TableList, TablePager } from '../tables';
import { referenceOf, type TablePicker } from './useTablePicker';
import { useTableSearch } from './useTableSearch';
import { schemaKey, tableKey } from './useTableSelection';

const n = (v: number) => v.toLocaleString('en-US');
const keyOf = (t: CatalogTable) => tableKey(referenceOf(t));

export interface SchemaGroupProps {
  picker: TablePicker;
  connectionId: string;
  database: string;
  schema: CatalogSchema;
  initiallyOpen: boolean;
  /** The search, and what it found here on its page. Null when nothing is searched. */
  search: { q: string; matches: CatalogTable[] } | null;
  /** What is shown is not yet what was typed. */
  busy: boolean;
  onPreview: (table: CatalogTable) => void;
}

export function SchemaGroup({ picker, connectionId, database, schema, initiallyOpen, search, busy, onPreview }: SchemaGroupProps) {
  const { isPhone } = useBreakpoint();
  const { selection, schemas } = picker;
  const label = schemaLabel(schema.name);
  const bodyId = useId();
  const root = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(initiallyOpen);
  /** The search this group was closed in: the next one opens it again. */
  const [closedIn, setClosedIn] = useState<string | null>(null);
  const isOpen = search ? closedIn !== search.q : open;

  // Read on the first opening and kept; one that could not be read is asked for when the person tries again
  const [opened, setOpened] = useState(initiallyOpen);
  const [retried, setRetried] = useState(false);
  const [page, setPage] = useState(1);
  // Tables that cannot be counted without a warehouse can still be listed
  const unread = schema.reason === 'no_warehouse' ? undefined : schema.reason;
  const asks = opened && (schema.tableCount === null ? retried || !unread : schema.tableCount > 0);
  const listing = useTableSearch(asks ? { connectionIds: [connectionId], database, schema: schema.name } : null, 'name', page);
  const { data, filter } = listing;
  const { listed } = schemas;
  useEffect(() => {
    if (data && filter) listed(filter, data);
  }, [data, filter, listed]);

  // The hooks above stay, so an ended search brings the group back as it was
  if (search && search.matches.length === 0) return null;

  const toggleOpen = () => {
    if (search) setClosedIn(isOpen ? search.q : null);
    else {
      setOpen(!open);
      setOpened(true);
    }
  };
  const tryAgain = () => {
    setOpen(true);
    setOpened(true);
    setRetried(true);
    if (asks) listing.refresh();
  };
  const turnTo = (next: number) => {
    setPage(next);
    root.current?.scrollIntoView?.({ block: 'start' });
  };

  const partial = data?.partial[0];
  const total = data && !partial ? (data.total ?? schema.tableCount) : schema.tableCount;
  const chosen = selection.counts.get(schemaKey(connectionId, database, schema.name)) ?? 0;
  const count = total === null || chosen > total ? `${n(chosen)} selected` : `${n(chosen)} of ${n(total)}`;
  // Why some or all of it is missing; the search says its own above the groups
  const reason = search || listing.loading ? undefined : (partial?.reason ?? (data || listing.error ? undefined : unread));

  // A search that finds the schema by its name finds every table in it
  const word = search && !schema.name.toLowerCase().includes(search.q.toLowerCase()) ? search.q : '';
  const scope = { connectionId, database, schema: schema.name, q: word };
  const all = schemas.allChosen(scope);
  const resolving = schemas.isResolving(scope);
  const action = resolving ? 'Selecting...' : all ? 'Clear' : search ? 'Select matches' : 'Select all';
  const rows = search ? search.matches : (data?.items ?? []);
  const selectable = search !== null || (total === null ? !unread || rows.length > 0 : total > 0);

  return (
    <Paper ref={root} variant="outlined" role="group" aria-label={label} sx={{ overflow: 'hidden', scrollMarginTop: APP_BAR_HEIGHT + 16 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', pr: 1 }}>
        <Typography component="h3" variant="body1" sx={{ flex: '1 1 0', minWidth: 0 }}>
          <ButtonBase
            aria-expanded={isOpen}
            aria-controls={isOpen ? bodyId : undefined}
            onClick={toggleOpen}
            sx={{
              width: '100%', minHeight: 56, px: { xs: 1, sm: 1.5 }, py: 1, gap: 1, justifyContent: 'flex-start', textAlign: 'left', font: 'inherit',
              '&.Mui-focusVisible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 },
            }}
          >
            {isOpen ? <OpenIcon aria-hidden fontSize="small" sx={{ color: 'text.secondary' }} /> : <ClosedIcon aria-hidden fontSize="small" sx={{ color: 'text.secondary' }} />}
            <Box component="span" sx={{ minWidth: 0, fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'anywhere' }}>
              {label}
            </Box>{' '}
            <Typography component="span" variant="body2" sx={{ flexShrink: 0, color: (t) => (chosen === 0 ? t.palette.text.secondary : t.palette.mode === 'light' ? t.palette.secondary.dark : t.palette.secondary.main) }}>
              {count}
            </Typography>
          </ButtonBase>
        </Typography>
        {selectable && (
          <Button aria-label={`${action}, ${label}`} disabled={busy || resolving} onClick={() => (all ? schemas.clear(scope) : void schemas.selectAll(scope))} sx={{ minHeight: 44, flexShrink: 0 }}>
            {action}
          </Button>
        )}
      </Box>

      {reason && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, px: 2, pb: 0.5 }}>
          <Typography role="status" variant="body2" color="error" sx={{ flex: '1 1 200px' }}>
            {partial ? 'Not all of this schema is shown' : 'Its tables cannot be shown'}: {catalogReasonText(reason)}.
          </Typography>
          <Button size="small" aria-label={`Try again: ${label}`} onClick={tryAgain} sx={{ minHeight: 44 }}>
            Try again
          </Button>
        </Box>
      )}

      {isOpen && (
        <Box id={bodyId} aria-busy={busy || listing.loading}>
          {!search && listing.error && (
            <Box sx={{ px: 2, pb: 2 }}>
              <ErrorBanner error={listing.error} onRetry={tryAgain} retryLabel="Try again" />
            </Box>
          )}
          {!search && asks && !data && !listing.error && (
            <Box sx={{ px: 2, pb: 2 }}>
              <ListSkeleton rows={4} />
            </Box>
          )}
          {!search && total === 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ px: 2, pb: 2 }}>
              This schema has no table the connection can read.
            </Typography>
          )}
          {rows.length > 0 && (
            <Box sx={{ opacity: !search && listing.loading ? 0.6 : 1 }}>
              <TableList
                lines
                mode="multiple"
                label={`Tables of ${label}`}
                showColumns={!isPhone}
                compactNumbers
                unknown={isPhone ? '' : 'rows not reported'}
                items={rows.map((t) => ({
                  key: keyOf(t),
                  name: t.name,
                  type: t.type === 'view' ? 'view' : '',
                  source: { connection: t.connectionName, path: `${t.database} / ${label}` },
                  rows: t.rowCountEstimate,
                  columns: t.columnCount,
                }))}
                isSelected={(key) => selection.tables.has(key)}
                onToggle={(key) => {
                  const t = rows.find((item) => keyOf(item) === key);
                  if (t) picker.toggle(t);
                }}
                onPreview={(key) => {
                  const t = rows.find((item) => keyOf(item) === key);
                  if (t) onPreview(t);
                }}
              />
            </Box>
          )}
          {!search && data && (data.total === null || data.total > CATALOG_PAGE_SIZE) && (
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', borderTop: 1, borderColor: 'divider', pl: 2, pr: 1, py: 0.5 }}>
              <TablePager page={page} pageSize={CATALOG_PAGE_SIZE} total={data.total} hasMore={data.hasMore} shown={data.items.length} onPage={turnTo} />
            </Box>
          )}
        </Box>
      )}
    </Paper>
  );
}
