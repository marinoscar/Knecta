/** What a search, an opened schema or the documents give (#1343): rows to tick, a page at a time, and all of them at once. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Checkbox, IconButton, Paper, Tooltip, Typography } from '@mui/material';
import { Refresh as RefreshIcon, ViewColumnOutlined as ColumnsIcon } from '@mui/icons-material';
import {
  CATALOG_PAGE_SIZE,
  MAX_RUN_TABLES,
  TABLE_TYPE_LABELS,
  catalogErrorMessage,
  schemaLabel,
  searchCatalogTables,
  type CatalogFilter,
  type CatalogPartial,
  type CatalogTablesPage,
  type CatalogTableType,
} from '../../../services/catalog';
import { ApiError } from '../../../services/api';
import { DRAFT_NOT_FOUND, hasErrorCode } from '../../../services/errorCodes';
import { listTablesInDocuments } from '../../../services/semanticModelDrafts';
import { APP_BAR_HEIGHT, ErrorBanner, ListSkeleton } from '../../../ui';
import { ColumnPreviewDrawer } from '../tables';
import type { DraftSession } from './draftSession';
import { DRAFT_GONE } from './runErrors';
import { useCatalogRequest } from './useCatalogRequest';
import { countedTables, partialText } from './useSelectMany';
import type { TablePicker } from './useTablePicker';
import { tableKey, type SelectedTable } from './useTableSelection';

const n = (v: number) => v.toLocaleString('en-US');

interface Row extends SelectedTable {
  connectionName: string;
  type: CatalogTableType;
  comment?: string;
}

interface ResultFrameProps {
  picker: TablePicker;
  title: string;
  /** Read out with the title: nothing is known yet. */
  busy: boolean;
  error: string | null;
  onRefresh: () => void;
  partial: readonly CatalogPartial[];
  /** What the answer leaves out, or what was not asked. */
  note?: ReactNode;
  /** "Select all", or why it is not offered. */
  action?: ReactNode;
  /** Null before the first answer. */
  rows: readonly Row[] | null;
  showConnection: boolean;
  page: number;
  /** Null while it is not known. */
  total: number | null;
  hasMore: boolean;
}

