/**
 * "Select all" and "Clear" of a schema, or of what a search finds in it (#894).
 * "Clear" is offered only once every table of the scope is known by name and
 * chosen: a count alone cannot tell, because a retried run may bring tables
 * that are gone.
 */
import { useCallback, useRef, useState } from 'react';
import { catalogErrorMessage, resolveCatalogTables, schemaLabel, type CatalogFilter, type CatalogTablesPage } from '../../../services/catalog';
import type { TableReference } from '../../../types';
import { tableKey, type TableSelection } from './useTableSelection';

/** What the step says about the last action, over its bar. `undo`: the selection was cleared and can come back. */
export interface Notice {
  severity: 'info' | 'warning' | 'error';
  text: string;
  undo?: boolean;
}

/** The tables of one schema whose name holds `q`; all of them when it is empty. */
export interface SchemaScope {
  connectionId: string;
  database: string;
  schema: string;
  q: string;
}

/** The tables listed so far for one filter; all of them once there are `total`. */
interface Listed {
  total: number;
  tables: ReadonlyMap<string, TableReference>;
}

const keyOf = (connectionId: string, database = '', schema: string | null = null, q = '') => JSON.stringify([connectionId, database, schema, q.toLowerCase()]);
const scopeKey = (s: SchemaScope) => keyOf(s.connectionId, s.database, s.schema, s.q);

export function useSchemaChoice(selection: TableSelection, tell: (notice: Notice | null) => void, nameOf: (connectionId: string) => string) {
  const [listings, setListings] = useState<ReadonlyMap<string, Listed>>(new Map());
  const [resolving, setResolving] = useState<ReadonlySet<string>>(new Set());
  /** Raised when the whole selection is cleared: what was still being resolved then adds nothing. */
  const generation = useRef(0);
  const { learn, add } = selection;

  /** Remembers a page of one connection and database: its names, and the column counts of the chosen tables. */
  const listed = useCallback(
    (filter: CatalogFilter, page: CatalogTablesPage) => {
      const found = page.items.map((t) => ({ connectionId: t.connectionId, database: t.database, schema: t.schema, table: t.name, columnCount: t.columnCount }));
      learn(found);
      const { total } = page;
      if (page.partial.length > 0 || total === null) return;
      const key = keyOf(filter.connectionIds[0], filter.database, filter.schema, filter.q);
      setListings((all) => {
        // Another total is another state of the source: what was listed before no longer counts
        const before = all.get(key);
        const tables = new Map(before?.total === total ? before.tables : []);
        for (const t of found) tables.set(tableKey(t), t);
        return new Map(all).set(key, { total, tables });
      });
    },
    [learn],
  );

  /** Every table of the scope, or undefined while they are not all known. */
  const tablesOf = (s: SchemaScope): string[] | undefined => {
    const complete = (key: string) => {
      const l = listings.get(key);
      return l && l.tables.size >= l.total ? l : undefined;
    };
    const l = complete(scopeKey(s)) ?? complete(keyOf(s.connectionId, s.database, null, s.q)) ?? complete(scopeKey({ ...s, q: '' }));
    const word = s.q.toLowerCase();
    return l && [...l.tables].flatMap(([key, t]) => (t.schema === s.schema && t.table.toLowerCase().includes(word) ? [key] : []));
  };
  const allChosen = (s: SchemaScope): boolean => {
    const keys = tablesOf(s);
    return keys !== undefined && keys.length > 0 && keys.every((key) => selection.tables.has(key));
  };

  /**
   * Adds every table of the scope, on every page, all or none. The person may
   * search or go elsewhere meanwhile: the tables asked for are still added.
   */
  const selectAll = async (s: SchemaScope) => {
    const key = scopeKey(s);
    const mine = generation.current;
    tell(null);
    setResolving((r) => new Set(r).add(key));
    try {
      const { items, partial } = await resolveCatalogTables({ connectionIds: [s.connectionId], database: s.database, schema: s.schema, ...(s.q ? { q: s.q } : {}) });
      if (mine !== generation.current) return;
      const refused = add(items);
      if (partial.length === 0) setListings((all) => new Map(all).set(key, { total: items.length, tables: new Map(items.map((t) => [tableKey(t), t])) }));
      const count = items.length;
      if (refused) tell({ severity: 'warning', text: refused });
      else if (partial.length > 0) {
        tell({
          severity: 'warning',
          text: `${count.toLocaleString('en-US')} ${count === 1 ? 'table' : 'tables'} of ${schemaLabel(s.schema)} ${count === 1 ? 'is' : 'are'} selected, but not every table could be read: ${nameOf(s.connectionId)}.`,
        });
      } else if (count === 0) tell({ severity: 'info', text: `There is no table to select in ${schemaLabel(s.schema)}.` });
    } catch (err) {
      if (mine === generation.current) tell({ severity: 'error', text: catalogErrorMessage(err) });
    } finally {
      setResolving((r) => new Set([...r].filter((k) => k !== key)));
    }
  };
  /** Removes the tables of the scope; without a search also those the source no longer lists. */
  const clear = (s: SchemaScope) => {
    const keys = s.q
      ? tablesOf(s) ?? []
      : [...selection.tables].flatMap(([key, t]) => (t.connectionId === s.connectionId && t.database === s.database && t.schema === s.schema ? [key] : []));
    selection.remove(keys);
    tell(null);
  };
  const dropPending = () => {
    generation.current += 1;
  };

  return { listed, allChosen, selectAll, clear, isResolving: (s: SchemaScope) => resolving.has(scopeKey(s)), dropPending };
}
