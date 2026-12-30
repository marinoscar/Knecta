/**
 * The tables that people query, the most queried first (#1349, mock 04). The
 * list is the answer of `catalog/usage`, at most 5,000 tables of a connection,
 * so it is searched and paged here; the catalog then says which still exist.
 */
import { useMemo, type ReactNode } from 'react';
import { Typography } from '@mui/material';
import { CATALOG_PAGE_SIZE, MAX_RUN_TABLES, type CatalogUsage } from '../../../services/catalog';
import type { TableReference } from '../../../types';
import { NARROW, ResultFrame, SelectAll, type Row } from './TableResults';
import { countedTables } from './useSelectMany';
import { usePageCheck, useTableCheck } from './useTableCheck';
import type { TablePicker } from './useTablePicker';
import { tableKey } from './useTableSelection';
import { queriedLabel, type TableUsage, type UsedConnection } from './useTableUsage';

const n = (v: number) => v.toLocaleString('en-US');

/** Why the answer of a connection holds no tables. */
const STATUS_TEXT: Record<Exclude<CatalogUsage['status'], 'ok'>, string> = {
  off: 'its query history was switched off',
  needs_permission: 'reading its query history needs one permission from your administrator',
  not_supported: 'query history is not available for its type yet',
  unavailable: 'its query history could not be read in time or at all',
};

function problemOf({ name, answer }: UsedConnection): string[] {
  if (answer.status === 'failed') return [`${name}: ${answer.message.replace(/\.$/, '')}`];
  return answer.status === 'ready' && answer.usage.status !== 'ok' ? [`${name}: ${STATUS_TEXT[answer.usage.status]}`] : [];
}

interface QueriedTable extends TableReference {
  connectionName: string;
  queries: number;
}

const names = (list: readonly string[]) => (list.length > 3 ? `${n(list.length)} connections` : list.join(', '));