function ResultFrame({ picker, title, busy, error, onRefresh, partial, note, action, rows, showConnection, page, total, hasMore }: ResultFrameProps) {
  const { selection, finder } = picker;
  const [previewed, setPreviewed] = useState<Row | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  /** Another page starts at the top of the list, also for the keyboard: the button pressed may be off now. */
  const turnTo = (next: number) => {
    finder.setPage(next);
    if (list.current) list.current.scrollTop = 0;
    heading.current?.scrollIntoView?.({ block: 'start' });
    heading.current?.focus({ preventScroll: true });
  };

  const first = (page - 1) * CATALOG_PAGE_SIZE + 1;
  const chosen = previewed !== null && selection.tables.has(tableKey(previewed));
  return (
    <Paper variant="outlined" component="section" aria-label="Tables found" sx={{ p: { xs: 1.5, sm: 2 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minHeight: 44 }}>
        <Box role="status" sx={{ flex: '1 1 180px', minWidth: 0 }}>
          <Typography component="h2" variant="subtitle1" ref={heading} tabIndex={-1} sx={{ fontWeight: 600, overflowWrap: 'anywhere', scrollMarginTop: APP_BAR_HEIGHT + 24, '&:focus': { outline: 'none' } }}>
            {title}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ml: { xs: -1, sm: 0 } }}>
          {action}
          <Tooltip title="Read again">
            <span>
              <IconButton aria-label="Read again" disabled={busy} onClick={onRefresh} sx={{ width: 44, height: 44 }}>
                <RefreshIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      </Box>
      <ErrorBanner error={error} onRetry={onRefresh} retryLabel="Try again" />
      {partial.length > 0 && (
        <Alert
          severity="warning"
          sx={{ my: 1, flexWrap: { xs: 'wrap', sm: 'nowrap' }, overflowWrap: 'anywhere' }}
          action={
            <Button color="inherit" size="small" disabled={busy} onClick={onRefresh} sx={{ minHeight: 44, whiteSpace: 'nowrap', flexShrink: 0 }}>
              Try again
            </Button>
          }
        >
          Part of this could not be searched, so tables may be missing. {partialText(partial, picker.nameOf, finder.documents)}.
        </Alert>
      )}
      {note && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
          {note}
        </Typography>
      )}
      {rows === null && busy && <ListSkeleton rows={4} />}
      {rows !== null && rows.length > 0 && (
        // On a wide screen the list scrolls by itself, so that browsing and the selection stay near
        <Box component="ul" role="list" aria-label="Tables" aria-busy={busy} ref={list} sx={{ listStyle: 'none', m: 0, p: 0, maxHeight: { sm: 480 }, overflowY: { sm: 'auto' }, opacity: busy ? 0.6 : 1 }}>
          {rows.map((t) => {
            const key = tableKey(t);
            const where = `${showConnection ? `${t.connectionName} · ` : ''}${t.database} › ${schemaLabel(t.schema)}`;
            return (
              <Box component="li" key={key} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: '1 1 0', minWidth: 0, minHeight: 52, py: 0.75, cursor: 'pointer', borderRadius: 1, '&:hover': { bgcolor: 'action.hover' } }}>
                  <Checkbox checked={selection.tables.has(key)} onChange={() => picker.toggle(t)} inputProps={{ 'aria-label': `Select ${t.table}, ${t.connectionName}, ${t.database} / ${schemaLabel(t.schema)}` }} sx={{ width: 44, height: 44, ml: -1, flexShrink: 0 }} />
                  <Box component="span" sx={{ minWidth: 0 }}>
                    <Typography component="span" variant="body2" sx={{ display: 'block', fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                      {t.table}
                    </Typography>
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                      {where} · {TABLE_TYPE_LABELS[t.type]}
                    </Typography>
                  </Box>
                </Box>
                <Tooltip title="Show columns">
                  <IconButton aria-label={`Show the columns of ${t.table}`} onClick={() => setPreviewed(t)} sx={{ width: 44, height: 44, color: 'text.secondary' }}>
                    <ColumnsIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Box>
            );
          })}
        </Box>
      )}
      {rows !== null && rows.length > 0 && (page > 1 || hasMore) && (
        <Box component="nav" aria-label="Pages of tables" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1, pt: 1.5, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="body2" color="text.secondary" sx={{ mr: 'auto' }}>
            {n(first)} to {n(first + rows.length - 1)}
            {total !== null && ` of ${n(total)}`}
          </Typography>
          <Button disabled={page === 1 || busy} onClick={() => turnTo(page - 1)} sx={{ minHeight: 44 }}>
            Previous
          </Button>
          <Button variant="outlined" disabled={!hasMore || busy} onClick={() => turnTo(page + 1)} sx={{ minHeight: 44 }}>
            Next
          </Button>
        </Box>
      )}
      <ColumnPreviewDrawer
        table={previewed && { ...previewed, description: previewed.comment }}
        onClose={() => setPreviewed(null)}
        action={
          previewed
            ? {
                label: chosen ? 'Remove this table' : 'Select this table',
                onClick: () => {
                  picker.toggle(previewed);
                  setPreviewed(null);
                },
              }
            : undefined
        }
      />
    </Paper>
  );
}

/** What `tables-in-documents` can answer, in the words of this step. */
function documentsErrorMessage(err: unknown): string {
  if (hasErrorCode(err, DRAFT_NOT_FOUND)) return DRAFT_GONE;
  if (hasErrorCode(err, 'SOURCE_NOT_DISCOVERABLE')) return 'Knecta cannot list the tables of one of the chosen connections. Go back to Connections and take it out.';
  if (err instanceof ApiError && err.status === 404) return 'One of the chosen connections no longer exists. Go back to Connections and take it out.';
  return catalogErrorMessage(err);
}

const NARROW = (
  <Typography variant="body2" color="text.secondary" sx={{ px: 1 }}>
    Narrow the search to select all
  </Typography>
);

