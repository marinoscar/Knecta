/** The state of the steps "Connections" and "Tables" (#1340). It lives above the steps, so going on and back changes nothing. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useItemRights, useCanCreateConnections } from '../../access/useItemAccess';
import { usePermissions } from '../../../hooks/usePermissions';
import { getConnection, getDataImports, testExistingConnection } from '../../../services/api';
import {
  MAX_RUN_CONNECTIONS,
  catalogErrorMessage,
  dbTypeLabel,
  type CatalogConnection,
} from '../../../services/catalog';
import type { DataConnection, TableReference } from '../../../types';
import { useCatalogTree } from './useCatalogTree';
import { countedTables, useSelectMany, type Notice } from './useSelectMany';
import { useTableFinder } from './useTableFinder';
import { tableKey, useTableSelection, type SelectedTable } from './useTableSelection';

export type TestState = 'testing' | 'failed' | 'ok';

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
  const nameOf = (id: string) => connectionOf(id)?.name ?? 'Connection not available';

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
  // Who may only use a connection asks its owner to test it
  const [levels, setLevels] = useState<Record<string, DataConnection | null>>({});
  const rightsOn = useItemRights('connection');
  const canTest = (id: string) => hasPermission('connections:test') && (!levels[id] || rightsOn(levels[id]).canTest);
  const { mayCreate: canAddConnection } = useCanCreateConnections();

  // ------------------------------------------------------------ the chosen connections
  const [connectionIds, setConnectionIds] = useState<readonly string[]>(() => [...new Set([...start.connectionIds, ...start.tables.map((t) => t.connectionId)])]);
  /** The chosen connections that Knecta can list, as "Tables" offers them. */
  const sources = useMemo(() => tree.connections.filter((c) => c.capabilities.discovery && connectionIds.includes(c.id)), [tree.connections, connectionIds]);

  const finder = useTableFinder(sources);

  const untested = hasPermission('connections:test') ? sources.filter((c) => needsTest(c.id) && !(c.id in levels)).map((c) => c.id).join(',') : '';
  useEffect(() => {
    for (const id of untested ? untested.split(',') : []) {
      getConnection(id).then(
        (connection) => setLevels((l) => ({ ...l, [id]: connection })),
        () => setLevels((l) => ({ ...l, [id]: null })),
      );
    }
  }, [untested]);

  // ------------------------------------------------------------ selecting
  const [notice, setNotice] = useState<Notice | null>(null);
  const many = useSelectMany(selection, setNotice, nameOf);
  const toggle = ({ connectionId, database, schema, table, columnCount }: SelectedTable) => {
    const chosen = { connectionId, database, schema, table, columnCount };
    const key = tableKey(chosen);
    if (selection.tables.has(key)) {
      selection.remove([key]);
      setNotice(null);
      return;
    }
    const { refused } = selection.add([chosen]);
    setNotice(refused ? { severity: 'warning', text: refused } : null);
  };
  const clear = () => {
    many.dropPending();
    selection.clear();
    setNotice({ severity: 'info', text: 'The selection is empty.', undo: true });
  };
  /** Takes away what came in one way: a schema, a search, the documents, or the tables picked by themselves. */
  const removeWay = (key: string) => {
    const removed = selection.removeWay(key);
    setNotice({ severity: 'info', text: `${countedTables(removed)} removed.`, undo: true });
  };
  const undoClear = () => {
    selection.undoClear();
    setNotice(null);
  };

  // ------------------------------------------------------------ choosing connections
  const chooseConnection = (id: string) => setConnectionIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
  /** Its tables go too: a draft holds tables of its connections only. */
  const dropConnection = (id: string) => {
    many.dropPending();
    selection.dropConnection(id);
    setNotice(null);
    setConnectionIds((ids) => ids.filter((v) => v !== id));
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
    if (hasPermission('connections:test')) void test(id);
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
    needsTest, tests, test, canTest, canAddConnection,
    connectionIds, sources, lost, chooseConnection, dropConnection, saved,
    finder, many, notice, setNotice, toggle, clear, removeWay, undoClear,
    unusable, canContinue,
  };
}

export type TablePicker = ReturnType<typeof useTablePicker>;
