/** The state of the "Choose tables" step. It lives above the steps, so going on and back changes nothing. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePermissions } from '../../../hooks/usePermissions';
import { createConnection, getDataImports, testExistingConnection } from '../../../services/api';
import {
  MAX_SEARCH_CONNECTIONS,
  catalogErrorMessage,
  dbTypeLabel,
  resolveCatalogTables,
  type CatalogConnection,
  type CatalogFilter,
  type CatalogPartial,
  type CatalogSort,
  type CatalogTable,
  type CatalogTableType,
} from '../../../services/catalog';
import type { CreateConnectionPayload, TableReference } from '../../../types';
import { useDebounced } from '../tables';
import { useCatalogTree } from './useCatalogTree';
import { useTableSearch } from './useTableSearch';
import { tableKey, useTableSelection } from './useTableSelection';

/** Longer than elsewhere: one search can read twenty connections, and the catalog takes 120 requests a minute. */
export const CATALOG_SEARCH_DELAY_MS = 500;

/** Where the table list looks: the opened connections, all of them, or one node of the tree. */
export type Scope = { kind: 'opened' } | { kind: 'all' } | { kind: 'node'; connectionId: string; database?: string; schema?: string };
export type ConnectionChip = 'all' | 'warehouse' | 'files' | 'selected';
/** Why the list asks for something in place of listing. */
export type Prompt = 'open_or_search_all' | 'narrow' | null;

export type TestState = 'testing' | 'failed' | 'ok';

export const referenceOf = (t: CatalogTable): TableReference => ({ connectionId: t.connectionId, database: t.database, schema: t.schema, table: t.name });

/**
 * The connections data imports made. `complete` is false when they could not all
 * be read: then nothing is said about a file connection that may be one.
 */
