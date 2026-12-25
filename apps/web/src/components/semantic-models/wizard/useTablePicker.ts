/** The state of the "Choose tables" step. It lives above the steps, so going on and back changes nothing. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePermissions } from '../../../hooks/usePermissions';
import { getDataImports, testExistingConnection } from '../../../services/api';
import {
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
import type { TablePlace } from './wizardDraft';

/** Longer than elsewhere: the catalog takes 120 requests a minute. */
export const CATALOG_SEARCH_DELAY_MS = 500;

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

/** What a picker starts with. */
export interface PickerStart {
  tables: readonly TableReference[];
  place: TablePlace;
  /** The id of a connection that was just saved: it is tested, then opened. */
  added: string | null;
}

export function useTablePicker(start: PickerStart) {
  const tree = useCatalogTree();
  const selection = useTableSelection(start.tables);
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
  const [place, setPlace] = useState<TablePlace>(start.place);
  /** The source that was tapped, while its databases are read. */
  const [opening, setOpening] = useState<string | null>(null);
  /** Raised by every move of the person: what was still on its way then no longer moves the screen. */
  const moves = useRef(0);
  const cancelOpening = useCallback(() => {
    moves.current += 1;
    announcing.current = null;
    setOpening(null);
  }, []);

  const [typed, setTyped] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  /** The connection that was just saved and opened, until the next move. */
  const [saved, setSaved] = useState<{ name: string; tested: boolean; kept: boolean } | null>(null);
  /** Set while the added connection opens: whether its test passed. */
  const announcing = useRef<{ id: string; tested: boolean } | null>(null);
  const go = (next: TablePlace) => {
    cancelOpening();
    setSaved(null);
    setTyped('');
    setNotice(null);
    setPlace(next);
  };
  const openDatabase = (connectionId: string, database: string) => go({ screen: 'tables', connectionId, database });
  /** Its tables when there is one database, else its databases. */
  const land = (connectionId: string, level: DatabaseLevel) => {
    const sole = soleDatabase(level);
    const added = announcing.current;
    if (sole === undefined) go({ screen: 'databases', connectionId });
    else openDatabase(connectionId, sole);
    if (added?.id === connectionId) setSaved({ name: nameOf(connectionId), tested: added.tested, kept: selection.tables.size > 0 });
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

  // A draft can start inside a source: what its screens show is read as if the person had opened it
  const { open } = tree;
  const { place: startPlace } = start;
  useEffect(() => {
    if (startPlace.screen === 'sources') return;
    open(startPlace.connectionId);
    if (startPlace.screen === 'tables') open(startPlace.connectionId, startPlace.database);
    // Where it started, once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The added connection, until the connections are listed. */
  const added = useRef(start.added);
  const arrival = useRef(0);
  useEffect(() => {
    arrival.current = moves.current;
  }, []);
  const openAdded = async (id: string) => {
    // One Knecta cannot list stays on its greyed card
    if (!connectionOf(id)?.capabilities.discovery) return;
    // The test in the form is not recorded on the connection, and a run asks for one that is
    const tested = canTest && (await test(id));
    // A failure stays on its card, and a person who moved meanwhile stays where they are
    if ((canTest && !tested) || arrival.current !== moves.current) return;
    openSource(id);
    announcing.current = { id, tested };
  };
  useEffect(() => {
    if (tree.status !== 'ready' || added.current === null) return;
    const id = added.current;
    added.current = null;
    void openAdded(id);
    // `openAdded` is new on every render and runs once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree.status]);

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
    needsTest, tests, test, canTest, canAddConnection: hasPermission('connections:write'),
    place, opening, saved, openSource, openDatabase, backToSources, backToDatabases, cancelOpening, dismissSaved: () => setSaved(null), hasOneDatabase,
    typed, setTyped, q, settling,
    notice, setNotice, toggle, schemas, clear, undoClear,
    unusable, canContinue, dataImportId,
  };
}

export type TablePicker = ReturnType<typeof useTablePicker>;
