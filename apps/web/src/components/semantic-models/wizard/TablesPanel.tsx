import { useState } from 'react';
import { Alert, Box, Button, Chip, FormControlLabel, LinearProgress, MenuItem, Switch, TextField, Typography } from '@mui/material';
import { CATALOG_PAGE_SIZE, MAX_RUN_TABLES, TABLE_TYPE_LABELS, schemaLabel, type CatalogSort, type CatalogTable } from '../../../services/catalog';
import { EmptyState, ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { ColumnPreviewDrawer, TableList, TablePager, TableSearchField, TableTypeFilter, rangeOf } from '../tables';
import { referenceOf, type TablePicker } from './useTablePicker';
import { tableKey } from './useTableSelection';

const n = (v: number) => v.toLocaleString('en-US');
const connections = (v: number) => `${n(v)} ${v === 1 ? 'connection' : 'connections'}`;
const keyOf = (t: CatalogTable) => tableKey(referenceOf(t));

/** Middle panel: one search over the connections in scope, and one page of what it finds. */
export function TablesPanel({ picker }: { picker: TablePicker }) {
  const { isDesktop } = useBreakpoint();
  const { search, scope, setScope, searched, omitted, prompt, selection, notice } = picker;
  const [previewed, setPreviewed] = useState<CatalogTable | null>(null);

  const data = prompt ? null : search.data;
  const busy = search.loading || picker.settling;
  const total = data?.total ?? 0;

  const place =
    scope.kind === 'node' ? [picker.nameOf(scope.connectionId), scope.database, scope.schema && schemaLabel(scope.schema)].filter(Boolean).join(' / ') : null;

  const partial = data?.partial ?? [];
  const denied = partial.filter((p) => p.reason === 'permission_denied').map((p) => picker.nameOf(p.connectionId));
  const unread = partial.filter((p) => p.reason !== 'permission_denied').map((p) => picker.nameOf(p.connectionId));

  let list;
  if (prompt === 'open_or_search_all')
    list = (
      <EmptyState
        title={scope.kind === 'all' ? 'No connection to search' : 'Open a connection to see its tables'}
        body={scope.kind === 'all' ? 'No connection that can list tables passes the filter.' : 'Or search the tables of every connection at once.'}
        action={{ key: 'all', label: 'Search all connections', hidden: scope.kind === 'all' || picker.visible.every((c) => !c.capabilities.discovery), onClick: () => setScope({ kind: 'all' }) }}
      />
    );
  else if (prompt === 'narrow') list = <EmptyState title="Search, or choose a database or schema" body={`Type part of a table name to search ${scope.kind === 'node' ? place : connections(searched.length)}, or pick a database or schema.`} />;
  else if (search.error) list = <ErrorBanner error={search.error} onRetry={search.refresh} retryLabel="Try again" />;
  else if (!data) list = <ListSkeleton rows={7} />;
  else if (data.items.length === 0)
    list = (
      <EmptyState
        title={
          partial.length > 0
            ? picker.q
              ? `No table matching “${picker.q}” found so far`
              : 'No tables found so far'
            : picker.q
              ? `No table matches “${picker.q}”`
              : 'No tables here'
        }
        body={
          partial.length > 0
            ? 'Not every connection could be read, so there may be more.'
            : picker.q || picker.type
              ? 'Try another word, type or place.'
              : "The connection's role can read no table here. Grant it SELECT on the tables and views, then try again."
        }
        action={{ key: 'again', label: 'Try again', hidden: partial.length === 0 && Boolean(picker.q || picker.type), onClick: search.refresh }}
      />
    );
  else
    list = (
      <TableList
        mode="multiple"
        label="Tables"
        cards={!isDesktop}
        showSource
        showColumns
        compactNumbers
        unknown="—"
        items={data.items.map((t) => ({
          key: keyOf(t),
          name: t.name,
          type: TABLE_TYPE_LABELS[t.type],
          description: t.comment || 'No description in the source',
          source: { connection: t.connectionName, path: `${t.database} / ${schemaLabel(t.schema)}` },
          rows: t.rowCountEstimate,
          columns: t.columnCount,
        }))}
        isSelected={(key) => selection.tables.has(key)}
        onToggle={(key) => {
          const t = data.items.find((item) => keyOf(item) === key);
          if (t) picker.toggle(t);
        }}
        onPreview={(key) => setPreviewed(data.items.find((t) => keyOf(t) === key) ?? null)}
      />
    );

  const summary = data
    ? `${n(total)} ${total === 1 ? 'match' : 'matches'} in ${connections(searched.length)}${data.items.length > 0 ? ` · showing ${rangeOf(data.page, data.pageSize, data.items.length)}` : ''}`
    : '';

  return (
    <Box component="section" aria-label="Tables" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
        <Box sx={{ flex: { xs: '1 1 100%', md: '1 1 220px' }, minWidth: 0 }}>
          <TableSearchField value={picker.typed} onChange={picker.setTyped} />
        </Box>
        <Box sx={{ display: 'flex', gap: 1.5, flex: { xs: '1 1 100%', md: '0 0 auto' }, '& > *': { flex: { xs: '1 1 0', md: '0 0 auto' } } }}>
          <TableTypeFilter value={picker.type} onChange={picker.setType} />
          <TextField select label="Sort" value={picker.sort} onChange={(e) => picker.setSort(e.target.value as CatalogSort)} sx={{ minWidth: 120 }}>
            <MenuItem value="name" sx={{ minHeight: 44 }}>
              Name
            </MenuItem>
            <MenuItem value="rows" sx={{ minHeight: 44 }}>
              Most rows
            </MenuItem>
          </TextField>
        </Box>
      </Box>

      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 2 }}>
        {place ? (
          <Chip
            label={`In ${place}`}
            onDelete={() => setScope({ kind: 'opened' })}
            aria-label={`Searching in ${place}. Press Delete to search the opened connections.`}
            sx={{ maxWidth: '100%', height: { xs: 44, md: 32 }, borderRadius: 22 }}
          />
        ) : (
          <Typography variant="body2" color="text.secondary">
            {scope.kind === 'all' ? 'Searching every connection the filter shows' : 'Searching the opened connections'}
          </Typography>
        )}
        <FormControlLabel
          control={<Switch checked={scope.kind === 'all'} onChange={(e) => setScope({ kind: e.target.checked ? 'all' : 'opened' })} />}
          label="Search all connections"
          slotProps={{ typography: { variant: 'body2' } }}
          sx={{ minHeight: 44, mr: 0 }}
        />
      </Box>

      {omitted > 0 && (
        <Alert severity="info">
          One search covers {searched.length} connections, so {connections(omitted)} {omitted === 1 ? 'is' : 'are'} left out. Filter the connections to reach {omitted === 1 ? 'it' : 'them'}.
        </Alert>
      )}
      {partial.length > 0 && (
        <Alert
          severity="warning"
          role="status"
          action={
            <Button color="inherit" size="small" disabled={busy} onClick={search.refresh} sx={{ minHeight: { xs: 44, md: 32 }, whiteSpace: 'nowrap' }}>
              Try again
            </Button>
          }
        >
          {unread.length > 0 && <div>{unread.join(', ')}: could not be read in time or at all, so tables may be missing.</div>}
          {denied.length > 0 && <div>{denied.join(', ')}: the connection may not read some of it, so tables may be missing.</div>}
        </Alert>
      )}

      {/* "Clear" stays while anything is selected, whatever the list shows */}
      {(data || selection.tables.size > 0) && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
          <Typography variant="body2" color="text.secondary" role="status" sx={{ flex: '1 1 auto', minWidth: 0 }}>
            {busy && data ? 'Searching...' : summary}
          </Typography>
          {data && total > 0 && total <= MAX_RUN_TABLES && (
            <Button disabled={busy || picker.resolving} onClick={() => void picker.selectAll()} sx={{ minHeight: 44 }}>
              {picker.resolving ? 'Selecting...' : total === 1 ? 'Select the match' : `Select all ${n(total)} matches`}
            </Button>
          )}
          <Button color="inherit" disabled={selection.tables.size === 0} onClick={picker.clear} sx={{ minHeight: 44 }}>
            Clear
          </Button>
        </Box>
      )}
      {data && total > MAX_RUN_TABLES && (
        <Typography variant="body2" color="text.secondary">
          A model takes at most {n(MAX_RUN_TABLES)} tables. Narrow the search to select every match at once.
        </Typography>
      )}
      {notice && (
        <Alert
          severity={notice.severity}
          role={notice.severity === 'error' || notice.severity === 'warning' ? 'alert' : 'status'}
          onClose={notice.undo ? undefined : () => picker.setNotice(null)}
          action={
            notice.undo ? (
              <Button color="inherit" size="small" onClick={picker.undoClear} sx={{ minHeight: { xs: 44, md: 32 } }}>
                Undo
              </Button>
            ) : undefined
          }
        >
          {notice.text}
        </Alert>
      )}

      <Box aria-busy={busy} sx={{ minWidth: 0 }}>
        <Box sx={{ height: 4 }}>{search.loading && data && <LinearProgress aria-label="Searching" />}</Box>
        <Box sx={{ opacity: busy && data ? 0.6 : 1 }}>{list}</Box>
      </Box>

      {data && data.items.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ flex: '1 1 240px' }}>
            {isDesktop ? 'Row counts are estimates. “—” means the source does not report one.' : 'Row counts are estimates.'}
          </Typography>
          <TablePager label="page" page={picker.page} pageSize={CATALOG_PAGE_SIZE} total={total} shown={data.items.length} onPage={picker.setPage} />
        </Box>
      )}

      <ColumnPreviewDrawer
        table={previewed && { ...referenceOf(previewed), connectionName: previewed.connectionName, description: previewed.comment }}
        onClose={() => setPreviewed(null)}
        action={
          previewed
            ? {
                label: selection.tables.has(keyOf(previewed)) ? 'Remove from the selection' : 'Select this table',
                onClick: () => {
                  picker.toggle(previewed);
                  setPreviewed(null);
                },
              }
            : undefined
        }
      />
    </Box>
  );
}
