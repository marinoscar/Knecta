/** The state of the steps "Connections" and "Tables" (#1340). It lives above the steps, so going on and back changes nothing. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePermissions } from '../../../hooks/usePermissions';
import { getDataImports, testExistingConnection } from '../../../services/api';
import {
  MAX_RUN_CONNECTIONS,
  catalogErrorMessage,
  dbTypeLabel,
  type CatalogConnection,
  type CatalogTable,
} from '../../../services/catalog';
import type { TableReference } from '../../../types';
import { useDebounced } from '../tables';
import { useCatalogTree, type DatabaseLevel } from './useCatalogTree';
import { useSchemaChoice, type Notice } from './useSchemaChoice';
import { tableKey, useTableSelection } from './useTableSelection';

/** Longer than elsewhere: the catalog takes 120 requests a minute. */
export const CATALOG_SEARCH_DELAY_MS = 500;

/** Where the person is inside the step "Tables". */
export type TablePlace =
  | { screen: 'sources' }
  | { screen: 'databases'; connectionId: string }
  | { screen: 'tables'; connectionId: string; database: string };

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
function useImportConnections(): { ids: ReadonlySet<string>; complete: boolean } {
  const canRead = usePermissions().hasPermission('data_imports:read');
  const [state, setState] = useState<{ ids: ReadonlySet<string>; complete: boolean }>({ ids: new Set(), complete: false });
  useEffect(() => {
    if (!canRead) return;
    let live = true;
    getDataImports({ status: 'ready', pageSize: 100 })
      .then(({ items, total }) => {
        if (live) setState({ ids: new Set(items.flatMap((i) => (i.connectionId ? [i.connectionId] : []))), complete: total <= items.length });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canRead]);
  return state;
}

/** What a picker starts with. */
export interface PickerStart {
  tables: readonly TableReference[];
  /** The chosen connections; every table is of one of them. */
  connectionIds: readonly string[];
  /** The id of a connection that was just saved: it is chosen, then tested. */
  added: string | null;
}

export function useTablePicker(start: PickerStart) {
  const tree = useCatalogTree();
  const selection = useTableSelection(start.tables);
  const imports = useImportConnections();
  const { hasPermission } = usePermissions();

  // ------------------------------------------------------------ connections
  const [tests, setTests] = useState<Record<string, { state: TestState; message?: string }>>({});

  const isImport = (id: string) => imports.ids.has(id);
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

  // ------------------------------------------------------------ the chosen connections
  const [connectionIds, setConnectionIds] = useState<readonly string[]>(() => [...new Set([...start.connectionIds, ...start.tables.map((t) => t.connectionId)])]);
  /** The chosen connections that Knecta can list, as "Tables" offers them. */
  const sources = useMemo(() => tree.connections.filter((c) => c.capabilities.discovery && connectionIds.includes(c.id)), [tree.connections, connectionIds]);

  // ------------------------------------------------------------ the screen
  const [place, setPlace] = useState<TablePlace>({ screen: 'sources' });
  /** The source that was tapped, while its databases are read. */
  const [opening, setOpening] = useState<string | null>(null);
  /** Raised by every move of the person: what was still on its way then no longer moves the screen. */
  const moves = useRef(0);
  const cancelOpening = useCallback(() => {
    moves.current += 1;
    setOpening(null);
  }, []);

  const [typed, setTyped] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const go = (next: TablePlace) => {
    cancelOpening();
    setTyped('');
    setNotice(null);
    setPlace(next);
  };
  const openDatabase = (connectionId: string, database: string) => go({ screen: 'tables', connectionId, database });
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

  // ------------------------------------------------------------ table list
  // An emptied box counts at once, so another database never starts with the search of the last one
  const settled = useDebounced(typed.trim(), CATALOG_SEARCH_DELAY_MS);
  const q = typed.trim() ? settled : '';
  const settling = typed.trim() !== q;

  // ------------------------------------------------------------ selecting
  const schemas = useSchemaChoice(selection, setNotice, nameOf);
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
  const clear = () => {
    schemas.dropPending();
    selection.clear();
    setNotice({ severity: 'info', text: 'The selection is empty.', undo: true });
  };
  const undoClear = () => {
    selection.undoClear();
    setNotice(null);
  };

  // ------------------------------------------------------------ choosing connections
  const chooseConnection = (id: string) => setConnectionIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
  /** Its tables go too: a draft holds tables of its connections only. */
  const dropConnection = (id: string) => {
    schemas.dropPending();
    selection.dropConnection(id);
    setNotice(null);
    setConnectionIds((ids) => ids.filter((v) => v !== id));
    if (opening === id || (place.screen !== 'sources' && place.connectionId === id)) backToSources();
  };

  /** The added connection, until the connections are listed. */
  const added = useRef(start.added);
  const [saved, setSaved] = useState<{ id: string; name: string } | null>(null);
  const welcome = (id: string) => {
    const connection = connectionOf(id);
    if (!connection) return;
    setSaved({ id, name: connection.name });
    // One Knecta cannot list stays on its greyed card
    if (!connection.capabilities.discovery || (!connectionIds.includes(id) && connectionIds.length >= MAX_RUN_CONNECTIONS)) return;
    chooseConnection(id);
    // The test in the form is not recorded on the connection, and a run asks for one that is
    if (canTest) void test(id);
  };
  useEffect(() => {
    if (tree.status !== 'ready' || added.current === null) return;
    const id = added.current;
    added.current = null;
    welcome(id);
    // `welcome` is new on every render and runs once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree.status]);

  // ------------------------------------------------------------ may the run start
  const listed = tree.status === 'ready';
  /** Connections of the selection that a run cannot read: deleted, or of a type without discovery. */
  const unusable = useMemo(
    () => (listed ? selection.connectionIds.filter((id) => !tree.connections.find((c) => c.id === id)?.capabilities.discovery) : []),
    [listed, selection.connectionIds, tree.connections],
  );
  /** The same of the chosen connections: they are taken out before the tables. */
  const lost = listed ? connectionIds.filter((id) => !sources.some((c) => c.id === id)) : [];
  const canContinue = selection.tables.size > 0 && unusable.length === 0;

  return {
    tree, selection, typeLabelOf, connectionOf, nameOf,
    needsTest, tests, test, canTest, canAddConnection: hasPermission('connections:write'),
    connectionIds, sources, lost, chooseConnection, dropConnection, saved,
    place, opening, openSource, openDatabase, backToSources, backToDatabases, cancelOpening, dismissSaved: () => setSaved(null), hasOneDatabase,
    typed, setTyped, q, settling,
    notice, setNotice, toggle, schemas, clear, undoClear,
    unusable, canContinue,
  };
}

export type TablePicker = ReturnType<typeof useTablePicker>;