function useImportConnections(): { byConnection: ReadonlyMap<string, string>; complete: boolean } {
  const canRead = usePermissions().hasPermission('data_imports:read');
  const [state, setState] = useState<{ byConnection: ReadonlyMap<string, string>; complete: boolean }>({ byConnection: new Map(), complete: false });
  useEffect(() => {
    if (!canRead) return;
    let live = true;
    getDataImports({ status: 'ready', pageSize: 100 })
      .then(({ items, total }) => {
        if (live) setState({ byConnection: new Map(items.flatMap((i) => (i.connectionId ? [[i.connectionId, i.id] as const] : []))), complete: total <= items.length });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canRead]);
  return state;
}

export function useTablePicker(initial: readonly TableReference[]) {
  const tree = useCatalogTree();
  const selection = useTableSelection(initial);
  const imports = useImportConnections();
  const { hasPermission } = usePermissions();

  // ------------------------------------------------------------ connections
  const [filterText, setFilterText] = useState('');
  const [chip, setChip] = useState<ConnectionChip>('all');
  const [tests, setTests] = useState<Record<string, { state: TestState; message?: string }>>({});

  const isImport = (id: string) => imports.byConnection.has(id);
  const typeLabelOf = (c: CatalogConnection) => (isImport(c.id) ? 'Data import' : dbTypeLabel(c.dbType));
  const text = filterText.trim().toLowerCase();
  const inChip = (c: CatalogConnection, which: ConnectionChip) => which === 'all' || (which === 'selected' ? selection.counts.has(c.id) : c.kind === which);
  const passes = (c: CatalogConnection, words: string) => inChip(c, chip) && (!words || c.name.toLowerCase().includes(words) || typeLabelOf(c).toLowerCase().includes(words));
  const visible = tree.connections.filter((c) => passes(c, text));
  // The tree follows each key; the table list, which asks the server, waits for typing to rest
  const settledText = useDebounced(text, CATALOG_SEARCH_DELAY_MS);
  const chipCounts = Object.fromEntries((['all', 'warehouse', 'files', 'selected'] as const).map((k) => [k, tree.connections.filter((c) => inChip(c, k)).length])) as Record<ConnectionChip, number>;
  const connectionOf = (id: string) => tree.connections.find((c) => c.id === id);
  const nameOf = (id: string) => connectionOf(id)?.name ?? 'Deleted connection';

  /** A run takes tested connections only, and those a data import made. */
  const needsTest = (id: string): boolean => {
    const c = connectionOf(id);
    if (!c || tests[id]?.state === 'ok') return false;
    if (tests[id]?.state === 'failed' || tests[id]?.state === 'testing') return true;
    if (c.lastTestedAt || isImport(id)) return false;
    return !(c.dbType === 's3' && !imports.complete);
  };
  const { reload, open } = tree;
  const test = useCallback(
    async (id: string): Promise<boolean> => {
      setTests((s) => ({ ...s, [id]: { state: 'testing' } }));
      try {
        const result = await testExistingConnection(id);
        setTests((s) => ({ ...s, [id]: result.success ? { state: 'ok' } : { state: 'failed', message: result.message } }));
        return result.success;
      } catch (err) {
        setTests((s) => ({ ...s, [id]: { state: 'failed', message: catalogErrorMessage(err) } }));
        return false;
      }
    },
    [],
  );
  const canTest = hasPermission('connections:test');
  const addConnection = async (data: CreateConnectionPayload) => {
    const created = await createConnection(data);
    setFilterText('');
    setChip('all');
    const listed = (await reload()).find((c) => c.id === created.id);
    if (!listed?.capabilities.discovery) return;
    // The dialog closes meanwhile; the tree says how the test went
    if (canTest) void test(created.id).then((ok) => ok && open(created.id));
    else open(created.id);
  };

  // ------------------------------------------------------------ table list
  const [scope, setScope] = useState<Scope>({ kind: 'opened' });
  const [typed, setTyped] = useState('');
  const q = useDebounced(typed.trim(), CATALOG_SEARCH_DELAY_MS);
  const [type, setType] = useState<CatalogTableType | undefined>(undefined);
  const [sort, setSort] = useState<CatalogSort>('name');

  let candidates: CatalogConnection[];
  if (scope.kind === 'node') candidates = tree.connections.filter((c) => c.id === scope.connectionId);
  else candidates = tree.connections.filter((c) => passes(c, settledText) && c.capabilities.discovery && (scope.kind === 'all' || tree.expanded.has(c.id)));
  const searched = candidates.slice(0, MAX_SEARCH_CONNECTIONS);

  let filter: CatalogFilter | null = null;
  let prompt: Prompt = null;
  if (searched.length === 0) prompt = 'open_or_search_all';
  else {
    // One connection with one database: the database needs no choosing
    const database = scope.kind === 'node' && scope.database !== undefined ? scope.database : searched.length === 1 ? tree.onlyDatabase(searched[0]) : undefined;
    const schema = scope.kind === 'node' ? scope.schema : undefined;
    if (!q && database === undefined && schema === undefined) prompt = 'narrow';
    else
      filter = {
        connectionIds: searched.map((c) => c.id),
        ...(database === undefined ? {} : { database }),
        ...(schema === undefined ? {} : { schema }),
        ...(q ? { q } : {}),
        ...(type ? { type } : {}),
      };
  }

  // A page belongs to one filter and sort: any other starts at its first page
  const listKey = JSON.stringify([filter, sort]);
  const [paged, setPaged] = useState({ key: '', page: 1 });
  const page = paged.key === listKey ? paged.page : 1;
  const search = useTableSearch(filter, sort, page);
  const settling = typed.trim() !== q;

  const { learn } = selection;
  useEffect(() => {
    if (search.data) learn(search.data.items.map((t) => ({ ...referenceOf(t), columnCount: t.columnCount })));
  }, [search.data, learn]);

  // ------------------------------------------------------------ selecting
  const [notice, setNotice] = useState<{ severity: 'info' | 'success' | 'warning' | 'error'; text: string; undo?: boolean } | null>(null);
  const [resolving, setResolving] = useState(false);

  const toggle = (t: CatalogTable) => {
    const key = tableKey(referenceOf(t));
    if (selection.tables.has(key)) {
      selection.remove([key]);
      setNotice(null);
      return;
    }
    const refused = selection.add([{ ...referenceOf(t), columnCount: t.columnCount }]);
    setNotice(refused ? { severity: 'warning', text: refused } : null);
  };
  const selectAll = async () => {
    if (!filter) return;
    setResolving(true);
    setNotice(null);
    try {
      const found = await resolveCatalogTables(filter);
      const refused = selection.add(found.items);
      const count = found.items.length;
      if (refused) setNotice({ severity: 'warning', text: refused });
      else if (found.partial.length > 0)
        setNotice({ severity: 'warning', text: `${count.toLocaleString('en-US')} matching tables are selected, but not every table could be read: ${partialNames(found.partial)}.` });
      else setNotice({ severity: 'success', text: `${count.toLocaleString('en-US')} matching ${count === 1 ? 'table is' : 'tables are'} selected.` });
    } catch (err) {
      setNotice({ severity: 'error', text: catalogErrorMessage(err) });
    } finally {
      setResolving(false);
    }
  };
  const partialNames = (partial: CatalogPartial[]) => partial.map((p) => nameOf(p.connectionId)).join(', ');
  const clear = () => {
    selection.clear();
    setNotice({ severity: 'info', text: 'The selection is empty.', undo: true });
  };
  const undoClear = () => {
    selection.undoClear();
    setNotice(null);
  };

  // ------------------------------------------------------------ may the run start
  const listed = tree.status === 'ready';
  /** Connections of the selection that a run cannot read: deleted, or of a type without discovery. */
  const unusable = useMemo(
    () => (listed ? selection.connectionIds.filter((id) => !tree.connections.find((c) => c.id === id)?.capabilities.discovery) : []),
    [listed, selection.connectionIds, tree.connections],
  );
  const canContinue = selection.tables.size > 0 && unusable.length === 0;

  /** The import the whole selection comes from, if it is one. */
  const [firstId] = selection.connectionIds;
  const dataImportId = selection.connectionIds.length === 1 ? imports.byConnection.get(firstId) : undefined;

  return {
    tree, selection, visible, chipCounts, filterText, setFilterText, chip, setChip, typeLabelOf, connectionOf, nameOf,
    needsTest, tests, test, canTest, addConnection, canAddConnection: hasPermission('connections:write'),
    scope, setScope, typed, setTyped, q, type, setType, sort, setSort, page, setPage: (p: number) => setPaged({ key: listKey, page: p }),
    searched, omitted: candidates.length - searched.length, prompt, search, settling,
    notice, setNotice, resolving, toggle, selectAll, clear, undoClear,
    unusable, canContinue, dataImportId,
  };
}

export type TablePicker = ReturnType<typeof useTablePicker>;
