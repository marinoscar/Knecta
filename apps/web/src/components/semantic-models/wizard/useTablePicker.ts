/** The state of the "Choose tables" step. It lives above the steps, so going on and back changes nothing. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePermissions } from '../../../hooks/usePermissions';
import { createConnection, getDataImports, testExistingConnection } from '../../../services/api';
import {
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
import { useCatalogTree, type DatabaseLevel } from './useCatalogTree';
import { useTableSearch } from './useTableSearch';
import { tableKey, useTableSelection } from './useTableSelection';

/** Longer than elsewhere: the catalog takes 120 requests a minute. */
export const CATALOG_SEARCH_DELAY_MS = 500;

/** The screen of the step, and what it shows. */
export type Place = { screen: 'sources' } | { screen: 'databases'; connectionId: string } | { screen: 'tables'; connectionId: string; database: string };

export type TestState = 'testing' | 'failed' | 'ok';

export const referenceOf = (t: CatalogTable): TableReference => ({ connectionId: t.connectionId, database: t.database, schema: t.schema, table: t.name });

/**
 * The one database there is to choose from, so its connection opens on the
 * tables. Not when the others could not be read: then the person is told.
 */
function soleDatabase(level: DatabaseLevel | undefined): string | undefined {
  if (level?.status !== 'ready' || level.items.length !== 1) return undefined;
  if (level.listing.status === 'saved_only' && level.listing.reason !== 'not_supported') return undefined;
  return level.items[0].name;
}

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
  const [tests, setTests] = useState<Record<string, { state: TestState; message?: string }>>({});

  const isImport = (id: string) => imports.byConnection.has(id);
  const typeLabelOf = (c: CatalogConnection) => (isImport(c.id) ? 'Data import' : dbTypeLabel(c.dbType));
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

  // ------------------------------------------------------------ the screen
  const [place, setPlace] = useState<Place>({ screen: 'sources' });
  /** The source that was tapped, while its databases are read. */
  const [opening, setOpening] = useState<string | null>(null);
  /** Raised by every move of the person: what was still on its way then no longer moves the screen. */
  const moves = useRef(0);
  const cancelOpening = useCallback(() => {
    moves.current += 1;
    setOpening(null);
  }, []);

  const [typed, setTyped] = useState('');
  const [notice, setNotice] = useState<{ severity: 'info' | 'success' | 'warning' | 'error'; text: string; undo?: boolean } | null>(null);
  const go = (next: Place) => {
    cancelOpening();
    setTyped('');
    setNotice(null);
    setPlace(next);
  };
  const openDatabase = (connectionId: string, database: string) => {
    // TP.4 (#894) lists the tables by schema
    tree.open(connectionId, database);
    go({ screen: 'tables', connectionId, database });
  };
  /** Its tables when there is one database, else its databases. */
  const land = (connectionId: string, level: DatabaseLevel) => {
    const sole = soleDatabase(level);
    if (sole === undefined) go({ screen: 'databases', connectionId });
    else openDatabase(connectionId, sole);
  };
  const openSource = (id: string) => {
    const level = tree.databases[id];
    if (level?.status === 'ready' && level.items.length > 0) {
      land(id, level);
      return;
    }
    cancelOpening();
    setOpening(id);
    // What failed, or showed nothing, is read again past the API's memory
    if (level && level.status !== 'loading') tree.retry(id);
    else tree.open(id);
  };
  // One move, once the databases are known; a failure stays on the card
  const openingLevel = opening === null ? undefined : tree.databases[opening];
  useEffect(() => {
    if (opening === null || !openingLevel || openingLevel.status === 'loading') return;
    if (openingLevel.status === 'ready' && openingLevel.items.length > 0) land(opening, openingLevel);
    else setOpening(null);
    // `land` is new on every render and only sets state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, openingLevel]);
  const backToSources = () => go({ screen: 'sources' });
  const backToDatabases = () => {
    if (place.screen === 'tables') go({ screen: 'databases', connectionId: place.connectionId });
  };
  /** Whether the Databases screen of a connection has something to choose. */
  const hasOneDatabase = (id: string) => soleDatabase(tree.databases[id]) !== undefined;

  const addConnection = async (data: CreateConnectionPayload) => {
    const created = await createConnection(data);
    const listed = (await tree.reload()).find((c) => c.id === created.id);
    if (!listed?.capabilities.discovery) return;
    // The dialog closes meanwhile; the card says how the test went
    const move = moves.current;
    if (canTest) void test(created.id).then((ok) => ok && move === moves.current && openSource(created.id));
    else openSource(created.id);
  };

  // ------------------------------------------------------------ table list
  // An emptied box counts at once, so another database never starts with the search of the last one
  const settled = useDebounced(typed.trim(), CATALOG_SEARCH_DELAY_MS);
  const q = typed.trim() ? settled : '';
  const [type, setType] = useState<CatalogTableType | undefined>(undefined);
  const [sort, setSort] = useState<CatalogSort>('name');
  const filter: CatalogFilter | null =
    place.screen === 'tables' ? { connectionIds: [place.connectionId], database: place.database, ...(q ? { q } : {}), ...(type ? { type } : {}) } : null;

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
      const matching = `${count.toLocaleString('en-US')} matching ${count === 1 ? 'table is' : 'tables are'} selected`;
      if (refused) setNotice({ severity: 'warning', text: refused });
      else if (found.partial.length > 0)
        setNotice({ severity: 'warning', text: `${matching}, but not every table could be read: ${partialNames(found.partial)}.` });
      else setNotice({ severity: 'success', text: `${matching}.` });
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
    tree, selection, typeLabelOf, connectionOf, nameOf,
    needsTest, tests, test, canTest, addConnection, canAddConnection: hasPermission('connections:write'),
    place, opening, openSource, openDatabase, backToSources, backToDatabases, cancelOpening, hasOneDatabase,
    typed, setTyped, q, type, setType, sort, setSort, page, setPage: (p: number) => setPaged({ key: listKey, page: p }), search, settling,
    notice, setNotice, resolving, toggle, selectAll, clear, undoClear,
    unusable, canContinue, dataImportId,
  };
}

export type TablePicker = ReturnType<typeof useTablePicker>;