export function QueriedResults({ picker, usage }: { picker: TablePicker; usage: TableUsage }) {
  const { finder, many, sources } = picker;
  const { scope, q, page, settling } = finder;
  const connections = usage.within(scope.connectionId);
  const label = queriedLabel(connections);

  const found = useMemo(() => {
    const word = q.toLowerCase();
    const tables = connections.flatMap(({ id, name, answer }) =>
      answer.status !== 'ready'
        ? []
        : answer.usage.tables
            .filter((t) => (scope.database === null || t.database === scope.database) && (scope.schema === null || t.schema === scope.schema))
            .filter((t) => [t.table, t.schema, t.database].some((v) => v.toLowerCase().includes(word)))
            .map<QueriedTable>(({ database, schema, table, queries }) => ({ connectionId: id, connectionName: name, database, schema, table, queries })),
    );
    return tables.sort((a, b) => b.queries - a.queries || a.table.localeCompare(b.table));
    // `connections` is made anew on each render, from these
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usage.answers, connections.map((c) => c.id).join('\n'), q, scope.database, scope.schema]);

  const shown = found.slice((page - 1) * CATALOG_PAGE_SIZE, page * CATALOG_PAGE_SIZE);
  const checker = useTableCheck(picker.nameOf);
  const { checks, again } = usePageCheck(checker, shown, q);
  const rows = shown.map<Row>(({ queries: _, ...t }) => {
    const check = checks.get(tableKey(t));
    if (check?.state === 'found') return { ...t, type: check.type, columnCount: check.columnCount };
    return { ...t, blocked: check === undefined ? 'checking' : check.state === 'gone' ? 'gone' : 'unchecked' };
  });

  const reading = connections.some((c) => c.answer.status === 'loading');
  const unchecked = [...new Set(shown.flatMap((t) => {
    const check = checks.get(tableKey(t));
    return check?.state === 'failed' ? [check.message] : [];
  }))];
  const problems = connections.flatMap(problemOf);
  const refresh = () => {
    again();
    // "Try again" asks only for what is missing
    if (problems.length > 0) usage.reload(connections.filter((c) => problemOf(c).length > 0).map((c) => c.id));
    else if (unchecked.length === 0) usage.reload(connections.map((c) => c.id));
  };
  const incomplete = [
    problems.length > 0 && `The query history could not be read everywhere, so tables may be missing. ${problems.join('. ')}.`,
    unchecked.length > 0 && `Some tables could not be looked up, so they cannot be selected yet. ${unchecked.join(' ')}`,
  ].filter(Boolean).join(' ');

  const others = scope.connectionId === null && connections.length < sources.length;
  const cut = connections.filter(({ answer }) => answer.status === 'ready' && answer.usage.truncated);
  const spans = new Set(connections.map((c) => c.days)).size > 1;
  const note = [
    others && `Only from ${names(connections.map((c) => c.name))}: Knecta reads no query history of the other connections.`,
    spans && `${connections.map((c) => `${c.name}: ${c.days} days`).join(', ')}.`,
    cut.length > 0 && `Not all queries of ${names(cut.map((c) => c.name))} were counted, so tables may be missing.`,
    !reading && found.length === 0 && problems.length === 0 && 'Turn this filter off to search the whole catalog.',
  ].filter(Boolean).join(' ');

  const narrowed = q !== '' || scope.database !== null;
  const inTime = label[0].toLowerCase() + label.slice(1);
  let title = narrowed ? `${countedTables(found.length)} ${found.length === 1 ? 'matches' : 'match'}` : `${countedTables(found.length)} ${inTime}`;
  if (reading) title = 'Reading the query history...';
  else if (settling) title = 'Searching...';
  else if (found.length === 0) title = problems.length > 0 ? 'No table found where the query history could be read' : narrowed ? 'No table matches' : `No table was ${inTime}`;

  const addKey = JSON.stringify(['queried', scope.connectionId, scope.database, scope.schema, q]);
  const selectAll = () =>
    many.addQueried(addKey, q, async () => {
      const all = await checker.checkAll(found, q);
      const items = found.flatMap(({ connectionId, database, schema, table }) => {
        const check = all.get(tableKey({ connectionId, database, schema, table }));
        return check?.state === 'found' ? [{ connectionId, database, schema, table, columnCount: check.columnCount }] : [];
      });
      const states = [...all.values()].map((c) => c.state);
      const gone = states.filter((s) => s === 'gone').length;
      const large = states.filter((s) => s === 'too_large').length;
      const leftOut = [
        gone > 0 && `${countedTables(gone)} left out: Knecta does not find ${gone === 1 ? 'it' : 'them'} any more.`,
        large > 0 && `${countedTables(large)} left out: ${large === 1 ? 'its schema has' : 'their schemas have'} more than ${n(MAX_RUN_TABLES)} tables. Search for a name, or pick ${large === 1 ? 'it' : 'them'} from the list.`,
      ].filter(Boolean).join(' ');
      return { items, partial: [], leftOut };
    });

  let action: ReactNode = null;
  if (found.length > 0 && !reading && !settling) {
    action = (
      <>
        {found.length > MAX_RUN_TABLES ? NARROW : <SelectAll label={`Select all ${n(found.length)}`} busy={many.isAdding(addKey)} onClick={() => void selectAll()} />}
        <Typography variant="body2" color="text.secondary" sx={{ px: 1 }}>
          Most queried first
        </Typography>
      </>
    );
  }

  return (
    <ResultFrame
      picker={picker}
      usage={usage}
      title={title}
      busy={reading}
      error={null}
      onRefresh={refresh}
      incomplete={reading ? '' : incomplete}
      note={note}
      action={action}
      rows={reading && found.length === 0 ? null : rows}
      showConnection={scope.connectionId === null}
      page={page}
      total={found.length}
      hasMore={page * CATALOG_PAGE_SIZE < found.length}
    />
  );
}
