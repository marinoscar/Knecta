/**
 * The third screen of "Choose tables" (#894): the tables of one database, a
 * group per schema. A search asks the catalog once for the whole database and
 * spreads its page over the groups, however many schemas there are.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, LinearProgress, Stack, Typography } from '@mui/material';
import { Add as AddIcon, ChevronRight as ThenIcon } from '@mui/icons-material';
import { CATALOG_PAGE_SIZE, catalogReasonText, type CatalogTable } from '../../../services/catalog';
import { APP_BAR_HEIGHT, EmptyState, ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { ColumnPreviewDrawer, TablePager, TableSearchField, rangeOf } from '../tables';
import { SchemaGroup } from './SchemaGroup';
import { ScreenHeading, ScreenTop } from './ScreenTop';
import { databaseKey } from './useCatalogTree';
import { referenceOf, type TablePicker } from './useTablePicker';
import { useTableSearch } from './useTableSearch';
import { tableKey } from './useTableSelection';

/** Groups shown at first, and how many more each "Show more" adds: a data lake can have very many folders. */
const SCHEMAS = 100;

const n = (v: number) => v.toLocaleString('en-US');

export interface TablesScreenProps {
  picker: TablePicker;
  connectionId: string;
  database: string;
  onCancel: () => void;
}

