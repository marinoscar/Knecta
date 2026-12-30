/**
 * The tables chosen for a run, over any number of connections. Keyed by the
 * four names of a table, never by a string split on a dot: names may hold dots.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { MAX_RUN_CONNECTIONS, MAX_RUN_TABLES } from '../../../services/catalog';
import type { AddedWay } from '../../../services/semanticModelDrafts';
import type { TableReference } from '../../../types';
import { wayKey } from './selectionWays';
import { databaseKey } from './useCatalogTree';

export interface SelectedTable extends TableReference, AddedWay {
  /** Undefined when the source does not report it, or the table comes from a retried run. */
  columnCount?: number;
}

export const tableKey = (t: TableReference) => JSON.stringify([t.connectionId, t.database, t.schema, t.table]);
export const schemaKey = (connectionId: string, database: string, schema: string) => JSON.stringify([connectionId, database, schema]);

const n = (v: number) => v.toLocaleString('en-US');

export interface TableSelection {
  tables: ReadonlyMap<string, SelectedTable>;
  /** Connections of the chosen tables, in the order they were first chosen. */
  connectionIds: string[];
  /** Chosen tables per schema (`schemaKey`), per database (`databaseKey`) and per connection (its id). */
  counts: ReadonlyMap<string, number>;
  /** Adds tables, all or none: how many are new, or the words of the limit it would pass. One that is chosen already keeps the way it came in. */
  add: (tables: readonly SelectedTable[]) => { added: number; refused: string | null };
  remove: (keys: readonly string[]) => void;
  /** Takes away the tables of a connection, for good. */
  dropConnection: (connectionId: string) => void;
  clear: () => void;
  /** Takes away the tables that came in one way (`wayKey`): how many. */
  removeWay: (key: string) => number;
  /** Brings back what the last `clear` or `removeWay` took away. */
  undoClear: () => void;
  /** Keeps the column counts of chosen tables that a listing gives. */
  learn: (tables: readonly SelectedTable[]) => void;
}

export function useTableSelection(initial: readonly TableReference[] = []): TableSelection {
  const [tables, setTables] = useState<ReadonlyMap<string, SelectedTable>>(() => new Map(initial.map((t) => [tableKey(t), t])));
  // Read by the handlers, so two clicks before a render both count
  const current = useRef(tables);
  const cleared = useRef<ReadonlyMap<string, SelectedTable> | null>(null);
  const set = useCallback((next: ReadonlyMap<string, SelectedTable>) => {
    current.current = next;
    setTables(next);
  }, []);

  const add = useCallback(
    (added: readonly SelectedTable[]) => {
      const next = new Map(current.current);
      for (const { connectionId, database, schema, table, columnCount, via, q } of added) {
        const reference = { connectionId, database, schema, table };
        const key = tableKey(reference);
        const before = next.get(key);
        const way = before ? { via: before.via, q: before.q } : { via, q };
        next.set(key, { ...reference, ...(columnCount === undefined ? {} : { columnCount }), ...(way.via && { via: way.via }), ...(way.q && { q: way.q }) });
      }
      const refuse = (refused: string) => ({ added: 0, refused });
      if (next.size > MAX_RUN_TABLES) return refuse(`A model takes at most ${n(MAX_RUN_TABLES)} tables. This would make ${n(next.size)}, so nothing was added.`);
      if (new Set([...next.values()].map((t) => t.connectionId)).size > MAX_RUN_CONNECTIONS) {
        return refuse(`A model takes tables from at most ${MAX_RUN_CONNECTIONS} connections, so nothing was added.`);
      }
      const count = next.size - current.current.size;
      set(next);
      return { added: count, refused: null };
    },
    [set],
  );
  const remove = useCallback(
    (keys: readonly string[]) => {
      const next = new Map(current.current);
      for (const key of keys) next.delete(key);
      set(next);
    },
    [set],
  );
  const dropConnection = useCallback(
    (connectionId: string) => {
      const others = (from: ReadonlyMap<string, SelectedTable>) => new Map([...from].filter(([, t]) => t.connectionId !== connectionId));
      if (cleared.current) cleared.current = others(cleared.current);
      set(others(current.current));
    },
    [set],
  );
  const clear = useCallback(() => {
    cleared.current = current.current;
    set(new Map());
  }, [set]);
  const removeWay = useCallback(
    (key: string) => {
      const before = current.current;
      const next = new Map([...before].filter(([, t]) => wayKey(t) !== key));
      cleared.current = before;
      set(next);
      return before.size - next.size;
    },
    [set],
  );
  const undoClear = useCallback(() => {
    // Tables chosen since then stay
    if (cleared.current) set(new Map([...cleared.current, ...current.current]));
    cleared.current = null;
  }, [set]);
  const learn = useCallback(
    (listed: readonly SelectedTable[]) => {
      const news = listed.filter((t) => t.columnCount !== undefined && current.current.has(tableKey(t)) && current.current.get(tableKey(t))?.columnCount !== t.columnCount);
      if (news.length > 0) add(news);
    },
    [add],
  );

  const { connectionIds, counts } = useMemo(() => {
    const perKey = new Map<string, number>();
    const ids = new Set<string>();
    for (const t of tables.values()) {
      ids.add(t.connectionId);
      for (const key of [t.connectionId, databaseKey(t.connectionId, t.database), schemaKey(t.connectionId, t.database, t.schema)]) perKey.set(key, (perKey.get(key) ?? 0) + 1);
    }
    return { connectionIds: [...ids], counts: perKey };
  }, [tables]);

  return { tables, connectionIds, counts, add, remove, dropConnection, clear, removeWay, undoClear, learn };
}