function SelectAll({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
  return (
    <Button disabled={busy} onClick={onClick} sx={{ minHeight: 44, fontWeight: 600 }}>
      {busy ? 'Adding...' : label}
    </Button>
  );
}

/** "318 tables match"; "more than" only when there is a next page. */
function titleOf(filter: CatalogFilter, data: CatalogTablesPage | null, busy: boolean): string {
  if (!data) return busy ? 'Searching...' : 'The search did not work';
  const known = (data.page - 1) * CATALOG_PAGE_SIZE + data.items.length;
  const total = data.total ?? known;
  const more = data.total === null && moreAfter(data);
  if (!filter.q && filter.schema !== undefined) return `${more ? 'More than ' : ''}${countedTables(total)} in ${schemaLabel(filter.schema)}`;
  if (total === 0) return data.partial.length > 0 ? 'No table found where the search could look' : 'No table matches';
  if (data.partial.length > 0) return `${more ? 'More than ' : ''}${countedTables(total)} found where the search could look`;
  return `${more ? 'More than ' : ''}${countedTables(total)} ${total === 1 && !more ? 'matches' : 'match'}`;
}

const moreAfter = (data: CatalogTablesPage) => data.hasMore ?? (data.totalPages !== null && data.page < data.totalPages);

/** The tables of the search or of the schema that was opened. */
export function SearchResults({ picker, filter }: { picker: TablePicker; filter: CatalogFilter }) {
  const { finder, many, selection } = picker;
  const { page, settling } = finder;
  const asked = JSON.stringify(filter);
  const { data, loading, error, refresh } = useCatalogRequest(JSON.stringify([asked, page]), asked, (signal, again) =>
    searchCatalogTables(filter, { sort: 'name', page, refresh: again }, signal),
  );
  const rows = data?.items.map<Row>(({ connectionId, connectionName, database, schema, name, type, columnCount, comment }) => ({ connectionId, connectionName, database, schema, table: name, type, columnCount, comment })) ?? null;

  const { learn } = selection;
  useEffect(() => {
    if (data) learn(data.items.map(({ connectionId, database, schema, name, columnCount }) => ({ connectionId, database, schema, table: name, columnCount })));
  }, [data, learn]);

  const busy = loading || settling;
  let action: ReactNode = null;
  if (data && data.items.length > 0 && !settling) {
    const exact = data.totalIsExact ?? data.partial.length === 0;
    if ((data.total ?? 0) > MAX_RUN_TABLES || many.isTooLarge(filter)) action = NARROW;
    else action = <SelectAll label={exact && data.total !== null ? `Select all ${n(data.total)}` : 'Select all'} busy={many.isAdding(filter)} onClick={() => void many.addFilter(filter)} />;
  }

  // Said once an answer tells it: only some engines search every database
  const savedOnly = filter.q && filter.database === undefined ? (data?.scope ?? []).filter((s) => s.searched === 'saved_database').flatMap((s) => picker.connectionOf(s.connectionId) ?? []).filter((c) => c.kind === 'warehouse' && c.databaseName) : [];
  const note =
    savedOnly.length > 0
      ? `Searched only in the saved database of ${savedOnly.length > 3 ? `${n(savedOnly.length)} connections` : savedOnly.map((c) => `${c.name} (${c.databaseName})`).join(', ')}. To search in another, choose the connection and the database.`
      : data && data.items.length === 0 && data.partial.length === 0 && filter.q
        ? 'Check the spelling, or search in more places.'
        : undefined;

  return (
    <ResultFrame
      picker={picker}
      title={settling ? 'Searching...' : titleOf(filter, data, busy)}
      busy={busy}
      error={error}
      onRefresh={refresh}
      partial={data?.partial ?? []}
      note={note}
      action={action}
      rows={rows}
      showConnection={filter.connectionIds.length > 1}
      page={page}
      total={data?.total ?? null}
      hasMore={data !== null && moreAfter(data)}
    />
  );
}

/** The tables that the documents of the draft name, the most named first. */
export function DocumentResults({ picker, session }: { picker: TablePicker; session: DraftSession }) {
  const { finder, many } = picker;
  const { page } = finder;
  const { data, loading, error, refresh } = useCatalogRequest(
    JSON.stringify([session.id, page]),
    session.id,
    async (signal) => {
      // Notes or connections changed a moment ago count too
      await session.flush();
      return listTablesInDocuments(session.id, { page, pageSize: CATALOG_PAGE_SIZE }, signal);
    },
    documentsErrorMessage,
  );

  let title = loading ? 'Looking for tables in your documents...' : 'Your documents could not be read';
  if (data) title = data.total === 0 ? 'No table is named in your documents' : `${countedTables(data.total)} ${data.total === 1 ? 'is' : 'are'} named in your documents`;
  if (data && data.partial.length > 0) title = `${countedTables(data.total)} found in your documents so far`;
  const notes = [
    'From all chosen connections; the search and its filters do not count here.',
    data?.namesCut && 'Your documents name more tables than Knecta looked up.',
    data?.total === 0 && data.partial.length === 0 && 'Knecta looks for table names in your notes and files, once a file is read. Search or browse for the tables instead.',
  ];

  let action: ReactNode = null;
  if (data && data.total > MAX_RUN_TABLES) action = <Typography variant="body2" color="text.secondary" sx={{ px: 1 }}>Too many to select at once</Typography>;
  else if (data && data.total > 0) action = <SelectAll label={data.partial.length > 0 ? 'Select all' : `Select all ${n(data.total)}`} busy={many.isAdding('documents')} onClick={() => void many.addDocuments(session.id, data.items.length === data.total ? data : null)} />;

  return (
    <ResultFrame
      picker={picker}
      title={title}
      busy={loading}
      error={error}
      onRefresh={refresh}
      partial={data?.partial ?? []}
      note={notes.filter(Boolean).join(' ')}
      action={action}
      rows={data?.items ?? null}
      showConnection={picker.sources.length > 1}
      page={page}
      total={data?.total ?? null}
      hasMore={data !== null && page < data.totalPages}
    />
  );
}