export function TablesScreen({ picker, connectionId, database, onCancel }: TablesScreenProps) {
  const { isPhone } = useBreakpoint();
  const { q, tree, selection } = picker;
  const [previewed, setPreviewed] = useState<CatalogTable | null>(null);
  const [schemaLimit, setSchemaLimit] = useState(SCHEMAS);
  const results = useRef<HTMLDivElement>(null);

  const { open } = tree;
  useEffect(() => open(connectionId, database), [open, connectionId, database]);
  const level = tree.schemas[databaseKey(connectionId, database)];

  // A page belongs to one search: any other starts at its first page
  const [paged, setPaged] = useState({ q: '', page: 1 });
  const page = paged.q === q ? paged.page : 1;
  const search = useTableSearch(q ? { connectionIds: [connectionId], database, q } : null, 'name', page);
  const { data, filter } = search;
  const { listed } = picker.schemas;
  useEffect(() => {
    if (data && filter) listed(filter, data);
  }, [data, filter, listed]);
  const turnTo = (next: number) => {
    setPaged({ q, page: next });
    results.current?.scrollIntoView?.({ block: 'start' });
  };

  const busy = picker.settling || search.loading;
  // The schemas stay on screen, dimmed, until the first answer
  const found = q && data ? { q: filter?.q ?? q, data } : null;
  const partial = found?.data.partial[0];

  const schemas = level?.status === 'ready' ? level.items : [];
  const matches = new Map<string, CatalogTable[]>();
  for (const t of found?.data.items ?? []) matches.set(t.schema, [...(matches.get(t.schema) ?? []), t]);
  const groups = [
    ...schemas.filter((s, i) => i < schemaLimit || matches.has(s.name)),
    // A schema that appeared after the schemas were listed
    ...[...matches.keys()].filter((name) => !schemas.some((s) => s.name === name)).map((name) => ({ name, tableCount: null })),
  ];
  const noTables = level?.status === 'ready' && level.items.every((s) => s.tableCount === 0);
  const retrySchemas = () => tree.retry(connectionId, database);

  let summary = '';
  if (found && found.data.items.length > 0) {
    const { total, items } = found.data;
    summary = total === null ? `More than ${n((found.data.page - 1) * CATALOG_PAGE_SIZE + items.length)} matches` : `${n(total)} ${total === 1 ? 'match' : 'matches'}`;
    if (total === null || total > items.length) summary += ` · showing ${rangeOf(found.data.page, CATALOG_PAGE_SIZE, items.length)}. The other pages may have matches in more schemas.`;
  }

  const chip = { variant: 'outlined', color: 'inherit', sx: { minHeight: 44, px: { xs: 1.5, sm: 2 }, borderRadius: 22, borderColor: 'divider', bgcolor: 'background.paper', overflowWrap: 'anywhere', textAlign: 'left' } } as const;
  const oneDatabase = picker.hasOneDatabase(connectionId);
  const previewedKey = previewed && tableKey(referenceOf(previewed));

  return (
    <Stack component="section" aria-label="Tables" spacing={2}>
      <Box>
        <ScreenTop onCancel={onCancel}>
          <Box role="group" aria-label="Where you are" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: { xs: 0.5, sm: 1 }, mb: 1 }}>
            <Button {...chip} aria-label={`All sources, from ${picker.nameOf(connectionId)}`} onClick={picker.backToSources}>
              {picker.nameOf(connectionId)}
            </Button>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 0.5, sm: 1 }, minWidth: 0 }}>
              <ThenIcon aria-hidden fontSize="small" sx={{ color: 'text.secondary' }} />
              {oneDatabase ? (
                <Box sx={{ typography: 'body2', fontFamily: 'monospace', color: 'text.secondary', overflowWrap: 'anywhere' }}>{database}</Box>
              ) : (
                <Button {...chip} aria-label={`All databases, from ${database}`} onClick={picker.backToDatabases}>
                  <Box component="span" sx={{ fontFamily: 'monospace' }}>
                    {database}
                  </Box>
                </Button>
              )}
            </Box>
            {!isPhone && (
              <Typography variant="body2" color="text.secondary">
                {oneDatabase ? 'Tap the source to change it' : 'Tap either to change it'}
              </Typography>
            )}
          </Box>
        </ScreenTop>
        <ScreenHeading title="Choose tables" />
      </Box>
      <TableSearchField label="Search tables in this database" value={picker.typed} onChange={picker.setTyped} />

      <Stack ref={results} spacing={2} sx={{ scrollMarginTop: APP_BAR_HEIGHT + 16 }}>
        {q && (
          <Box sx={{ minHeight: 24 }}>
            <Typography variant="body2" color="text.secondary" role="status">
              {busy ? 'Searching...' : summary}
            </Typography>
            {search.loading && <LinearProgress aria-label="Searching" />}
          </Box>
        )}
        {partial && !busy && (
          <Alert
            severity="warning"
            role="status"
            action={
              <Button color="inherit" size="small" onClick={search.refresh} sx={{ minHeight: 44, whiteSpace: 'nowrap' }}>
                Try again
              </Button>
            }
          >
            There may be more matches. Part of the database could not be searched: {catalogReasonText(partial.reason)}.
          </Alert>
        )}
        {q && search.error && <ErrorBanner error={search.error} onRetry={search.refresh} retryLabel="Try again" />}
        {found && !busy && found.data.items.length === 0 && (
          <EmptyState title={partial ? `No table matching “${q}” found so far` : `No table matches “${q}”`} body={partial ? undefined : 'Try another word.'} />
        )}

        {!found && (!level || level.status === 'loading') && <ListSkeleton rows={6} />}
        {!found && level?.status === 'error' && <ErrorBanner error={level.message} onRetry={retrySchemas} retryLabel="Try again" />}
        {!q && noTables && (
          <EmptyState
            title="No tables here"
            body="The connection's role can read no table here. Grant it SELECT on the tables and views, then try again."
            action={{ key: 'again', label: 'Try again', onClick: retrySchemas }}
          />
        )}
        {!(q && search.error) && !(noTables && !found) && (
          <Stack spacing={2} aria-busy={busy} sx={{ opacity: busy ? 0.6 : 1 }}>
            {groups.map((s) => (
              <SchemaGroup
                key={s.name}
                picker={picker}
                connectionId={connectionId}
                database={database}
                schema={s}
                initiallyOpen={s === schemas[0]}
                search={found && { q: found.q, matches: matches.get(s.name) ?? [] }}
                busy={busy}
                onPreview={setPreviewed}
              />
            ))}
          </Stack>
        )}
        {!q && schemas.length > schemaLimit && (
          <Button onClick={() => setSchemaLimit(schemaLimit + SCHEMAS)} sx={{ minHeight: 44, alignSelf: 'flex-start' }}>
            Show {n(Math.min(SCHEMAS, schemas.length - schemaLimit))} more of {n(schemas.length)} schemas
          </Button>
        )}
        {found && (found.data.total === null || found.data.total > CATALOG_PAGE_SIZE) && found.data.items.length > 0 && (
          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
            <TablePager page={found.data.page} pageSize={CATALOG_PAGE_SIZE} total={found.data.total} hasMore={found.data.hasMore} shown={found.data.items.length} onPage={turnTo} />
          </Box>
        )}
      </Stack>

      {isPhone && (
        <Button variant="outlined" startIcon={<AddIcon />} onClick={picker.backToSources} sx={{ minHeight: 48, alignSelf: 'flex-start', borderStyle: 'dashed', '&:hover': { borderStyle: 'dashed' } }}>
          Add tables from another source
        </Button>
      )}

      <ColumnPreviewDrawer
        table={previewed && { ...referenceOf(previewed), connectionName: previewed.connectionName, description: previewed.comment }}
        onClose={() => setPreviewed(null)}
        action={
          previewed && previewedKey
            ? {
                label: selection.tables.has(previewedKey) ? 'Remove from the selection' : 'Select this table',
                onClick: () => {
                  picker.toggle(previewed);
                  setPreviewed(null);
                },
              }
            : undefined
        }
      />
    </Stack>
  );
}
